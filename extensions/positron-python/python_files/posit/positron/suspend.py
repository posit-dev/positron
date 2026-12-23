#
# Copyright (C) 2026 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#

"""
Save the user namespace to a directory, and restore it lazily.

Layout of a suspend directory: `manifest.json`, `variables.json`, `state.pkl` (random number
state) and `objects/<key>.<ext>`, one file per top-level variable (or per group of variables
that refer to each other in a cycle). Keys are opaque, since variable names that differ only in
case collide on case-insensitive file systems. An object reached from more than one variable gets a
hidden name (`#<token>.<n>`) and its own file, so it is still one object after a restore.

The module paths of `_make_code`, `_make_ns_function`, `_ns_function_setstate`, `_make_cell`,
`_cell_setstate` and `_remake_lru_cache` are part of the on-disk format: pickles refer to them by
name.
"""

from __future__ import annotations

import ast
import builtins
import contextlib
import functools
import gc
import importlib
import importlib.util
import io
import json
import logging
import os
import pickle
import platform
import random
import shutil
import socket
import sys
import threading
import time
import types
import uuid
from pathlib import Path
from typing import TYPE_CHECKING, Any

from ._vendor import cloudpickle
from ._vendor.cloudpickle import cloudpickle as _cp
from .access_keys import encode_access_key
from .utils import get_qualname

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping, Sequence

logger = logging.getLogger(__name__)

FORMAT_VERSION = 1

# Children saved per variable, so that expanding a pending variable needs no load.
MAX_SAVED_CHILDREN = 100

# Types whose identity is not observable in practice; never turned into cross-variable references.
_SCALARS = frozenset(
    {int, float, complex, bool, type(None), str, bytes, type(...), type(NotImplemented)}
)

# Builtins whose use means the cell may read any global: finish the restore before it runs.
_DYNAMIC_NAMES = frozenset(
    {"eval", "exec", "globals", "locals", "vars", "dir", "get_ipython", "__import__"}
)


class SuspendCancelledError(Exception):
    pass


class SuspendBlockedError(Exception):
    def __init__(self, objects: list[str]):
        super().__init__("Objects cannot be saved")
        self.objects = objects


class MaxBytesExceededError(Exception):
    pass


# --- Save ----------------------------------------------------------------------------------------


def _unserializable_reason(value: Any) -> str | None:
    """A readable reason for values known not to survive a suspend, without trying to pickle them."""
    from .inspectors import BaseConnectionInspector, get_inspector

    if isinstance(value, (types.GeneratorType, types.AsyncGeneratorType)):
        return "Generators cannot be saved"
    if isinstance(value, types.CoroutineType):
        return "Coroutines cannot be saved"
    if isinstance(value, io.IOBase):
        return "Open files cannot be saved"
    if isinstance(value, socket.socket):
        return "Sockets cannot be saved"
    if isinstance(value, threading.Thread):
        return "Threads cannot be saved"
    if isinstance(value, (type(threading.Lock()), type(threading.RLock()))):
        return "Locks cannot be saved"
    qualname = get_qualname(type(value))
    if qualname.endswith("Cursor"):
        return "Database cursors cannot be saved"
    with contextlib.suppress(Exception):
        if isinstance(get_inspector(value), BaseConnectionInspector):
            return "Database connections cannot be saved"
    return None


def _identity_meaningful(value: Any) -> bool:
    """Whether another variable that holds this value should keep holding the same object."""
    t = type(value)
    if t in _SCALARS:
        return False
    if t in (tuple, frozenset) and not value:
        return False
    if isinstance(value, (types.ModuleType, types.BuiltinFunctionType)):
        return False
    return not (
        isinstance(value, (type, types.FunctionType)) and _cp._should_pickle_by_reference(value)  # noqa: SLF001
    )


def _remake_lru_cache(func, maxsize, typed):
    return functools.lru_cache(maxsize=maxsize, typed=typed)(func)


def _make_code(magic, python, args):
    # Bytecode from another version of Python can crash the process when it runs.
    if magic != importlib.util.MAGIC_NUMBER:
        raise LoadError(
            f"it contains a function or class compiled by Python {python}, "
            f"which Python {platform.python_version()} cannot run"
        )
    return types.CodeType(*args)


def _make_ns_function(code, ns, name, argdefs, closure):
    return types.FunctionType(code, ns, name, argdefs, closure)


def _ns_function_setstate(obj, state):
    # Like cloudpickle's `_function_setstate`, but never writes into the globals dict, which is
    # the live user namespace. The closure cells were passed to `_make_ns_function`.
    state, slotstate = state
    obj.__dict__.update(state)
    for k in ("__closure__", "_cloudpickle_submodules", "__globals__"):
        slotstate.pop(k)
    for k, v in slotstate.items():
        setattr(obj, k, v)


def _make_cell():
    return types.CellType()


def _cell_setstate(cell, state):
    cell.cell_contents = state


