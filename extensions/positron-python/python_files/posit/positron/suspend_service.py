#
# Copyright (C) 2026 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#

"""
Kernel side of the suspend protocol: `suspend_request` and `restore_request` on control.

Control handlers only coordinate. Work that touches the user namespace runs on the main thread,
one step at a time, so shell requests are answered between steps.
"""

from __future__ import annotations

import ast
import asyncio
import collections
import concurrent.futures
import contextlib
import logging
import signal
import threading
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .access_keys import decode_access_key
from .suspend import (
    MaxBytesExceededError,
    ProcessSnapshot,
    Restorer,
    SuspendBlockedError,
    SuspendCancelledError,
    _unserializable_reason,
    estimate_size,
    save,
)
from .variables import _resolve_value_from_path

if TYPE_CHECKING:
    from collections.abc import Callable

    from .positron_ipkernel import PositronIPyKernel

logger = logging.getLogger(__name__)

PROTOCOL_VERSION = 1

# Budget for loading small objects during `prepare`.
PREPARE_SECONDS = 0.25
PREPARE_BYTES = 16 * 1024 * 1024

# Interval between progress messages while one large object is written.
TICK_SECONDS = 5.0


class _Deleted:
    """Stands in for a pending name that a cell deletes, so `del name` works."""


_DELETED = _Deleted()


