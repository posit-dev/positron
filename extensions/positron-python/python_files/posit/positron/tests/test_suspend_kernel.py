#
# Copyright (C) 2026 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#

"""Tests for the suspend protocol against a real kernel process (protocol spec, section 9)."""

from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any

import pytest
from jupyter_client.kernelspec import KernelSpecManager
from jupyter_client.manager import KernelManager

if TYPE_CHECKING:
    from collections.abc import Iterator

    from jupyter_client.blocking.client import BlockingKernelClient

POSIT_DIR = Path(__file__).parents[2]
TIMEOUT = 30

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="Uses SIGINT interrupts")


class Kernel:
    def __init__(self, tmp_path: Path):
        kernels = tmp_path / "kernels" / "positron-test"
        kernels.mkdir(parents=True, exist_ok=True)
        argv = [
            sys.executable,
            str(POSIT_DIR / "positron_language_server.py"),
            "-f",
            "{connection_file}",
            "--session-mode",
            "console",
        ]
        (kernels / "kernel.json").write_text(
            json.dumps({"argv": argv, "language": "python", "display_name": "test"})
        )
        self.km = KernelManager(
            kernel_name="positron-test",
            kernel_spec_manager=KernelSpecManager(kernel_dirs=[str(kernels.parent)]),
        )
        self.km.start_kernel(cwd=str(POSIT_DIR), env={**os.environ, "MPLBACKEND": ""})
        self.kc: BlockingKernelClient = self.km.blocking_client()
        self.kc.start_channels()
        self.kc.wait_for_ready(timeout=TIMEOUT)
        self.iopub: list[dict[str, Any]] = []

    def stop(self) -> None:
        self.kc.stop_channels()
        self.km.shutdown_kernel(now=True)

    def control(self, msg_type: str, **content: Any) -> tuple[str, dict[str, Any]]:
        msg = self.kc.session.msg(msg_type, {"version": 1, **content})
        self.kc.control_channel.send(msg)
        start = time.monotonic()
        while time.monotonic() - start < TIMEOUT:
            reply = self.kc.control_channel.get_msg(timeout=TIMEOUT)
            if reply["parent_header"].get("msg_id") == msg["header"]["msg_id"]:
                return msg["header"]["msg_id"], reply["content"]
        raise TimeoutError(msg_type)

    def execute(self, code: str) -> dict[str, Any]:
        msg_id = self.kc.execute(code)
        while True:
            reply = self.kc.get_shell_msg(timeout=TIMEOUT)
            if reply["parent_header"]["msg_id"] == msg_id:
                return reply["content"]

    def evaluate(self, expr: str) -> Any:
        content = self.execute(f"import json as _j; print(_j.dumps({expr}))")
        assert content["status"] == "ok", content
        return json.loads(self.stdout(content))

    def stdout(self, _content: dict[str, Any]) -> str:
        out = ""
        while True:
            msg = self.next_iopub()
            if msg["msg_type"] == "stream":
                out += msg["content"]["text"]
            if (
                msg["msg_type"] == "status"
                and msg["content"]["execution_state"] == "idle"
                and msg["parent_header"].get("msg_type") == "execute_request"
            ):
                return out

    def next_iopub(self) -> dict[str, Any]:
        msg = self.kc.get_iopub_msg(timeout=TIMEOUT)
        self.iopub.append(msg)
        return msg

    def wait_for(self, msg_type: str, parent: str) -> dict[str, Any]:
        """The next IOPub message of a type for a parent, keeping everything seen."""
        for msg in self.iopub:
            if msg["msg_type"] == msg_type and msg["parent_header"].get("msg_id") == parent:
                self.iopub.remove(msg)
                return msg
        while True:
            msg = self.kc.get_iopub_msg(timeout=TIMEOUT)
            if msg["msg_type"] == msg_type and msg["parent_header"].get("msg_id") == parent:
                return msg
            self.iopub.append(msg)

    def seen(self, msg_type: str) -> list[dict[str, Any]]:
        while self.kc.iopub_channel.msg_ready() or self.kc.iopub_channel.socket.poll(500):
            self.iopub.append(self.kc.get_iopub_msg(timeout=TIMEOUT))
        return [m for m in self.iopub if m["msg_type"] == msg_type]