class _Pickler(cloudpickle.Pickler):
    """
    Pickles one top-level variable, or one group.

    Other top-level values become persistent references ("load" dependencies). Functions whose
    globals are the user namespace are rebuilt against the live namespace; the globals they read
    are recorded as "call" dependencies instead of being embedded.
    """

    def __init__(self, file, ns: Mapping[str, Any], refs: dict[int, str], own: set[str]):
        super().__init__(file, protocol=5)
        self.ns = ns
        self.refs = refs
        self.own = own
        self.load_deps: set[str] = set()
        self.call_deps: set[str] = set()

    def persistent_id(self, obj):  # type: ignore[override]
        if obj is self.ns:
            return "ns"
        if type(obj) in _SCALARS:
            return None
        name = self.refs.get(id(obj))
        if name is None or name in self.own:
            return None
        self.load_deps.add(name)
        return "v:" + name

    def reducer_override(self, obj):
        if isinstance(obj, types.CodeType):
            _, args = _cp._code_reduce(obj)  # noqa: SLF001
            return (_make_code, (importlib.util.MAGIC_NUMBER, platform.python_version(), args))
        if isinstance(obj, types.CellType):
            # Created empty and filled afterwards, so a cell can contain its own function. Cells
            # keep their identity, so closures that share a variable still share it.
            try:
                contents = obj.cell_contents
            except ValueError:
                return (_make_cell, ())
            return (_make_cell, (), contents, None, None, _cell_setstate)
        if isinstance(obj, functools._lru_cache_wrapper) and obj.__module__ == "__main__":  # noqa: SLF001
            params = obj.cache_parameters()
            return (_remake_lru_cache, (obj.__wrapped__, params["maxsize"], params["typed"]))
        if (
            not isinstance(obj, (type, types.FunctionType))
            and getattr(obj, "__module__", None) == "__main__"
            and isinstance(getattr(obj, "__qualname__", None), str)
        ):
            # This would be pickled as a reference to __main__, which cannot load in a new process.
            raise pickle.PicklingError(f"{type(obj).__name__} defined in __main__ cannot be saved")
        if isinstance(obj, functools.cached_property):
            # Before Python 3.12 it holds a lock, which cannot be pickled.
            return (functools.cached_property, (obj.func,), {"attrname": obj.attrname})
        figure = sys.modules.get("matplotlib.figure")
        if figure is not None and isinstance(obj, figure.Figure):
            # Restore figures detached from pyplot, so loading one opens no plot.
            reduced: Any = obj.__reduce_ex__(5)
            state = dict(reduced[2])
            state.pop("_restore_to_pylab", None)
            return (reduced[0], reduced[1], state, *reduced[3:])
        return super().reducer_override(obj)

    def _dynamic_function_reduce(self, func):  # pyright: ignore[reportIncompatibleMethodOverride]
        if func.__globals__ is not self.ns:
            return super()._dynamic_function_reduce(func)
        code = func.__code__
        state, slotstate = _cp._function_getstate(func)  # noqa: SLF001
        self.call_deps.update(
            k
            for k in _cp._extract_code_globals(func.__code__)  # noqa: SLF001
            if k in self.ns and k not in self.own
        )
        slotstate["__globals__"] = {}
        slotstate["__closure__"] = None
        return (
            _make_ns_function,
            (code, self.ns, None, None, func.__closure__),
            (state, slotstate),
            None,
            None,
            _ns_function_setstate,
        )


def _shared_objects(roots: list[Any], stop: set[int]) -> list[Any]:
    """
    Objects reachable from more than one root.

    Walks the garbage collector's view of the object graph, which covers containers, instance
    dicts and closure cells. Does not enter objects in `stop`, module globals, classes, modules,
    code, or functions pickled by reference.
    """
    # Root index of the first visit, or -1 for objects not to enter.
    owner = dict.fromkeys(stop, -1)
    owner.update((id(vars(m)), -1) for m in list(sys.modules.values()) if m is not None)
    shared: dict[int, Any] = {}
    get_referents = gc.get_referents
    opaque = (type, types.ModuleType, types.CodeType)
    by_reference = _cp._should_pickle_by_reference  # noqa: SLF001
    for i, root in enumerate(roots):
        stack = get_referents(root)
        while stack:
            obj = stack.pop()
            if type(obj) in _SCALARS:
                continue
            first = owner.get(id(obj))
            if first is None:
                if isinstance(obj, opaque):
                    continue
                owner[id(obj)] = i
                if not (type(obj) is types.FunctionType and by_reference(obj)):
                    stack.extend(get_referents(obj))
            elif first not in (i, -1) and _identity_meaningful(obj):
                shared[id(obj)] = obj
    return list(shared.values())


def _is_exact(value: Any, qualname: str) -> bool:
    t = type(value)
    return f"{t.__module__}.{t.__qualname__}" == qualname


def _arrow_columns_ok(df: Any) -> list[str] | None:
    """
    Check whether a pandas DataFrame round-trips exactly through Arrow IPC.

    Returns the names of object columns of strings (cast back to object on load), or None if
    the frame must be pickled.
    """
    import numpy as np
    import pandas as pd

    cols = df.columns
    if not cols.is_unique or not all(isinstance(c, str) for c in cols):
        return None
    index = df.index
    if not isinstance(index, pd.RangeIndex) and (
        isinstance(index, pd.MultiIndex)
        or not _arrow_dtype_ok(index.dtype)
        or getattr(index, "freq", None) is not None
    ):
        return None
    object_columns = []
    for name, dtype in df.dtypes.items():
        if dtype == np.dtype(object):
            if pd.api.types.infer_dtype(df[name], skipna=False) != "string":
                return None
            object_columns.append(name)
        elif not _arrow_dtype_ok(dtype):
            return None
    return object_columns


