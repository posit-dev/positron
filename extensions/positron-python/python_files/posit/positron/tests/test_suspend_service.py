#
# Copyright (C) 2026 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#

"""Tests for pending variables of a restored session, in the kernel's services."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import Mock

import pytest

from positron import suspend, suspend_service
from positron import variables as variables_module
from positron.access_keys import encode_access_key
from positron.suspend_service import SuspendService

from .utils import capture_errors, json_rpc_request

if TYPE_CHECKING:
    from collections.abc import Iterator
    from pathlib import Path

    from positron.positron_ipkernel import PositronIPyKernel

    from .conftest import DummyComm, PositronShell


@pytest.fixture(autouse=True)
def _fresh_service(kernel: PositronIPyKernel, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(variables_module, "timestamp", lambda: 0)
    # Leave everything pending after prepare.
    monkeypatch.setattr(suspend_service, "PREPARE_BYTES", 0)
    original = kernel.suspend_service
    kernel.suspend_service = SuspendService(kernel)
    yield
    kernel.suspend_service = original


def _suspend_and_prepare(
    shell: PositronShell, tmp_path: Path, code: str, corrupt: str | None = None
) -> dict[str, Any]:
    """Run `code`, save the namespace, clear it, and prepare a restore. Returns the saved records."""
    service = shell.kernel.suspend_service
    shell.run_cell(code).raise_error()
    names = service._user_names()  # noqa: SLF001
    path = tmp_path / "kernel-1"
    path.mkdir()
    suspend.save(shell.user_ns, names, str(path), snapshot=service.snapshot, execution_count=1)
    if corrupt is not None:
        manifest = suspend.Restorer(str(path), {}, lambda *_: None).objects
        (path / "objects" / manifest[corrupt]["file"]).write_bytes(b"broken")
    records = {
        r["display_name"]: r
        for r in suspend.Restorer(str(path), {}, lambda *_: None).records.values()
    }
    for name in names:
        del shell.user_ns[name]
    session: Any = shell.kernel.session
    parent = session.msg("restore_request")
    reply = service._prepare(parent, {"path": str(path)})  # noqa: SLF001
    assert reply["status"] == "ok"
    return records


def _request(variables_comm: DummyComm, method: str, **params: Any) -> Any:
    variables_comm.messages.clear()
    variables_comm.handle_msg(json_rpc_request(method, params, comm_id="dummy_comm_id"))
    return variables_comm.messages[-1]["data"]["result"]


def test_list_shows_saved_records(
    shell: PositronShell, variables_comm: DummyComm, tmp_path: Path
) -> None:
    records = _suspend_and_prepare(shell, tmp_path, "x = list(range(5)); y = {'a': 1}")
    result = _request(variables_comm, "list")
    by_name = {v["display_name"]: v for v in result["variables"]}
    assert by_name["x"]["load_state"] == "pending"
    assert by_name["x"]["display_value"] == records["x"]["display_value"]
    assert by_name["x"]["display_type"] == "list [5]"
    assert "x" not in shell.user_ns


def test_inspect_first_level_does_not_load(
    shell: PositronShell, variables_comm: DummyComm, tmp_path: Path
) -> None:
    _suspend_and_prepare(shell, tmp_path, "y = {'a': 1, 'b': [2]}")
    result = _request(variables_comm, "inspect", path=[encode_access_key("y")])
    assert [c["display_name"] for c in result["children"]] == ["a", "b"]
    assert "y" not in shell.user_ns

    # A deeper level loads the variable.
    result = _request(
        variables_comm, "inspect", path=[encode_access_key("y"), encode_access_key("b")]
    )
    assert [c["display_value"] for c in result["children"]] == ["2"]
    assert shell.user_ns["y"] == {"a": 1, "b": [2]}


def test_clipboard_loads(shell: PositronShell, variables_comm: DummyComm, tmp_path: Path) -> None:
    _suspend_and_prepare(shell, tmp_path, "z = 41 + 1")
    result = _request(
        variables_comm, "clipboard_format", path=[encode_access_key("z")], format="text/plain"
    )
    assert result == {"content": "42"}


def test_loaded_and_discarded_send_updates(
    shell: PositronShell, variables_comm: DummyComm, tmp_path: Path
) -> None:
    _suspend_and_prepare(shell, tmp_path, "a = [1]; b = [2]")
    variables_comm.messages.clear()
    service = shell.kernel.suspend_service
    assert service.restorer is not None
    service.restorer.load("a")
    updates = [m["data"]["params"] for m in variables_comm.messages]
    assert updates[0]["assigned"][0]["load_state"] == "loading"
    assert updates[-1]["assigned"][0]["display_name"] == "a"
    assert updates[-1]["assigned"][0]["load_state"] is None

    variables_comm.messages.clear()
    _request(variables_comm, "delete", names=["b"])
    removed = [m["data"]["params"]["removed"] for m in variables_comm.messages[:-1]]
    assert removed == [[encode_access_key("b")]]
    assert service.restorer.pending == set()


def test_interrupted_load_shows_pending_again(
    shell: PositronShell, variables_comm: DummyComm, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _suspend_and_prepare(shell, tmp_path, "a = [1]")
    variables_comm.messages.clear()
    shell.kernel.session.messages.clear()  # type: ignore[attr-defined]
    restorer = shell.kernel.suspend_service.restorer
    assert restorer is not None

    def interrupt(_name: str) -> None:
        raise KeyboardInterrupt

    monkeypatch.setattr(restorer, "get", interrupt)
    with pytest.raises(KeyboardInterrupt):
        restorer.load("a")
    states = [m["data"]["params"]["assigned"][0]["load_state"] for m in variables_comm.messages]
    assert states == ["loading", "pending"]
    sent = [m["content"]["state"] for m in shell.kernel.session.messages]  # type: ignore[attr-defined]
    assert sent == ["loading"]
    assert restorer.pending == {"a"}


def test_cell_loads_pending_names(shell: PositronShell, tmp_path: Path) -> None:
    _suspend_and_prepare(shell, tmp_path, "df = [1, 2]\ndef total():\n    return sum(df)")
    shell.run_cell("t = total()").raise_error()
    assert shell.user_ns["t"] == 3

    shell.run_cell("del df").raise_error()
    assert "df" not in shell.user_ns


def test_reassigning_pending_name_discards_it(shell: PositronShell, tmp_path: Path) -> None:
    _suspend_and_prepare(shell, tmp_path, "w = [1]")
    shell.run_cell("w = 'new'").raise_error()
    assert shell.user_ns["w"] == "new"
    service = shell.kernel.suspend_service
    assert service.restorer is not None
    assert service.restorer.pending == set()


def test_failed_variable_explains_name_error(shell: PositronShell, tmp_path: Path) -> None:
    _suspend_and_prepare(shell, tmp_path, "bad = [1]", corrupt="bad")
    with capture_errors() as errors:
        shell.run_cell("bad")
    assert errors[0].ename == "NameError"
    assert "could not be restored" in errors[0].evalue


def test_restore_messages(shell: PositronShell, tmp_path: Path) -> None:
    session = shell.kernel.session
    _suspend_and_prepare(shell, tmp_path, "m = [1]")
    session.messages.clear()  # type: ignore[attr-defined]
    service = shell.kernel.suspend_service
    assert service.restorer is not None
    service.restorer.load("m")
    sent = [(m["msg_type"], m["content"]) for m in session.messages]  # type: ignore[attr-defined]
    assert sent[0] == (
        "restore_progress",
        {
            "name": "m",
            "state": "loading",
            "bytes": service.restorer.size("m"),
            "loaded_bytes": 0,
            "loaded_objects": 0,
            "failed_objects": 0,
            "pending_objects": 1,
        },
    )
    assert sent[1][1]["state"] == "loaded"
    assert sent[-1] == ("restore_complete", {"status": "ok", "failed": []})


def test_discarding_failed_objects_completes_restore(shell: PositronShell, tmp_path: Path) -> None:
    session = shell.kernel.session
    _suspend_and_prepare(shell, tmp_path, "bad = [1]; good = [2]", corrupt="bad")
    service = shell.kernel.suspend_service
    assert service.restorer is not None
    service.restorer.load("bad")
    service.restorer.load("good")
    session.messages.clear()  # type: ignore[attr-defined]
    service.discard(None)
    sent = [(m["msg_type"], m["content"]) for m in session.messages]  # type: ignore[attr-defined]
    assert (sent[0][1]["name"], sent[0][1]["state"]) == ("bad", "discarded")
    assert sent[-1] == ("restore_complete", {"status": "ok", "failed": []})
    # The name has left the session.
    with capture_errors() as errors:
        shell.run_cell("bad")
    assert errors[0].evalue.startswith("name 'bad' is not defined\n")


def test_completions_include_pending_names(shell: PositronShell, tmp_path: Path) -> None:
    from positron.positron_lsp import _get_namespace_completions

    _suspend_and_prepare(shell, tmp_path, "pending_value = [1]")

    server: Any = Mock(_complete_function_parens=False, shell=shell)
    items = _get_namespace_completions(server, "pending_v")
    assert [(i.label, i.detail) for i in items] == [("pending_value", "list [1]")]