@pytest.fixture
def kernels() -> Iterator[list[Kernel]]:
    started: list[Kernel] = []
    yield started
    for k in started:
        k.stop()


def _start(kernels: list[Kernel], tmp_path: Path) -> Kernel:
    k = Kernel(tmp_path)
    kernels.append(k)
    return k


def _suspend(k: Kernel, path: Path, **content: Any) -> dict[str, Any]:
    msg_id, reply = k.control("suspend_request", action="start", path=str(path), **content)
    assert reply["status"] == "ok", reply
    first = k.wait_for("suspend_progress", msg_id)
    assert first["content"]["objects_done"] == 0
    return k.wait_for("suspend_complete", msg_id)["content"]


SETUP = """
import numpy as np
import threading
df = np.arange(10)
shared = [1, 2]
holder = {"x": shared}
def f():
    return int(df.sum())
class A:
    pass
a = A()
lock = threading.Lock()
"""


def test_suspend_and_restore(kernels: list[Kernel], tmp_path: Path) -> None:
    path = tmp_path / "kernel-1"
    path.mkdir()

    k1 = _start(kernels, tmp_path)
    k1.kc.kernel_info()
    info = k1.kc.get_shell_msg(timeout=TIMEOUT)
    assert "suspend" in info["content"]["supported_features"]
    assert k1.execute(SETUP)["status"] == "ok"

    _, check = k1.control("suspend_request", action="check")
    assert check["status"] == "ok"
    assert check["estimate_bytes"] > 0
    _, blocked = k1.control("suspend_request", action="check", unserializable="block")
    assert blocked["blockers"][0]["objects"] == ["lock"]

    complete = _suspend(k1, path)
    assert complete["status"] == "ok", complete
    assert [s["name"] for s in complete["skipped"]] == ["lock"]
    assert (path / "variables.json").exists()

    # After a successful suspend the kernel runs no more code.
    refused = k1.execute("1 + 1")
    assert refused["ename"] == "SessionSuspended"

    k2 = _start(kernels, tmp_path)
    _, not_prepared = k2.control("restore_request", action="load")
    assert not_prepared == {"status": "error", "error": "not_prepared"}
    prepare_id, prepared = k2.control("restore_request", action="prepare", path=str(path))
    assert prepared["status"] == "ok", prepared
    assert prepared["total_objects"] == 8

    # User code that reads pending objects gets the real values.
    assert k2.evaluate("[f(), holder['x'] is shared, type(a).__name__]") == [45, True, "A"]

    _, loaded = k2.control("restore_request", action="load")
    assert loaded["status"] == "ok"
    complete = k2.wait_for("restore_complete", prepare_id)["content"]
    assert complete == {"status": "ok", "failed": []}
    assert k2.evaluate("isinstance(a, A)") is True


def test_cancel_mid_save(kernels: list[Kernel], tmp_path: Path) -> None:
    path = tmp_path / "kernel-1"
    path.mkdir()
    k = _start(kernels, tmp_path)
    code = """
import time
class SlowSave:
    def __reduce__(self):
        time.sleep(1)
        return (int, ())
s1, s2, s3 = SlowSave(), SlowSave(), SlowSave()
keep = [1]
"""
    assert k.execute(code)["status"] == "ok"
    msg_id, reply = k.control("suspend_request", action="start", path=str(path))
    assert reply["status"] == "ok"
    k.wait_for("suspend_progress", msg_id)
    _, cancel = k.control("suspend_request", action="cancel")
    assert cancel["status"] == "ok"
    complete = k.wait_for("suspend_complete", msg_id)["content"]
    assert complete["status"] == "cancelled"
    assert list(path.iterdir()) == []
    assert k.evaluate("keep") == [1]


def test_busy_blocker(kernels: list[Kernel], tmp_path: Path) -> None:
    k = _start(kernels, tmp_path)
    k.kc.execute("import time; time.sleep(3)")
    time.sleep(0.5)
    _, reply = k.control("suspend_request", action="check")
    assert reply["status"] == "error"
    assert reply["blockers"][0]["kind"] == "busy"