def _arrow_dtype_ok(dtype: Any) -> bool:
    import numpy as np
    import pandas as pd

    if isinstance(dtype, pd.CategoricalDtype):
        return _arrow_dtype_ok(dtype.categories.dtype) or dtype.categories.dtype == object
    if isinstance(dtype, (pd.DatetimeTZDtype, pd.StringDtype, pd.ArrowDtype)):
        return True
    if isinstance(dtype, pd.api.extensions.ExtensionDtype):
        return dtype.name in {
            "Int8",
            "Int16",
            "Int32",
            "Int64",
            "UInt8",
            "UInt16",
            "UInt32",
            "UInt64",
            "Float32",
            "Float64",
            "boolean",
        }
    if isinstance(dtype, np.dtype):
        return dtype.kind in "biumM" or (dtype.kind == "f" and dtype.itemsize >= 4)
    return False


def _native_format(value: Any, refs: Mapping[int, str]) -> tuple[str, dict[str, Any]] | None:
    """Pick a native writer for values that have an exact, faster one."""
    if _is_exact(value, "numpy.ndarray"):
        return None if value.dtype.hasobject else ("npy", {})
    if _is_exact(value, "pandas.DataFrame") or _is_exact(value, "pandas.core.frame.DataFrame"):
        try:
            import pyarrow  # noqa: F401
        except ImportError:
            return None
        object_columns = _arrow_columns_ok(value)
        return None if object_columns is None else ("arrow", {"object_columns": object_columns})
    if _is_exact(value, "torch.Tensor") or (
        type(value) is dict
        and value
        and all(isinstance(k, str) and _is_exact(v, "torch.Tensor") for k, v in value.items())
        and not any(id(v) in refs for v in value.values())
    ):
        return ("pt", {})
    return None


def _write_native(fmt: str, value: Any, f) -> None:
    if fmt == "npy":
        import numpy as np

        np.save(f, value, allow_pickle=False)
    elif fmt == "arrow":
        import pyarrow as pa

        table = pa.Table.from_pandas(value, preserve_index=None)
        with pa.ipc.new_file(f, table.schema) as writer:
            writer.write_table(table)
    elif fmt == "pt":
        import torch

        torch.save(value, f)


def _read_native(fmt: str, path: Path, entry: Mapping[str, Any]) -> Any:
    if fmt == "npy":
        import numpy as np

        return np.load(path, allow_pickle=False)
    if fmt == "arrow":
        import pyarrow as pa

        with pa.OSFile(str(path)) as source:
            df = pa.ipc.open_file(source).read_all().to_pandas()
        for name in entry.get("object_columns", []):
            df[name] = df[name].astype(object)
        return df
    if fmt == "pt":
        import torch

        return torch.load(path, weights_only=True)
    raise ValueError(f"Unknown format: {fmt}")


def _strongly_connected(
    nodes: Iterable[str], edges: Mapping[str, Iterable[str]]
) -> list[list[str]]:
    """Tarjan's algorithm, iterative so deep chains of references cannot overflow the stack."""
    index: dict[str, int] = {}
    low: dict[str, int] = {}
    stack: list[str] = []
    on_stack: set[str] = set()
    result: list[list[str]] = []
    counter = 0
    for root in nodes:
        if root in index:
            continue
        work = [(root, iter(edges.get(root, ())))]
        index[root] = low[root] = counter
        counter += 1
        stack.append(root)
        on_stack.add(root)
        while work:
            v, it = work[-1]
            w = next(it, None)
            if w is not None:
                if w not in index:
                    index[w] = low[w] = counter
                    counter += 1
                    stack.append(w)
                    on_stack.add(w)
                    work.append((w, iter(edges.get(w, ()))))
                elif w in on_stack:
                    low[v] = min(low[v], index[w])
                continue
            work.pop()
            if work:
                low[work[-1][0]] = min(low[work[-1][0]], low[v])
            if low[v] == index[v]:
                component = []
                while True:
                    w = stack.pop()
                    on_stack.discard(w)
                    component.append(w)
                    if w == v:
                        break
                result.append(component)
    return result


def _fsync_write(path: Path, write: Callable[[Any], None]) -> int:
    """Write a file through a temporary name, flushed to disk. Returns its size."""
    tmp = path.with_name(path.name + ".tmp")
    with tmp.open("wb") as f:
        write(f)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(path)
    return path.stat().st_size


def _clear_directory(path: Path) -> None:
    for entry in path.iterdir():
        if entry.is_dir() and not entry.is_symlink():
            shutil.rmtree(entry, ignore_errors=True)
        else:
            entry.unlink(missing_ok=True)