class SuspendService:
    def __init__(self, kernel: PositronIPyKernel) -> None:
        self.kernel = kernel
        self.snapshot = ProcessSnapshot()
        # Python embedded in another process (reticulate) runs the kernel on a secondary thread.
        self._embedded = threading.current_thread() is not threading.main_thread()

        # Set while user code runs, or waits for input.
        self.executing = 0
        self.awaiting_input = False

        # Suspend.
        self.suspended = False
        self._save_accepted = False
        self._cancel = threading.Event()

        # Restore.
        self.restorer: Restorer | None = None
        self._restore_parent: dict[str, Any] | None = None
        self._events_enabled = False
        self._completed: str | None = None
        self._paused = False
        self._chain_running = False
        self._priority: collections.deque[str] = collections.deque()
        self._deleted: list[str] = []
        # Data explorers to reopen once their variable has loaded.
        self._explorers: list[tuple[Any, dict[str, Any]]] = []

    @property
    def supported(self) -> bool:
        return not self._embedded and (
            hasattr(self.kernel, "schedule_dispatch") or hasattr(self.kernel, "_main_asyncio_lock")
        )

    # --- Messaging --------------------------------------------------------------------------

    def _reply(self, stream, ident, parent, msg_type: str, content: dict[str, Any]) -> None:
        session: Any = self.kernel.session
        session.send(stream, msg_type, content, parent, ident)

    def _publish(
        self, msg_type: str, content: dict[str, Any], parent: dict[str, Any] | None
    ) -> None:
        session: Any = self.kernel.session
        session.send(
            self.kernel.iopub_socket,
            msg_type,
            content,
            parent=parent,
            ident=self.kernel._topic(msg_type),  # noqa: SLF001
        )

    def _schedule(self, fn: Callable[[], None]) -> None:
        """Run `fn` on the main thread as its own step, after waiting shell requests. Thread-safe."""
        kernel: Any = self.kernel

        def run_logged():
            try:
                fn()
            except Exception:
                logger.exception("Error in suspend step")

        def on_main():
            if hasattr(kernel, "schedule_dispatch"):
                # ipykernel 6: queue behind shell messages already received.
                async def step():
                    run_logged()

                kernel.io_loop.call_later(0.001, partial(kernel.schedule_dispatch, step))
            else:
                # ipykernel 7: shell messages hold this lock while they run, including async cells.
                async def step():
                    async with kernel._main_asyncio_lock:  # noqa: SLF001
                        run_logged()

                kernel.io_loop.call_later(0.001, lambda: asyncio.ensure_future(step()))

        kernel.io_loop.add_callback(on_main)

    def _user_names(self) -> list[str]:
        shell = self.kernel.shell
        hidden = shell.user_ns_hidden or {}
        return [
            name
            for name, value in shell.user_ns.items()
            if not (name.startswith("__") and name.endswith("__"))
            and not (name in hidden and (name != "_" or value is hidden[name]))
            and value is not _DELETED
        ]

    # --- suspend_request --------------------------------------------------------------------

    async def suspend_request(self, stream, ident, parent) -> None:
        content = parent["content"]
        reply: dict[str, Any]
        if not self.supported:
            reply = {"status": "error", "error": "unsupported"}
        elif content.get("version") != PROTOCOL_VERSION:
            reply = {"status": "error", "error": "unsupported_version"}
        else:
            action = content.get("action")
            if action == "check":
                reply = self._check(content)
            elif action == "start":
                reply = self._start(content, parent)
            elif action == "cancel":
                self._cancel.set()
                reply = {"status": "ok"}
            else:
                reply = {"status": "error", "error": f"Unknown action: {action}"}
        self._reply(stream, ident, parent, "suspend_reply", reply)

    def _blockers(self) -> list[dict[str, Any]]:
        if self.awaiting_input:
            return [{"kind": "prompt", "message": "Python is waiting for input", "objects": []}]
        if self.executing or self._save_accepted:
            return [{"kind": "busy", "message": "Python is running code", "objects": []}]
        return []

    def _check(self, content: dict[str, Any]) -> dict[str, Any]:
        blockers = self._blockers()
        if blockers:
            return {"status": "error", "blockers": blockers}
        # Runs on the control thread: copy the namespace before walking it.
        ns = self.kernel.shell.user_ns
        names = self._user_names()
        values = [(n, ns.get(n)) for n in names]
        unsaveable = [n for n, v in values if _unserializable_reason(v) is not None]
        if content.get("unserializable") == "block" and unsaveable:
            blockers.append(
                {
                    "kind": "unserializable",
                    "message": "Some objects cannot be saved",
                    "objects": unsaveable,
                }
            )
        return {
            "status": "error" if blockers else "ok",
            "blockers": blockers,
            "estimate_bytes": sum(estimate_size(v) for _, v in values),
            "object_count": len(values) - len(unsaveable),
        }

    def _start(self, content: dict[str, Any], parent: dict[str, Any]) -> dict[str, Any]:
        blockers = self._blockers()
        if blockers:
            return {"status": "error", "blockers": blockers}
        path = content.get("path")
        if not isinstance(path, str) or not Path(path).is_dir():
            return {"status": "error", "error": f"Not a directory: {path}"}
        self._cancel.clear()
        self._save_accepted = True
        self._schedule(partial(self._save, parent, content))
        names = self._user_names()
        return {"status": "ok", "blockers": [], "object_count": len(names)}

    def _save(self, parent: dict[str, Any], content: dict[str, Any]) -> None:
        try:
            result = self._run_save(parent, content)
        finally:
            self._save_accepted = False
        if result.get("status") == "ok":
            self.suspended = True
        self._publish("suspend_complete", result, parent)

    def _run_save(self, parent: dict[str, Any], content: dict[str, Any]) -> dict[str, Any]:
        if self._cancel.is_set():
            return {"status": "cancelled"}
        shell = self.kernel.shell
        last = {"objects_done": 0, "objects_total": 0, "bytes_done": 0, "current": None}

        def progress(done: int, total: int, nbytes: int, current: str | None) -> None:
            last.update(objects_done=done, objects_total=total, bytes_done=nbytes, current=current)
            self._publish("suspend_progress", dict(last), parent)

        progress(0, 0, 0, None)

        # Report progress while a single large object is written.
        path = content["path"]
        done = threading.Event()

        def tick():
            while not done.wait(TICK_SECONDS):
                with contextlib.suppress(OSError):
                    last["bytes_done"] = _directory_size(path)
                    self._publish("suspend_progress", dict(last), parent)

        ticker = threading.Thread(target=tick, daemon=True, name="suspend-progress")
        ticker.start()
        try:
            carried = []
            if self.restorer is not None:
                # The new directory must not depend on the old one: load what is still pending.
                for name in sorted(self.restorer.pending):
                    if self._cancel.is_set():
                        return {"status": "cancelled"}
                    self.restorer.load(name)
                carried = self.restorer.carried()
            return save(
                shell.user_ns,
                self._user_names(),
                path,
                snapshot=self.snapshot,
                execution_count=shell.execution_count,
                unserializable=content.get("unserializable", "skip"),
                max_bytes=content.get("max_bytes"),
                carried=carried,
                plots=self.kernel.plots_service.suspended_plots(),
                explorers=[
                    *self.kernel.data_explorer_service.suspended_explorers(shell.user_ns),
                    *self._explorers,
                ],
                progress=progress,
                cancelled=self._cancel.is_set,
            )
        except SuspendCancelledError:
            return {"status": "cancelled"}
        except SuspendBlockedError as err:
            return {
                "status": "error",
                "error": "Some objects cannot be saved",
                "blockers": [
                    {
                        "kind": "unserializable",
                        "message": "Some objects cannot be saved",
                        "objects": err.objects,
                    }
                ],
            }
        except MaxBytesExceededError:
            return {"status": "error", "error": "max_bytes_exceeded"}
        except Exception as err:
            logger.exception("Suspend failed")
            return {"status": "error", "error": f"{type(err).__name__}: {err}"}
        finally:
            done.set()

    def execute_refused(self) -> dict[str, Any]:
        return {
            "status": "error",
            "ename": "SessionSuspended",
            "evalue": "The session has been suspended",
            "traceback": [],
            "execution_count": self.kernel.execution_count,
        }

    # --- restore_request --------------------------------------------------------------------

    async def restore_request(self, stream, ident, parent) -> None:
        content = parent["content"]
        action = content.get("action")
        reply: dict[str, Any]
        if not self.supported:
            reply = {"status": "error", "error": "unsupported"}
        elif content.get("version") != PROTOCOL_VERSION:
            reply = {"status": "error", "error": "unsupported_version"}
        elif action == "prepare":
            reply = await self._prepare_on_main(parent, content)
        elif action not in ("load", "pause", "discard"):
            reply = {"status": "error", "error": f"Unknown action: {action}"}
        elif self.restorer is None:
            reply = {"status": "error", "error": "not_prepared"}
        else:
            names = content.get("names")
            if action == "load":
                restorer = self.restorer
                self._paused = False
                self._priority.extendleft(reversed(names or []))
                self._schedule(lambda: restorer.retry(names or []))
                self._schedule(self._start_chain)
            elif action == "pause":
                self._paused = True
            else:
                restorer = self.restorer
                self._schedule(lambda: restorer.discard(names))
            reply = {"status": "ok"}
        self._reply(stream, ident, parent, "restore_reply", reply)
        if action == "prepare" and reply["status"] == "ok":
            self._schedule(self._after_prepare)

    async def _prepare_on_main(
        self, parent: dict[str, Any], content: dict[str, Any]
    ) -> dict[str, Any]:
        if self.restorer is not None:
            return {"status": "error", "error": "already_prepared"}
        future: concurrent.futures.Future[dict[str, Any]] = concurrent.futures.Future()

        def run():
            try:
                future.set_result(self._prepare(parent, content))
            except BaseException as err:
                future.set_exception(err)

        self._schedule(run)
        try:
            return await asyncio.wrap_future(future)
        except Exception as err:
            logger.exception("Restore failed")
            return {"status": "error", "error": f"{type(err).__name__}: {err}"}

    def _prepare(self, parent: dict[str, Any], content: dict[str, Any]) -> dict[str, Any]:
        path = content.get("path")
        try:
            restorer = Restorer(str(path), self.kernel.shell.user_ns, self._on_restore_event)
        except Exception as err:
            return {"status": "error", "error": f"Cannot read {path}: {err}"}
        self._restore_parent = parent
        warnings = restorer.restore_process_state(self.kernel.shell)
        # Before other objects, so a figure and the variables that use it are the same objects.
        self.kernel.plots_service.restore_plots(restorer.load_plots())
        self._explorers = restorer.load_explorers()
        restorer.load_small(PREPARE_SECONDS, PREPARE_BYTES)
        self.restorer = restorer
        self._reopen_explorers()
        # Load the variables of open explorers first.
        self._priority.extend(_explorer_variable(record) for _, record in self._explorers)
        self._events_enabled = True
        return {
            "status": "ok",
            "warnings": warnings,
            "total_bytes": restorer.total_bytes,
            "total_objects": restorer.total_objects,
            "loaded_bytes": restorer.loaded_bytes,
            "loaded_objects": restorer.loaded_objects,
        }

    def _after_prepare(self) -> None:
        self.kernel.variables_service.send_refresh_event()
        self._maybe_complete()

    def _reopen_explorers(self) -> None:
        """Reopen the data explorers of the suspended session whose variable has loaded."""
        restorer = self.restorer
        ns = self.kernel.shell.user_ns
        waiting = []
        for table, record in self._explorers:
            if table is None:
                name = _explorer_variable(record)
                if name not in ns:
                    # Neither pending nor failed: the user deleted it, or it was not saved.
                    if name in restorer.pending or name in restorer.failed:  # type: ignore[union-attr]
                        waiting.append((table, record))
                    continue
                found, table = _resolve_value_from_path(ns, record["variable_path"])
                if not found:
                    continue
            try:
                self.kernel.data_explorer_service.restore_explorer(table, record)
            except Exception:
                logger.warning("Could not reopen a data explorer", exc_info=True)
        self._explorers = waiting

    def _on_restore_event(self, name: str, state: str, error: str | None) -> None:
        restorer = self.restorer
        if not self._events_enabled or restorer is None:
            return
        if state == "pending":
            # An interrupted load: the pane shows it as pending again; the protocol has no event.
            self.kernel.variables_service.on_restore_event(name, state)
            return
        content: dict[str, Any] = {
            "name": name,
            "state": state,
            "bytes": restorer.size(name),
            "loaded_bytes": restorer.loaded_bytes,
            "loaded_objects": restorer.loaded_objects,
            "failed_objects": len(restorer.failed),
            "pending_objects": len(restorer.pending),
        }
        if error is not None:
            content["error"] = error
        self._publish("restore_progress", content, self._restore_parent)
        try:
            self.kernel.variables_service.on_restore_event(name, state)
        except Exception:
            logger.exception("Error updating variables")
        if state != "loading":
            if state == "discarded":
                # The filters and sorts are not for the value that replaced it.
                for _, record in self._explorers:
                    if _explorer_variable(record) == name:
                        record.update(row_filters=[], sort_keys=[])
            self._reopen_explorers()
            self._maybe_complete()

    def _maybe_complete(self) -> None:
        restorer = self.restorer
        if restorer is None or restorer.pending or self._completed == "ok":
            return
        # A partial restore completes again, with ok, once its failed objects are gone.
        status = "partial" if restorer.failed else "ok"
        if status == self._completed:
            return
        self._completed = status
        failed = [{"name": n, "error": e} for n, e in restorer.failed.items()]
        self._publish(
            "restore_complete", {"status": status, "failed": failed}, self._restore_parent
        )

    def _start_chain(self) -> None:
        if not self._chain_running:
            self._chain_running = True
            self._schedule(self._load_step)

    def _load_step(self) -> None:
        restorer = self.restorer
        if self._paused or restorer is None or not restorer.pending:
            self._chain_running = False
            return
        name = None
        while self._priority and name is None:
            needed = restorer.dependencies([self._priority[0]])
            if needed:
                name = needed[0]
            else:
                self._priority.popleft()
        if name is None:
            name = restorer.next_pending()
        assert name is not None
        # Outside shell handlers ipykernel ignores SIGINT; an interrupt must abort this load.
        previous = signal.signal(signal.SIGINT, signal.default_int_handler)
        try:
            restorer.load(name)
        except KeyboardInterrupt:
            self._paused = True
            self._chain_running = False
            return
        finally:
            signal.signal(signal.SIGINT, previous)
        self._schedule(self._load_step)

    # --- Cell hooks ---------------------------------------------------------------------------

    def before_cell(self, tree: ast.Module) -> ast.Module:
        """Load the pending names a cell uses before it runs. An interrupt stops the cell."""
        restorer = self.restorer
        if restorer is None or not (restorer.pending or restorer.failed):
            return tree
        try:
            deleted = restorer.before_cell(tree)
        except KeyboardInterrupt:
            return ast.parse("raise KeyboardInterrupt")
        for name in deleted:
            self.kernel.shell.user_ns[name] = _DELETED
            self._deleted.append(name)
        return tree

    def after_cell(self) -> None:
        ns = self.kernel.shell.user_ns
        for name in self._deleted:
            if ns.get(name) is _DELETED:
                del ns[name]
        self._deleted.clear()
        if self.restorer is not None:
            self.restorer.after_cell()

    def failure(self, name: str) -> str | None:
        """Why a variable could not be restored, if it could not."""
        if self.restorer is None or name in self.kernel.shell.user_ns:
            return None
        return self.restorer.failed.get(name)

    def ensure_loaded(self, name: str) -> None:
        """Load a pending variable now, for a request that needs its value."""
        restorer = self.restorer
        if restorer is not None and name in restorer.pending:
            for dependency in restorer.dependencies([name]):
                restorer.load(dependency)

    def pending_records(self) -> list[dict[str, Any]]:
        """Saved variables records for pending and failed variables, in the order to show them."""
        restorer = self.restorer
        if restorer is None:
            return []
        return [r for r in (restorer.record(n) for n in restorer.visible()) if r is not None]

    def discard(self, names: list[str] | None) -> None:
        if self.restorer is not None:
            self.restorer.discard(names)


def _explorer_variable(record: dict[str, Any]) -> str:
    """The variable that the table of a saved data explorer is in."""
    return decode_access_key(record["variable_path"][0])


def _directory_size(path: str) -> int:
    total = 0
    for f in Path(path).rglob("*"):
        with contextlib.suppress(OSError):
            total += f.stat().st_size
    return total