def test_background_load_interrupt_and_shell_between_steps(
    kernels: list[Kernel], tmp_path: Path
) -> None:
    path = tmp_path / "kernel-1"
    path.mkdir()
    k1 = _start(kernels, tmp_path)
    code = """
import time
class SlowLoad:
    def __init__(self, n):
        self.n = n
    def __setstate__(self, state):
        time.sleep(state["n"])
        self.__dict__.update(state)
# Too big to load during prepare.
slow, s1, s2, s3 = SlowLoad(3), SlowLoad(1), SlowLoad(1), SlowLoad(1)
for obj in (slow, s1, s2, s3):
    obj.payload = bytes(20_000_000)
del obj
"""
    assert k1.execute(code)["status"] == "ok"
    assert _suspend(k1, path)["status"] == "ok"

    k2 = _start(kernels, tmp_path)
    prepare_id, prepared = k2.control("restore_request", action="prepare", path=str(path))
    assert prepared["status"] == "ok"
    assert prepared["loaded_objects"] == 2
    _, _ = k2.control("restore_request", action="load", names=["slow"])
    loading = k2.wait_for("restore_progress", prepare_id)
    assert loading["content"] == {**loading["content"], "name": "slow", "state": "loading"}
    time.sleep(0.5)
    k2.km.interrupt_kernel()
    time.sleep(0.5)

    # The interrupted object stays pending and loading paused.
    assert k2.evaluate("1 + 1") == 2
    states = [(m["content"]["name"], m["content"]["state"]) for m in k2.seen("restore_progress")]
    assert ("slow", "failed") not in states
    assert ("slow", "loaded") not in states
    assert not k2.seen("restore_complete")

    # Using it loads it on demand.
    assert k2.evaluate("slow.n") == 3

    # A shell request waits for at most one background step.
    k2.control("restore_request", action="load")
    k2.wait_for("restore_progress", prepare_id)
    start = time.monotonic()
    assert k2.evaluate("'between'") == "between"
    assert time.monotonic() - start < 1.8
    complete = k2.wait_for("restore_complete", prepare_id)["content"]
    assert complete["status"] == "ok"
    assert k2.evaluate("[s1.n, s2.n, s3.n]") == [1, 1, 1]


def test_interrupt_while_a_cell_loads_stops_the_cell(kernels: list[Kernel], tmp_path: Path) -> None:
    path = tmp_path / "kernel-1"
    path.mkdir()
    k1 = _start(kernels, tmp_path)
    code = """
import time
class SlowLoad:
    def __setstate__(self, state):
        time.sleep(2)
        self.__dict__.update(state)
slow = SlowLoad()
slow.payload = bytes(20_000_000)
"""
    assert k1.execute(code)["status"] == "ok"
    assert _suspend(k1, path)["status"] == "ok"

    k2 = _start(kernels, tmp_path)
    prepare_id, prepared = k2.control("restore_request", action="prepare", path=str(path))
    assert prepared["status"] == "ok"
    msg_id = k2.kc.execute("print('ran'); len(slow.payload)")
    loading = k2.wait_for("restore_progress", prepare_id)
    assert loading["content"]["state"] == "loading"
    time.sleep(0.5)
    k2.km.interrupt_kernel()
    reply = k2.kc.get_shell_msg(timeout=TIMEOUT)
    while reply["parent_header"]["msg_id"] != msg_id:
        reply = k2.kc.get_shell_msg(timeout=TIMEOUT)
    assert reply["content"]["status"] == "error"
    assert reply["content"]["ename"] == "KeyboardInterrupt"

    # The cell did not run, and the object is still pending.
    assert not [m for m in k2.seen("stream") if "ran" in m["content"]["text"]]
    assert not k2.seen("restore_complete")
    assert k2.evaluate("len(slow.payload)") == 20_000_000
    states = [m["content"]["state"] for m in k2.seen("restore_progress")]
    assert states == ["loading", "loaded"]


def _plot_opens(k: Kernel) -> list[dict[str, Any]]:
    opens = [m["content"] for m in k.seen("comm_open")]
    return [c for c in opens if c["target_name"] == "positron.plot"]


def _comm_request(k: Kernel, comm_id: str, method: str, **params: Any) -> Any:
    """The result of a request to a comm."""
    data = {"jsonrpc": "2.0", "id": method, "method": method, "params": params}
    msg = k.kc.session.msg("comm_msg", {"comm_id": comm_id, "data": data})
    k.kc.shell_channel.send(msg)
    return k.wait_for("comm_msg", msg["header"]["msg_id"])["content"]["data"]["result"]