def summarize(name: str, value: Any) -> dict[str, Any] | None:
    """The variables-comm record for a top-level value, with its first level of children."""
    from .inspectors import get_inspector
    from .variables import _summarize_children, _summarize_variable

    summary = _summarize_variable(name, value)
    if summary is None:
        return None
    record = summary.dict()
    record.pop("load_state", None)
    children: list[dict[str, Any]] = []
    truncated = False
    if summary.has_children:
        with contextlib.suppress(Exception):
            children = [c.dict() for c in _summarize_children(value, MAX_SAVED_CHILDREN + 1)]
            truncated = len(children) > MAX_SAVED_CHILDREN or (
                get_inspector(value).get_length() > MAX_SAVED_CHILDREN
            )
            children = children[:MAX_SAVED_CHILDREN]
    record["children"] = children
    record["children_truncated"] = truncated
    return record


def estimate_size(value: Any) -> int:
    """A cheap, rough in-memory size."""
    nbytes = getattr(value, "nbytes", None)
    if isinstance(nbytes, int):
        return nbytes
    if _is_exact(value, "pandas.DataFrame") or _is_exact(value, "pandas.core.frame.DataFrame"):
        with contextlib.suppress(Exception):
            return int(value.memory_usage(index=True, deep=False).sum())
    with contextlib.suppress(Exception):
        from .inspectors import get_inspector

        return int(get_inspector(value).get_size())
    return 0


class ProcessSnapshot:
    """Process state at kernel start, to save only what the user changed."""

    def __init__(self) -> None:
        self.environ = dict(os.environ)
        self.path = list(sys.path)
        self.modules = set(sys.modules)


def save(
    ns: Mapping[str, Any],
    names: list[str],
    path: str,
    *,
    snapshot: ProcessSnapshot,
    execution_count: int,
    unserializable: str = "skip",
    max_bytes: int | None = None,
    carried: list[tuple[str, str, dict[str, Any], dict[str, Any] | None]] = (),  # type: ignore[assignment]
    plots: Sequence[tuple[Any, dict[str, Any]]] = (),
    explorers: Sequence[tuple[Any, dict[str, Any]]] = (),
    progress: Callable[[int, int, int, str | None], None] | None = None,
    cancelled: Callable[[], bool] = lambda: False,
) -> dict[str, Any]:
    """
    Save the top-level `names` of `ns` into the empty directory `path`.

    `carried` lists failed objects from an earlier restore to copy into this one, as tuples of
    (name, file path, manifest entry, variables record).

    `plots` lists the plots to save, oldest first, as tuples of (figure, JSON record). They are
    optional: the oldest are left out to stay within `max_bytes`, and those that cannot be saved
    never fail the save.

    `explorers` lists the open data explorers, as tuples of (table, JSON record). The table is None
    if it is in the namespace. The others are optional, like plots.

    Returns the `suspend_complete` content for a successful save. Raises
    SuspendCancelledError, SuspendBlockedError or MaxBytesExceededError, after removing
    everything it wrote.
    """
    while True:
        try:
            return _save(
                ns,
                names,
                Path(path),
                snapshot=snapshot,
                execution_count=execution_count,
                unserializable=unserializable,
                max_bytes=max_bytes,
                carried=carried,
                plots=plots,
                explorers=explorers,
                progress=progress or (lambda *_: None),
                cancelled=cancelled,
            )
        except BaseException as err:  # noqa: PERF203
            _clear_directory(Path(path))
            in_ns = [e for e in explorers if e[0] is None]
            if (
                not (plots or len(in_ns) < len(explorers))
                or not isinstance(err, Exception)
                or isinstance(err, (SuspendCancelledError, SuspendBlockedError))
            ):
                raise
            if not plots:
                logger.info("Saving again without unnamed tables", exc_info=True)
                explorers = in_ns
                continue
            keep = len(plots) // 2 if isinstance(err, MaxBytesExceededError) else 0
            logger.info(
                "Saving again with the newest %d of %d plots", keep, len(plots), exc_info=True
            )
            plots = plots[len(plots) - keep :]


def _save(
    ns,
    names,
    path: Path,
    *,
    snapshot,
    execution_count,
    unserializable,
    max_bytes,
    carried,
    plots,
    explorers,
    progress,
    cancelled,
):
    objects_dir = path / "objects"
    objects_dir.mkdir(exist_ok=True)

    modules: dict[str, str] = {}
    aliases: dict[str, str] = {}
    skipped: dict[str, tuple[str, str]] = {}
    refs: dict[int, str] = {}
    canon: list[str] = []
    for name in names:
        value = ns[name]
        if isinstance(value, types.ModuleType):
            modules[name] = value.__name__
            continue
        reason = _unserializable_reason(value)
        if reason is not None:
            skipped[name] = (get_qualname(type(value)), reason)
            continue
        if _identity_meaningful(value):
            if id(value) in refs:
                aliases[name] = refs[id(value)]
                continue
            refs[id(value)] = name
        canon.append(name)

    # Objects reached from more than one variable are saved once, under a hidden name.
    values = {name: ns[name] for name in canon}
    token = uuid.uuid4().hex[:8]

    # The object of a plot or explorer is saved like a variable, under a hidden name if it has no
    # other.
    def view_object(value: Any, suffix: str) -> str:
        if id(value) not in refs:
            refs[id(value)] = f"#{token}.{suffix}"
            values[refs[id(value)]] = value
        return refs[id(value)]

    plot_objects = [view_object(figure, f"p{i}") for i, (figure, _) in enumerate(plots)]
    explorer_objects = [
        None if table is None else view_object(table, f"e{i}")
        for i, (table, _) in enumerate(explorers)
    ]
    view_objects = {name for name in [*plot_objects, *explorer_objects] if name is not None}

    # Canvases are not saved, and lead to the kernel.
    stop = {*refs, id(ns), id(builtins.__dict__), *(id(figure.canvas) for figure, _ in plots)}
    for i, value in enumerate(_shared_objects(list(values.values()), stop)):
        values[f"#{token}.{i}"] = value
        refs[id(value)] = f"#{token}.{i}"

    bytes_done = 0
    counter = iter(range(sys.maxsize))
    entries: dict[str, dict[str, Any]] = {}
    unsaved: set[str] = set()

    def check_budget(size: int) -> None:
        nonlocal bytes_done
        bytes_done += size
        if max_bytes is not None and bytes_done > max_bytes:
            raise MaxBytesExceededError

    def remove(entry: Mapping[str, Any]) -> None:
        nonlocal bytes_done
        bytes_done -= entry["bytes"]
        (objects_dir / entry["file"]).unlink(missing_ok=True)

    def dump(own: set[str], value: Any) -> dict[str, Any]:
        key = f"o{next(counter)}"
        native = None if len(own) > 1 else _native_format(value, refs)
        if native is not None:
            fmt, extra = native
            file = f"{key}.{fmt}"
            size = _fsync_write(objects_dir / file, lambda f: _write_native(fmt, value, f))
            entry = {"file": file, "format": fmt, "load_deps": [], "call_deps": [], **extra}
        else:
            pickler_ref: list[_Pickler] = []

            def write(f):
                pickler = _Pickler(f, ns, refs, own)
                pickler_ref.append(pickler)
                pickler.dump(value)

            file = f"{key}.pkl"
            size = _fsync_write(objects_dir / file, write)
            pickler = pickler_ref[0]
            entry = {
                "file": file,
                "format": "pickle",
                "load_deps": sorted(pickler.load_deps),
                "call_deps": sorted(pickler.call_deps - own),
            }
        entry["bytes"] = size
        check_budget(size)
        return entry

    def try_dump(name: str) -> None:
        try:
            entries[name] = dump({name}, values[name])
        except (MaxBytesExceededError, KeyboardInterrupt):
            raise
        except Exception as err:
            logger.debug("Could not save %s", name, exc_info=True)
            unsaved.add(name)
            refs.pop(id(values[name]), None)
            if not name.startswith("#"):
                skipped[name] = (get_qualname(type(values[name])), f"{type(err).__name__}: {err}")
            for tmp in objects_dir.glob("*.tmp"):
                tmp.unlink(missing_ok=True)

    total = len(canon) + len(carried)
    for i, name in enumerate(canon):
        if cancelled():
            raise SuspendCancelledError
        progress(i, total, bytes_done, name)
        try_dump(name)

    # Save the shared objects that were referred to. A reference to something that could not be
    # saved cannot load: re-save the referrers, which then embed it (and usually fail too).
    while True:
        if cancelled():
            raise SuspendCancelledError
        broken = [n for n, e in entries.items() if unsaved.intersection(e["load_deps"])]
        for name in broken:
            remove(entries.pop(name))
        needed = {d for e in entries.values() for d in e["load_deps"]} | view_objects
        needed -= entries.keys() | unsaved | set(broken)
        if not broken and not needed:
            break
        for name in [*broken, *sorted(needed)]:
            try_dump(name)

    # Variables that refer to each other in a cycle go in one file.
    load_edges = {n: e["load_deps"] for n, e in entries.items()}
    for component in _strongly_connected(list(entries), load_edges):
        if len(component) == 1:
            continue
        if cancelled():
            raise SuspendCancelledError
        members = set(component)
        group = dump(members, {m: values[m] for m in component})
        call_deps = set()
        for m in component:
            call_deps.update(entries[m]["call_deps"])
            remove(entries[m])
        load_deps = sorted(set(group["load_deps"]) - members)
        for m in component:
            entries[m] = {
                **group,
                "group": True,
                "load_deps": load_deps,
                "call_deps": sorted(call_deps - members),
                "bytes": group["bytes"] // len(component),
            }

    unserializable_names = [n for n in names if n in skipped]
    if unserializable == "block" and unserializable_names:
        raise SuspendBlockedError(unserializable_names)

    # Aliases of skipped variables are skipped too.
    for alias, target in list(aliases.items()):
        if target not in entries:
            skipped[alias] = skipped.get(target, (get_qualname(type(ns[alias])), "Not saved"))
            del aliases[alias]

    # Failed objects from an earlier restore keep their files.
    failed: dict[str, str] = {}
    records: dict[str, dict[str, Any] | None] = {}
    for name, src, entry, record in carried:
        if cancelled():
            raise SuspendCancelledError
        file = f"o{next(counter)}{Path(src).suffix}"
        dst = objects_dir / file
        try:
            dst.hardlink_to(src)
        except OSError:
            shutil.copyfile(src, dst)
        entries[name] = {**entry, "file": file, "group": False}
        check_budget(entry["bytes"])
        if not name.startswith("#"):
            failed[name] = entry.get("error", "")
            records[name] = record

    progress(total, total, bytes_done, None)

    variables = []
    for name in names:
        if name in entries or name in aliases:
            record = records[name] if name in records else summarize(name, ns[name])
            if record is not None:
                record["disk_bytes"] = entries[name]["bytes"] if name in entries else 0
                variables.append(record)
    for name, _src, _entry, record in carried:
        if name not in names and record is not None:
            variables.append(record)

    _fsync_write(
        path / "variables.json",
        lambda f: f.write(json.dumps({"version": 1, "variables": variables}).encode()),
    )

    random_state: dict[str, Any] = {"random": random.getstate()}
    numpy_random = sys.modules.get("numpy.random")
    if numpy_random is not None:
        with contextlib.suppress(Exception):
            random_state["numpy"] = numpy_random.get_state()
    _fsync_write(path / "state.pkl", lambda f: pickle.dump(random_state, f))

    manifest = {
        "version": FORMAT_VERSION,
        "python": platform.python_version(),
        "cloudpickle": cloudpickle.__version__,
        "execution_count": execution_count,
        "cwd": str(Path.cwd()),
        "environ": {k: v for k, v in os.environ.items() if snapshot.environ.get(k) != v},
        "environ_unset": [k for k in snapshot.environ if k not in os.environ],
        "sys_path": [p for p in sys.path if p not in snapshot.path],
        "imports": sorted(
            m for m in set(sys.modules) - snapshot.modules if "." not in m and not m.startswith("_")
        ),
        "modules": modules,
        "aliases": aliases,
        "objects": entries,
        "failed": failed,
        "plots": [
            {**record, "object": name}
            for name, (_, record) in zip(plot_objects, plots, strict=True)
            if name in entries
        ],
        "explorers": [
            {**record, "object": name}
            for name, (_, record) in zip(explorer_objects, explorers, strict=True)
            if name is None or name in entries
        ],
    }
    _fsync_write(
        path / "manifest.json",
        lambda f: f.write(json.dumps(manifest, indent=1).encode()),
    )
    with contextlib.suppress(OSError):
        fd = os.open(path, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)

    return {
        "status": "ok",
        "bytes": bytes_done,
        "object_count": sum(not n.startswith("#") for n in entries) + len(aliases) + len(modules),
        "skipped": [{"name": n, "type": t, "reason": r} for n, (t, r) in sorted(skipped.items())],
    }