def _render(k: Kernel, comm_id: str) -> str:
    size = {"width": 300, "height": 200, "unit": "pixels"}
    return _comm_request(k, comm_id, "render", size=size, pixel_ratio=1, format="png")["data"]


def _suspend_and_restore(
    kernels: list[Kernel], tmp_path: Path, code: str
) -> tuple[Kernel, Kernel, dict[str, Any]]:
    path = tmp_path / "kernel-1"
    path.mkdir()
    k1 = _start(kernels, tmp_path)
    assert k1.execute(code)["status"] == "ok"
    result = _suspend(k1, path)
    k2 = _start(kernels, tmp_path)
    _, prepared = k2.control("restore_request", action="prepare", path=str(path))
    assert prepared["status"] == "ok"
    return k1, k2, result


def test_plots_are_restored(kernels: list[Kernel], tmp_path: Path) -> None:
    code = """import matplotlib.pyplot as plt
plt.plot([1, 3, 2])
plt.figure()
plt.plot([3, 1])
plt.figure(1)
plt.show()"""
    k1, k2, _ = _suspend_and_restore(kernels, tmp_path, code)
    before, after = _plot_opens(k1), _plot_opens(k2)
    assert [p["data"]["name"] for p in after] == ["matplotlib 1", "matplotlib 2"]
    for old, new in zip(before, after, strict=True):
        assert _render(k2, new["comm_id"]) == _render(k1, old["comm_id"])
        for method in ("get_metadata", "get_intrinsic_size"):
            assert _comm_request(k2, new["comm_id"], method) == _comm_request(
                k1, old["comm_id"], method
            )

    # Drawing continues on the figure that was active, and updates its plot.
    k2.iopub.clear()
    assert k2.execute("plt.title('More')")["status"] == "ok"
    updates = [
        m["content"]["comm_id"]
        for m in k2.seen("comm_msg")
        if m["content"]["data"].get("method") == "update"
    ]
    assert updates == [after[0]["comm_id"]]
    assert _plot_opens(k2) == []


def test_restored_plot_is_its_variable(kernels: list[Kernel], tmp_path: Path) -> None:
    code = """import matplotlib.pyplot as plt
offset = 1
fig, ax = plt.subplots()
line, = ax.plot([1, 2])
ax.xaxis.set_major_formatter(lambda x, pos: str(x + offset))"""
    _, k2, _ = _suspend_and_restore(kernels, tmp_path, code)
    [plot] = _plot_opens(k2)
    before = _render(k2, plot["comm_id"])
    k2.seen("status")
    assert k2.evaluate("[plt.gcf() is fig, ax.figure is fig, line.axes is ax]") == [True] * 3
    assert k2.execute("line.set_ydata([2, 1])")["status"] == "ok"
    assert _render(k2, plot["comm_id"]) != before
    # Suspending again saves the restored plot.
    path = tmp_path / "kernel-2"
    path.mkdir()
    assert _suspend(k2, path)["status"] == "ok"
    assert len(json.loads((path / "manifest.json").read_bytes())["plots"]) == 1


def test_detached_plot_stays_detached(kernels: list[Kernel], tmp_path: Path) -> None:
    pytest.importorskip("seaborn")
    code = (
        "import seaborn as sns, matplotlib.pyplot as plt\nax = sns.scatterplot(x=[1, 2], y=[1, 2])"
    )
    _, k2, _ = _suspend_and_restore(kernels, tmp_path, code)
    [plot] = _plot_opens(k2)
    assert plot["data"]["kind"] == "seaborn"
    _render(k2, plot["comm_id"])
    k2.seen("status")
    assert k2.evaluate("plt.get_fignums()") == []
    k2.iopub.clear()
    assert k2.execute("ax.set_title('More')")["status"] == "ok"
    assert [m for m in k2.seen("comm_msg") if m["content"]["comm_id"] == plot["comm_id"]]


def test_holoviews_plot_is_restored(kernels: list[Kernel], tmp_path: Path) -> None:
    pytest.importorskip("holoviews")
    code = "import holoviews as hv\nhv.extension('matplotlib')\nhv.Curve([1, 2, 3])"
    k1, k2, _ = _suspend_and_restore(kernels, tmp_path, code)
    [before], [after] = _plot_opens(k1), _plot_opens(k2)
    assert after["data"]["name"] == "HoloViews 1"
    assert _render(k2, after["comm_id"]) == _render(k1, before["comm_id"])


def test_plot_that_cannot_be_saved_is_left_out(kernels: list[Kernel], tmp_path: Path) -> None:
    code = """import threading, matplotlib.pyplot as plt
x = 1
plt.plot([1, 2])
plt.gcf().lock = threading.Lock()
plt.figure()
plt.plot([2, 1])"""
    _, k2, result = _suspend_and_restore(kernels, tmp_path, code)
    assert result["status"] == "ok"
    assert result["skipped"] == []
    assert [p["data"]["name"] for p in _plot_opens(k2)] == ["matplotlib 2"]
    k2.seen("status")
    assert k2.evaluate("x") == 1


def _explorer_opens(k: Kernel) -> list[dict[str, Any]]:
    opens = [m["content"] for m in k.seen("comm_open")]
    return [c for c in opens if c["target_name"] == "positron.dataExplorer"]


def _explorer_states(k: Kernel, comm_ids: list[str]) -> list[dict[str, Any]]:
    states = [_comm_request(k, comm_id, "get_state") for comm_id in comm_ids]
    # Its order differs between processes.
    for state in states:
        del state["supported_features"]
    return states


def test_data_explorers_are_restored(kernels: list[Kernel], tmp_path: Path) -> None:
    code = """import pandas as pd
df = pd.DataFrame({"a": [1, 2, 3]})
nested = {"df": pd.DataFrame({"b": [4, 5]})}
%view df
%view "df.head(1)"
%view nested["df"]"""
    path = tmp_path / "kernel-1"
    path.mkdir()
    k1 = _start(kernels, tmp_path)
    assert k1.execute(code)["status"] == "ok"
    comm_ids = [c["comm_id"] for c in _explorer_opens(k1)]
    assert len(comm_ids) == 3
    df = comm_ids[0]
    sort_keys = [{"column_index": 0, "ascending": False}]
    _comm_request(k1, df, "set_sort_columns", sort_keys=sort_keys)
    row_filter = {
        "filter_id": "f",
        "filter_type": "compare",
        "column_schema": _comm_request(k1, df, "get_schema", column_indices=[0])["columns"][0],
        "condition": "and",
        "params": {"op": ">", "value": "1"},
    }
    _comm_request(k1, df, "set_row_filters", filters=[row_filter])
    states = _explorer_states(k1, comm_ids)
    assert _suspend(k1, path)["status"] == "ok"

    k2 = _start(kernels, tmp_path)
    _, prepared = k2.control("restore_request", action="prepare", path=str(path))
    assert prepared["status"] == "ok"
    assert {c["comm_id"] for c in _explorer_opens(k2)} == set(comm_ids)
    assert _explorer_states(k2, comm_ids) == states
    assert states[0]["table_shape"]["num_rows"] == 2

    # The explorer follows its variable, and suspends again.
    k2.iopub.clear()
    assert k2.execute("df = pd.DataFrame({'a': [7]})")["status"] == "ok"
    assert df in [m["content"]["comm_id"] for m in k2.seen("comm_msg")]
    path = tmp_path / "kernel-2"
    path.mkdir()
    assert _suspend(k2, path)["status"] == "ok"
    assert len(json.loads((path / "manifest.json").read_bytes())["explorers"]) == 3


def test_data_explorer_waits_for_its_variable(kernels: list[Kernel], tmp_path: Path) -> None:
    # Too big to load during prepare.
    code = """import numpy as np, pandas as pd
big, replaced, deleted = (pd.DataFrame(np.random.rand(1_000_000, 3)) for _ in range(3))
%view big
%view replaced
%view deleted"""
    k1, k2, _ = _suspend_and_restore(kernels, tmp_path, code)
    big, replaced, _ = [c["comm_id"] for c in _explorer_opens(k1)]
    assert _explorer_opens(k2) == []

    assert k2.execute("replaced = pd.DataFrame({'a': [1]})\ndel deleted")["status"] == "ok"
    assert [c["comm_id"] for c in _explorer_opens(k2)] == [replaced]
    assert _comm_request(k2, replaced, "get_state")["table_shape"]["num_rows"] == 1

    k2.iopub.clear()
    k2.control("restore_request", action="load")
    assert [c["comm_id"] for c in _explorer_opens(k2)] == [big]