# --- Restore -------------------------------------------------------------------------------------


class _Unpickler(pickle.Unpickler):
    def __init__(self, file, restorer: Restorer):
        super().__init__(file)
        self.restorer = restorer

    def persistent_load(self, pid):  # type: ignore[override]
        if pid == "ns":
            return self.restorer.ns
        return self.restorer.get(pid[2:])


class LoadError(Exception):
    pass


def _import(module: str) -> types.ModuleType | Exception:
    try:
        return importlib.import_module(module)
    except Exception as err:
        return err


class Restorer:
    """
    The pending table of a restored session.

    Pending variables are not in the user namespace. `load` reads one (and what it depends on)
    from disk into the namespace; `on_event(name, state, error)` reports each change. All methods
    run on the main thread.
    """

    def __init__(
        self, path: str, ns: dict[str, Any], on_event: Callable[[str, str, str | None], None]
    ):
        self.path = Path(path)
        self.ns = ns
        self.on_event = on_event
        self.manifest: dict[str, Any] = json.loads((self.path / "manifest.json").read_bytes())
        if self.manifest.get("version") != FORMAT_VERSION:
            raise ValueError(f"Unsupported suspend format: {self.manifest.get('version')}")
        self.objects: dict[str, dict[str, Any]] = self.manifest["objects"]
        self.aliases: dict[str, str] = self.manifest["aliases"]
        self.records: dict[str, dict[str, Any]] = {}
        with contextlib.suppress(OSError, ValueError):
            for record in json.loads((self.path / "variables.json").read_bytes())["variables"]:
                self.records[record["display_name"]] = record
        # Values as loaded from disk, by name. Persistent references resolve here, not in the
        # namespace, so they keep pointing at the saved object after the user reassigns a name.
        self.memo: dict[str, Any] = {}
        self.pending: set[str] = {n for n in self.objects if not n.startswith("#")} | set(
            self.aliases
        )
        self.failed: dict[str, str] = {}
        self.loading: set[str] = set()
        for name, error in self.manifest.get("failed", {}).items():
            self.pending.discard(name)
            self.failed[name] = error
        self.loaded_bytes = 0
        self.loaded_objects = 0

    # Totals for restore_progress and the prepare reply.

    def size(self, name: str) -> int:
        entry = self.objects.get(name)
        return entry["bytes"] if entry else 0

    @property
    def total_bytes(self) -> int:
        return sum(e["bytes"] for e in self.objects.values())

    @property
    def total_objects(self) -> int:
        visible = sum(not n.startswith("#") for n in self.objects)
        return visible + len(self.aliases) + len(self.manifest["modules"])

    def restore_process_state(self, shell: Any) -> list[str]:
        """Restore working directory, environment, paths, imports and counters. Returns warnings."""
        m = self.manifest
        warnings = []
        if m["python"].split(".")[:2] != platform.python_version().split(".")[:2]:
            warnings.append(
                f"This session was saved with Python {m['python']}; functions defined "
                "in it, and classes and objects that use them, cannot be restored."
            )
        try:
            os.chdir(m["cwd"])
        except OSError as err:
            warnings.append(f"Could not change to the working directory {m['cwd']}: {err}")
        os.environ.update(m["environ"])
        for k in m["environ_unset"]:
            os.environ.pop(k, None)
        for p in reversed(m["sys_path"]):
            if p not in sys.path:
                sys.path.insert(0, p)
        for module in m["imports"]:
            if isinstance(_import(module), Exception):
                logger.debug("Could not import %s", module)
        for name, module in m["modules"].items():
            value = _import(module)
            if isinstance(value, Exception):
                warnings.append(f"Module '{module}' could not be imported: {value}")
                self.failed[name] = f"{type(value).__name__}: {value}"
            else:
                self.ns[name] = value
                self.loaded_objects += 1
        with contextlib.suppress(Exception):
            state = pickle.loads((self.path / "state.pkl").read_bytes())
            random.setstate(state["random"])
            if "numpy" in state:
                sys.modules["numpy.random"].set_state(state["numpy"])
        shell.execution_count = m["execution_count"]
        return warnings

    def get(self, name: str) -> Any:
        """The saved value of `name`, loading it (and its group) from disk if needed."""
        if name in self.memo:
            return self.memo[name]
        if name in self.aliases:
            return self.get(self.aliases[name])
        if name in self.failed:
            raise LoadError(f"'{name}' could not be restored: {self.failed[name]}")
        if name in self.manifest["modules"]:
            value = _import(self.manifest["modules"][name])
            if isinstance(value, Exception):
                raise value
            self._assign(name, value)
            return value
        entry = self.objects.get(name)
        if entry is None:
            raise LoadError(f"'{name}' was not saved")
        path = self.path / "objects" / entry["file"]
        try:
            if entry["format"] == "pickle":
                with path.open("rb") as f:
                    value = _Unpickler(f, self).load()
            else:
                value = _read_native(entry["format"], path, entry)
        except Exception as err:
            logger.warning("Could not restore %s", name, exc_info=True)
            error = f"{type(err).__name__}: {err}"
            members = [m for m, e in self.objects.items() if e["file"] == entry["file"]]
            for member in members:
                if member in self.pending:
                    self._fail(member, error)
            raise
        members = value if entry.get("group") else {name: value}
        self.memo.update(members)
        for member, member_value in members.items():
            if member.startswith("#"):
                self.loaded_bytes += self.size(member)
            else:
                self._assign(member, member_value)
        return self.memo[name]

    def _assign(self, name: str, value: Any) -> None:
        targets = [name] + [a for a, t in self.aliases.items() if t == name]
        for target in targets:
            if target in self.pending and target in self.ns:
                # The user assigned it before it loaded.
                self._discard(target)
            elif target in self.pending:
                self.pending.discard(target)
                self.loading.discard(target)
                self.ns[target] = value
                self.loaded_bytes += self.size(target)
                self.loaded_objects += 1
                self.on_event(target, "loaded", None)

    def load(self, name: str) -> bool:
        """Load a pending name into the namespace. Returns False if it failed."""
        if name not in self.pending:
            return name not in self.failed
        if name in self.ns:
            # The user assigned it before it loaded.
            self.discard([name])
            return True
        self.loading.add(name)
        self.on_event(name, "loading", None)
        try:
            self.get(name)
        except KeyboardInterrupt:
            self.loading.discard(name)
            self.on_event(name, "pending", None)
            raise
        except Exception as err:
            if name in self.pending:
                self._fail(name, f"{type(err).__name__}: {err}")
            return False
        finally:
            self._release()
        return True

    def load_plots(self) -> list[tuple[Any, dict[str, Any]]]:
        """Load the figures of the saved plots, as `save` takes them, and what drawing them needs."""
        plots = []
        for record in self.manifest.get("plots", []):
            # A figure that fails to load is logged, and its plot left out.
            with contextlib.suppress(Exception):
                plots.append((self.get(record["object"]), record))
        for name in self.dependencies(record["object"] for _, record in plots):
            self.load(name)
        self._release()
        return plots

    def load_explorers(self) -> list[tuple[Any, dict[str, Any]]]:
        """The saved explorers, as `save` takes them. Loads the tables that are not variables."""
        explorers = []
        for record in self.manifest.get("explorers", []):
            # A table that fails to load is logged, and its explorer left out.
            with contextlib.suppress(Exception):
                name = record["object"]
                explorers.append((None if name is None else self.get(name), record))
        self._release()
        return explorers

    def _release(self) -> None:
        # Values loaded only to resolve references are not needed once nothing is pending.
        if not self.pending:
            self.memo.clear()

    def _fail(self, name: str, error: str) -> None:
        self.pending.discard(name)
        self.loading.discard(name)
        self.failed[name] = error
        self.on_event(name, "failed", error)
        # Aliases of a failed object fail with it.
        for alias, target in self.aliases.items():
            if target == name and alias in self.pending:
                self._fail(alias, error)

    def retry(self, names: Iterable[str]) -> None:
        """Make failed names pending again, with the failed objects they need."""
        todo = list(names)
        while todo:
            name = todo.pop()
            if self.failed.pop(name, None) is None:
                continue
            self.pending.add(name)
            target = self.aliases.get(name, name)
            entry = self.objects.get(target)
            todo.append(target)
            todo += [a for a, t in self.aliases.items() if t == target]
            if entry is not None:
                todo += entry["load_deps"]
                todo += [m for m, e in self.objects.items() if e["file"] == entry["file"]]

    def discard(self, names: Iterable[str] | None = None) -> None:
        """Drop pending or failed names without loading them; all of them by default."""
        for name in [*self.pending, *self.failed] if names is None else names:
            self._discard(name)
        self._release()

    def _discard(self, name: str) -> None:
        if name in self.pending or name in self.failed:
            self.pending.discard(name)
            self.loading.discard(name)
            self.failed.pop(name, None)
            self.on_event(name, "discarded", None)

    def _cost(self, name: str) -> int:
        """Bytes to read to load a name; an alias costs what its target does."""
        return self.size(self.aliases.get(name, name))

    def next_pending(self) -> str | None:
        """The smallest pending object."""
        return min(self.pending, key=lambda n: (self._cost(n), n), default=None)

    def load_small(self, max_seconds: float, max_bytes: int) -> None:
        """Load objects smallest first within a time and size budget."""
        start = time.monotonic()
        loaded = 0
        while self.pending and time.monotonic() - start < max_seconds:
            name = self.next_pending()
            assert name is not None
            loaded += self._cost(name)
            if loaded > max_bytes:
                break
            self.load(name)

    def dependencies(self, names: Iterable[str]) -> list[str]:
        """
        Pending names needed before code that uses `names` can run.

        Follows both load and call dependencies, through loaded objects too: a loaded function
        can still read a pending global.
        """
        seen: set[str] = set()
        todo = list(names)
        while todo:
            name = todo.pop()
            if name in seen:
                continue
            seen.add(name)
            name = self.aliases.get(name, name)
            seen.add(name)
            entry = self.objects.get(name)
            if entry is not None:
                todo += entry["load_deps"] + entry["call_deps"]
        return sorted(n for n in seen if n in self.pending)

    def before_cell(self, tree: ast.AST) -> list[str]:
        """
        Load what a cell needs before it runs. Returns pending or failed names the cell deletes.

        Code the parser cannot see through (eval, magics and so on) waits for the whole restore.
        """
        loads: set[str] = set()
        deletes: set[str] = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Name):
                if isinstance(node.ctx, ast.Load):
                    loads.add(node.id)
                elif isinstance(node.ctx, ast.Del):
                    deletes.add(node.id)
            elif isinstance(node, ast.AugAssign) and isinstance(node.target, ast.Name):
                loads.add(node.target.id)
        dynamic = loads & _DYNAMIC_NAMES
        for name in sorted(self.pending) if dynamic else self.dependencies(loads):
            self.load(name)
        deleted = sorted(n for n in deletes - loads if n in self.pending or n in self.failed)
        self.discard(deleted)
        return deleted

    def after_cell(self) -> None:
        """Names the user assigned while pending or failed keep the new value."""
        self.discard([n for n in [*self.pending, *self.failed] if n in self.ns])

    def carried(self) -> list[tuple[str, str, dict[str, Any], dict[str, Any] | None]]:
        """Failed objects and the shared objects they refer to, as `save` takes them."""
        result = []
        todo = list(self.failed)
        seen = set(todo)
        while todo:
            name = todo.pop(0)
            entry = self.objects.get(name)
            if entry is None or entry.get("group"):
                continue
            path = self.path / "objects" / entry["file"]
            if not path.exists():
                continue
            if name.startswith("#"):
                result.append((name, str(path), entry, None))
            else:
                error = self.failed[name]
                result.append((name, str(path), {**entry, "error": error}, self.records.get(name)))
            hidden = [d for d in entry["load_deps"] if d.startswith("#") and d not in seen]
            seen.update(hidden)
            todo += hidden
        return result

    def record(self, name: str) -> dict[str, Any] | None:
        """The saved variables record for a pending or failed name, with its load state."""
        record = self.records.get(name)
        if record is None:
            return None
        if name in self.failed:
            state = "failed"
        elif name in self.loading:
            state = "loading"
        else:
            state = "pending"
        return {**record, "access_key": encode_access_key(name), "load_state": state}

    def visible(self) -> list[str]:
        """Pending and failed names that are not in the namespace."""
        return [n for n in [*sorted(self.pending), *self.failed] if n not in self.ns]
