#
# Copyright (C) 2026 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#

"""
Tests for the suspend format.

Each test saves in one process and restores in another, since class identity across files
depends on per-process state (cloudpickle's class tracker).
"""

from __future__ import annotations

import json
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

POSIT_DIR = Path(__file__).parents[2]

PRELUDE = """
import ast, gc, itertools, json, os, sys
from IPython.core.interactiveshell import InteractiveShell
from positron import suspend

snapshot = suspend.ProcessSnapshot()
shell = InteractiveShell.instance()
ns = shell.user_ns
base = set(ns)
path = sys.argv[1]
events = []

def run(code):
    shell.run_cell(code).raise_error()

def user_names():
    return [n for n in ns if n not in base and n not in shell.user_ns_hidden]

def save(**kwargs):
    return suspend.save(
        ns, user_names(), path, snapshot=snapshot, execution_count=shell.execution_count, **kwargs
    )

def restorer(target=None):
    r = suspend.Restorer(path, ns if target is None else target, lambda *e: events.append(e))
    if target is None:
        r.restore_process_state(shell)
    return r

def manifest():
    with open(os.path.join(path, "manifest.json")) as f:
        return json.load(f)
"""


def _run(code: str, path: Path) -> str:
    result = subprocess.run(
        [sys.executable, "-c", PRELUDE + textwrap.dedent(code), str(path)],
        cwd=POSIT_DIR,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    return result.stdout


def _round_trip(tmp_path: Path, save_code: str, restore_code: str) -> str:
    path = tmp_path / "kernel-1"
    path.mkdir()
    _run(save_code, path)
    return _run(restore_code, path)


@pytest.mark.parametrize(
    ("setup", "fmt"),
    [
        ("x = [1, 'a', {'b': (2, 3.5)}, {4}, None]", "pickle"),
        ("x = len", "pickle"),
        ("import numpy as np; x = np.arange(12, dtype='float32').reshape(3, 4)", "npy"),
        ("import numpy as np; x = np.array([1, 'a'], dtype=object)", "pickle"),
        (
            "import pandas as pd; x = pd.DataFrame({'a': [1, 2], 's': pd.Series(['x', 'y'], dtype=object)})",
            "arrow",
        ),
        ("import pandas as pd; x = pd.DataFrame({'a': [{'k': 1}, {'j': 2}]})", "pickle"),
        (
            "import pandas as pd; x = pd.DataFrame({'a': [1, 2]}, index=pd.date_range('2026-01-01', periods=2))",
            "pickle",
        ),
        ("import polars as pl; x = pl.DataFrame({'a': [1, 2], 's': ['x', 'y']})", "pickle"),
        ("import torch; x = torch.arange(6.0)", "pt"),
        ("import torch; x = {'w': torch.ones(2), 'b': torch.zeros(1)}", "pt"),
    ],
)
def test_round_trip_values(tmp_path: Path, setup: str, fmt: str) -> None:
    if setup.startswith("import "):
        pytest.importorskip(setup.split()[1].rstrip(";"))
    out = _round_trip(
        tmp_path,
        f"""
        run({setup!r})
        import pickle
        with open(os.path.join(path, "expected.pkl"), "wb") as f:
            pickle.dump(ns["x"], f)
        save()
        print(manifest()["objects"]["x"]["format"])
        """,
        """
        import pickle
        r = restorer()
        assert r.load("x")
        with open(os.path.join(path, "expected.pkl"), "rb") as f:
            expected = pickle.load(f)
        x = ns["x"]
        assert type(x) is type(expected), (type(x), type(expected))
        if hasattr(x, "equals"):
            assert x.equals(expected) and (getattr(x, "dtypes", None) is None or list(x.dtypes) == list(expected.dtypes))
        elif type(x).__module__ == "numpy":
            assert (x == expected).all() and x.dtype == expected.dtype
        elif isinstance(x, dict) and type(next(iter(x.values()))).__module__ == "torch":
            assert x.keys() == expected.keys() and all((x[k] == expected[k]).all() for k in x)
        elif type(x).__module__ == "torch":
            assert (x == expected).all()
        else:
            assert x == expected
        print("ok")
        """,
    )
    assert out.strip() == "ok"
    assert (tmp_path / "kernel-1" / "manifest.json").exists()
    manifest = json.loads((tmp_path / "kernel-1" / "manifest.json").read_text())
    assert manifest["objects"]["x"]["format"] == fmt


def test_class_identity_in_every_load_order(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        run('''
        class A:
            k = 1
        class B(A):
            pass
        a1, a2, b1 = A(), A(), B()
        ''')
        save()
        m = manifest()
        # Instances refer to their class; they do not embed it.
        assert m["objects"]["a1"]["load_deps"] == ["A"]
        """,
        """
        from positron._vendor.cloudpickle import cloudpickle as cp
        names = ["A", "B", "a1", "a2", "b1"]
        for order in itertools.permutations(names):
            d = {}
            r = restorer(d)
            for n in order:
                assert r.load(n), r.failed
            assert type(d["a1"]) is d["A"] and type(d["a2"]) is d["A"]
            assert isinstance(d["b1"], d["A"]) and d["B"].__mro__[1] is d["A"]
            del r, d
            gc.collect()
            assert not cp._DYNAMIC_CLASS_TRACKER_BY_ID, "classes leaked between orders"
        """,
    )


def test_loading_an_instance_keeps_class_changes(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        run('''
        class A:
            k = 1
        a = A()
        ''')
        save()
        """,
        """
        r = restorer()
        r.load("A")
        run("A.k = 99")
        r.load("a")
        run("assert a.k == 99 and type(a) is A")
        """,
    )


def test_shared_references_in_every_load_order(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        run('''
        import numpy as np
        a = [1, 2]
        b = {"x": a}
        alias = a
        c1 = []
        c2 = [c1]
        c1.append(c2)
        arr = np.zeros(3)
        holder = (arr, a)
        s = "text"
        s_user = {"s": s}
        ''')
        save()
        m = manifest()
        assert m["aliases"] == {"alias": "a"}
        assert m["objects"]["c1"]["group"] and m["objects"]["c1"]["file"] == m["objects"]["c2"]["file"]
        # Strings have no meaningful identity, so they are never references.
        assert m["objects"]["s_user"]["load_deps"] == []
        """,
        """
        names = ["a", "b", "alias", "c1", "c2", "holder"]
        for order in itertools.permutations(names):
            d = {}
            r = restorer(d)
            for n in order:
                assert r.load(n), r.failed
            assert d["b"]["x"] is d["a"] and d["alias"] is d["a"]
            assert d["c1"][0] is d["c2"] and d["c2"][0] is d["c1"]
            assert d["holder"][1] is d["a"]
        """,
    )


def test_reassigned_name_keeps_saved_value_for_referrers(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        run("a = [1]; b = {'x': a}")
        save()
        """,
        """
        r = restorer()
        run("a = 'new'")
        r.after_cell()
        assert ("a", "discarded", None) in events
        r.load("b")
        run("assert a == 'new' and b == {'x': [1]}")
        """,
    )


def test_functions_use_the_live_namespace(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        run('''
        import dataclasses, enum, functools
        df = 1
        g = 10
        counter = 0
        def f():
            return df
        def outer():
            y = 5
            def inner():
                return y + g
            return inner
        inner = outer()
        lambdas = {"l": lambda: df + 1}
        part = functools.partial(f)
        def bump():
            global counter
            counter += 1
        @dataclasses.dataclass
        class Point:
            x: int
            def norm(self):
                return self.x * g
        p = Point(2)
        class Color(enum.Enum):
            RED = 1
        red = Color.RED
        def even(n):
            return n == 0 or odd(n - 1)
        def odd(n):
            return n != 0 and even(n - 1)
        def uses_comp():
            return [df for _ in range(1)]
        ''')
        save()
        m = manifest()
        assert m["objects"]["f"]["call_deps"] == ["df"]
        assert m["objects"]["uses_comp"]["call_deps"] == ["df"]
        assert m["objects"]["part"]["load_deps"] == ["f"]
        assert m["objects"]["even"]["call_deps"] == ["odd"]
        assert not m["objects"]["even"].get("group")
        """,
        """
        r = restorer()
        for n in sorted(r.pending):
            assert r.load(n), r.failed
        run('''
        df = 2
        g = 20
        assert f.__globals__ is globals() and f() == 2
        assert inner() == 25
        assert lambdas["l"]() == 3 and part() == 2
        bump(); bump()
        assert counter == 2
        assert p.norm() == 40 and p == Point(2)
        assert red is Color.RED
        assert even(4) and odd(3)
        assert uses_comp() == [2]
        assert "__builtins__" not in globals() or globals()["__builtins__"] is __builtins__
        ''')
        """,
    )


def test_functools_wrappers(tmp_path: Path) -> None:
    # Each wrapper must either restore or be skipped at save time; none may fail at load.
    _round_trip(
        tmp_path,
        """
        run('''
        import functools
        df = 3
        @functools.lru_cache(maxsize=8)
        def cached(n):
            return n * df
        cached(1)
        def deco(fn):
            @functools.wraps(fn)
            def wrapper(*args):
                return fn(*args) + 1
            return wrapper
        @deco
        def wrapped():
            return df
        @functools.singledispatch
        def dispatch(x):
            return "any"
        @dispatch.register
        def _(x: int):
            return "int"
        @functools.cache
        def plain_cache():
            return df
        class Lazy:
            @functools.cached_property
            def value(self):
                return df
            def method(self, x):
                return x
            pm = functools.partialmethod(method, 7)
        lazy = Lazy()
        @functools.total_ordering
        class Version:
            def __init__(self, n):
                self.n = n
            def __eq__(self, other):
                return self.n == other.n
            def __lt__(self, other):
                return self.n < other.n
        v1, v2 = Version(1), Version(2)
        reduced = functools.reduce(lambda a, b: a + b, [1, 2])
        ''')
        result = save()
        # singledispatch keeps a WeakKeyDictionary cache, which cannot be pickled.
        assert [s["name"] for s in result["skipped"]] == ["dispatch"], result["skipped"]
        """,
        """
        r = restorer()
        for n in sorted(r.pending):
            assert r.load(n), r.failed
        run('''
        df = 4
        assert cached(2) == 8 and cached.cache_info().currsize == 1
        assert wrapped() == 5 and wrapped.__name__ == "wrapped"
        assert plain_cache() == 4
        assert lazy.value == 4 and lazy.pm() == 7
        assert v1 < v2 and v2 >= v1
        ''')
        """,
    )


def test_main_objects_pickled_by_name_are_skipped(tmp_path: Path) -> None:
    out = _run(
        """
        run('''
        class Meta(type):
            pass
        class Odd:
            __module__ = "__main__"
            __qualname__ = "missing"
        thing = Odd()
        thing.__qualname__ = "missing"
        ''')
        result = save()
        print(json.dumps({s["name"]: s["reason"] for s in result["skipped"]}))
        """,
        _mkdir(tmp_path),
    )
    skipped = json.loads(out.strip().splitlines()[-1])
    assert "thing" in skipped
    assert "defined in __main__" in skipped["thing"]


def _mkdir(tmp_path: Path) -> Path:
    path = tmp_path / "kernel-1"
    path.mkdir()
    return path


def test_unserializable_objects_are_skipped(tmp_path: Path) -> None:
    out = _run(
        """
        run('''
        import os, sqlite3, threading
        lock = threading.Lock()
        gen = (i for i in range(3))
        con = sqlite3.connect(":memory:")
        f = open(os.devnull)
        holder = {"lock": lock}
        alias_of_lock = lock
        fine = [1, 2, 3]
        ''')
        result = save()
        print(json.dumps({s["name"]: s["reason"] for s in result["skipped"]}))
        m = manifest()
        assert list(m["objects"]) == ["fine"], m["objects"]
        assert m["modules"] == {"os": "os", "sqlite3": "sqlite3", "threading": "threading"}
        """,
        _mkdir(tmp_path),
    )
    skipped = json.loads(out.strip().splitlines()[-1])
    assert skipped["lock"] == "Locks cannot be saved"
    assert skipped["gen"] == "Generators cannot be saved"
    assert skipped["con"] == "Database connections cannot be saved"
    assert skipped["f"] == "Open files cannot be saved"
    assert set(skipped) == {"lock", "gen", "con", "f", "holder", "alias_of_lock"}


def test_unserializable_block_cleans_up(tmp_path: Path) -> None:
    path = _mkdir(tmp_path)
    _run(
        """
        run("import threading; lock = threading.Lock(); x = [1]")
        try:
            save(unserializable="block")
        except suspend.SuspendBlockedError as err:
            assert err.objects == ["lock"]
        else:
            raise AssertionError("expected a blocker")
        """,
        path,
    )
    assert list(path.iterdir()) == []


@pytest.mark.parametrize(
    ("kwargs", "error"),
    [
        ("max_bytes=100", "MaxBytesExceededError"),
        ("cancelled=lambda: True", "SuspendCancelledError"),
    ],
)
def test_failed_save_cleans_up(tmp_path: Path, kwargs: str, error: str) -> None:
    path = _mkdir(tmp_path)
    _run(
        f"""
        run("x = list(range(1000)); y = 'a' * 1000")
        try:
            save({kwargs})
        except suspend.{error}:
            pass
        else:
            raise AssertionError("expected {error}")
        """,
        path,
    )
    assert list(path.iterdir()) == []


def test_process_state(tmp_path: Path) -> None:
    workdir = tmp_path / "work"
    workdir.mkdir()
    _round_trip(
        tmp_path,
        f"""
        run('''
        import os, random, sys
        os.chdir({str(workdir)!r})
        os.environ["SUSPEND_TEST_VAR"] = "1"
        sys.path.append("/suspend/test/path")
        import json as js
        ''')
        shell.execution_count = 42
        save()
        """,
        f"""
        r = restorer()
        assert os.getcwd() == os.path.realpath({str(workdir)!r}) or os.getcwd() == {str(workdir)!r}
        assert os.environ["SUSPEND_TEST_VAR"] == "1"
        assert "/suspend/test/path" in sys.path
        assert ns["js"] is json
        assert shell.execution_count == 42
        """,
    )


def test_random_state_restored(tmp_path: Path) -> None:
    out = _round_trip(
        tmp_path,
        """
        import random
        random.seed(5)
        save()
        print(random.random())
        """,
        """
        import random
        restorer()
        print(random.random())
        """,
    )
    path = tmp_path / "kernel-1"
    first = _run("import random; random.seed(5); print(random.random())", path)
    assert out.strip() == first.strip()


def test_before_cell_loads_what_the_cell_uses(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        run('''
        df = [1, 2]
        def f():
            return df
        other = {"big": 1}
        x = 1
        doomed = 2
        ''')
        save()
        """,
        """
        r = restorer()
        assert r.before_cell(ast.parse("y = f()")) == []
        # The call dependency of f loads with it.
        assert "f" in ns and "df" in ns and "other" in r.pending
        r.before_cell(ast.parse("x += 1"))
        assert "x" in ns
        assert r.before_cell(ast.parse("del doomed")) == ["doomed"]
        assert ("doomed", "discarded", None) in events
        r.before_cell(ast.parse("eval('other')"))
        assert not r.pending
        """,
    )


def test_loaded_function_pulls_in_pending_global(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        run("df = [1]\\ndef f():\\n    return df")
        save()
        """,
        """
        r = restorer()
        r.load("f")
        assert "df" in r.pending
        r.before_cell(ast.parse("f()"))
        assert "df" in ns
        """,
    )


def test_failure_is_isolated(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        run("a = [1]; b = {'x': a}; c = 'ok'; alias = a")
        save()
        objects = manifest()["objects"]
        with open(os.path.join(path, "objects", objects["a"]["file"]), "wb") as f:
            f.write(b"not a pickle")
        """,
        """
        r = restorer()
        assert not r.load("b")
        assert set(r.failed) == {"a", "b", "alias"}
        assert r.load("c") and ns["c"] == "ok"
        states = [(n, s) for n, s, _ in events]
        assert ("a", "failed") in states and ("b", "failed") in states
        # Failed objects keep their files and carry into a new suspend.
        carried = {name for name, *_ in r.carried()}
        assert carried == {"a", "b"}
        """,
    )


def test_retry_and_discard_failed_objects(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        run("a = [1]; b = {'x': a}; alias = a; c = [2]; d = [3]; e = [4]; import json as m")
        save()
        objects = manifest()["objects"]
        for name in "acde":
            file = os.path.join(path, "objects", objects[name]["file"])
            os.rename(file, file + ".good")
            with open(file, "wb") as f:
                f.write(b"not a pickle")
        m = manifest()
        m["modules"]["m"] = "late_module"
        with open(os.path.join(path, "manifest.json"), "w") as f:
            json.dump(m, f)
        """,
        """
        r = restorer()
        for name in sorted(r.pending):
            r.load(name)
        assert set(r.failed) == {"a", "b", "alias", "c", "d", "e", "m"}
        # A module that failed to import imports on retry.
        sys.path.insert(0, os.path.dirname(path))
        with open(os.path.join(os.path.dirname(path), "late_module.py"), "w") as f:
            f.write("X = 1")
        r.retry(["m"])
        assert r.load("m") and ns["m"].X == 1
        objects = r.objects
        file = os.path.join(path, "objects", objects["a"]["file"])
        os.replace(file + ".good", file)
        # Retrying b retries the failed object it refers to, and that object's alias.
        r.retry(["b"])
        assert r.pending == {"a", "b", "alias"}
        assert r.load("b") and ns["b"]["x"] is ns["a"] is ns["alias"]
        # A cell that deletes or replaces a failed name drops it.
        assert r.before_cell(ast.parse("del d")) == ["d"]
        ns["e"] = "new"
        r.after_cell()
        assert set(r.failed) == {"c"} and ns["e"] == "new"
        r.discard()
        assert not r.failed
        assert [n for n, s, _ in events if s == "discarded"] == ["d", "e", "c"]
        """,
    )


def test_resuspend_carries_failed_objects(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        run("a = [1]; c = 'ok'")
        save()
        objects = manifest()["objects"]
        with open(os.path.join(path, "objects", objects["a"]["file"]), "wb") as f:
            f.write(b"not a pickle")
        """,
        """
        r = restorer()
        r.load("a")
        r.load("c")
        second = os.path.join(os.path.dirname(path), "kernel-2")
        os.mkdir(second)
        suspend.save(ns, ["c"], second, snapshot=snapshot, execution_count=1, carried=r.carried())
        r2 = suspend.Restorer(second, {}, lambda *e: None)
        assert set(r2.failed) == {"a"} and r2.pending == {"c"}
        assert [v["display_name"] for v in json.load(open(os.path.join(second, "variables.json")))["variables"]] == ["c", "a"]
        """,
    )


def test_variables_json(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        run("big = list(range(150)); n = 5; import os")
        save()
        """,
        """
        with open(os.path.join(path, "variables.json")) as f:
            data = json.load(f)
        records = {v["display_name"]: v for v in data["variables"]}
        assert data["version"] == 1 and set(records) == {"big", "n"}
        big = records["big"]
        assert big["display_type"] == "list [150]" and big["length"] == 150
        assert len(big["children"]) == 100 and big["children_truncated"]
        assert big["disk_bytes"] > 0 and "load_state" not in big
        r = restorer()
        assert r.record("big")["load_state"] == "pending"
        """,
    )


def test_python_version_mismatch_is_a_warning(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        run("x = 1")
        save()
        m = manifest()
        m["python"] = "3.0.0"
        with open(os.path.join(path, "manifest.json"), "w") as f:
            json.dump(m, f)
        """,
        """
        r = suspend.Restorer(path, ns, lambda *e: None)
        warnings = r.restore_process_state(shell)
        assert "Python 3.0.0" in warnings[0]
        assert r.load("x")
        """,
    )


def test_code_from_another_python_version_is_not_loaded(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        run("import collections")
        run("def double(a): return a * 2")
        run("class Greeter:\\n    def hi(self): return 'hi'")
        run("greeter = Greeter()")
        run("counts = collections.defaultdict(lambda: 0, a=1)")
        run("data = {'a': [1, 2]}")
        suspend.importlib.util.MAGIC_NUMBER = b"other"
        save()
        """,
        """
        r = restorer()
        loaded = {n: r.load(n) for n in ["double", "Greeter", "greeter", "counts", "data"]}
        assert loaded == {
            "double": False, "Greeter": False, "greeter": False, "counts": False, "data": True
        }
        assert all("compiled by Python" in error for error in r.failed.values()), r.failed
        """,
    )


def test_restored_pyplot_figure_is_detached(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        import matplotlib
        matplotlib.use("agg")
        run("import matplotlib.pyplot as plt; fig, ax = plt.subplots(); ax.plot([1, 2])")
        save()
        """,
        """
        import matplotlib
        matplotlib.use("agg")
        import matplotlib.pyplot as plt
        r = restorer()
        assert r.load("fig") and r.load("ax")
        # Not re-registered with pyplot, so no backend opens a plot for it.
        assert plt.get_fignums() == []
        assert ns["ax"].figure is ns["fig"]
        import io
        ns["fig"].savefig(io.BytesIO(), format="png")
        """,
    )


def test_load_small_respects_budget(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        run("import numpy as np; small = 1; big = np.zeros(4_000_000); big_alias = big")
        save()
        """,
        """
        r = restorer()
        r.load_small(0.25, 16 * 1024 * 1024)
        assert "small" in ns and r.pending == {"big", "big_alias"}
        assert r.next_pending() == "big"
        """,
    )


SHARED_SETUP = """
run('''
import numpy as np
def make_counter():
    n = 0
    def inc():
        nonlocal n
        n += 1
    def get_n():
        return n
    return inc, get_n
inc, get_n = make_counter()
inc()
inner = [0]
d1 = {"x": inner}
d2 = {"x": inner}
arr = np.arange(4.0)
a1 = {"a": arr}
a2 = {"a": arr}
p, q = [], []
p.append(q)
q.append(p)
c1 = {"p": p}
c2 = {"p": p, "q": q}
loop = []
l1 = {"loop": loop}
l2 = {"loop": loop}
loop.append(l1)
def outer():
    def rec(k):
        return 0 if k == 0 else rec(k - 1) + 1
    return rec
rec = outer()
del inner, arr, p, q, loop
''')
save()
"""


def test_shared_below_top_level_in_every_load_order(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        SHARED_SETUP
        + textwrap.dedent(
            """
        m = manifest()
        hidden = {n: e for n, e in m["objects"].items() if n.startswith("#")}
        # The cell, the list, the array, p and q, and the list in the l1 cycle.
        assert len(hidden) == 6, hidden
        assert sorted(e["format"] for e in hidden.values()).count("npy") == 1
        # A cycle through a hidden object is grouped with the variable.
        assert m["objects"]["l1"]["group"]
        # So is a cycle between two hidden objects (p and q): two groups, three hidden members.
        files = [e["file"] for e in hidden.values() if e.get("group")]
        assert len(files) == 3 and len(set(files)) == 2, files
        """
        ),
        """
        import random
        names = ["inc", "get_n", "d1", "d2", "a1", "a2", "c1", "c2", "l1", "l2"]
        orders = [names, names[::-1]] + [random.sample(names, len(names)) for _ in range(30)]
        for order in orders:
            d = {}
            r = restorer(d)
            for n in order:
                assert r.load(n), r.failed
            assert d["inc"].__closure__[0] is d["get_n"].__closure__[0]
            d["inc"](); d["inc"]()
            assert d["get_n"]() == 3
            assert d["d1"]["x"] is d["d2"]["x"]
            assert d["a1"]["a"] is d["a2"]["a"]
            assert d["c1"]["p"] is d["c2"]["p"] and d["c2"]["q"][0] is d["c2"]["p"]
            assert d["l1"]["loop"] is d["l2"]["loop"] and d["l2"]["loop"][0] is d["l1"]
        """,
    )


def test_shared_objects_are_hidden(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        SHARED_SETUP,
        """
        r = restorer()
        assert not any(n.startswith("#") for n in r.pending)
        assert not any(n.startswith("#") for n in r.records)
        r.load("d1")
        assert not any(n.startswith("#") for n in ns)
        run("d1['x'].append(1)")
        r.load("d2")
        r.load("rec")
        run("assert d2['x'] == [0, 1] and rec(3) == 3 and rec.__closure__[0].cell_contents is rec")
        for n in sorted(r.pending):
            r.load(n)
        # Nothing is kept for resolving references once the restore is done.
        assert r.memo == {}
        assert r.loaded_bytes == r.total_bytes
        """,
    )


def test_unsaveable_shared_object(tmp_path: Path) -> None:
    out = _run(
        """
        run("import threading; lock = [threading.Lock()]; h1 = {'l': lock}; h2 = {'l': lock}; ok = 1")
        result = save()
        print(json.dumps(sorted(s["name"] for s in result["skipped"])))
        assert not any(n.startswith("#") for n in manifest()["objects"])
        assert len(os.listdir(os.path.join(path, "objects"))) == 1
        """,
        _mkdir(tmp_path),
    )
    assert json.loads(out.strip().splitlines()[-1]) == ["h1", "h2", "lock"]


def test_carried_failed_object_keeps_its_shared_objects(tmp_path: Path) -> None:
    _round_trip(
        tmp_path,
        """
        run("inner = [0]; d1 = {'x': inner, 'bad': 1}; d2 = {'x': inner}")
        del ns["inner"]
        save()
        """,
        """
        m = manifest()
        r = restorer()
        hidden = [n for n in m["objects"] if n.startswith("#")]
        r.failed["d1"] = "broken"
        r.pending.discard("d1")
        names = sorted(name for name, *_ in r.carried())
        assert names == sorted(["d1", *hidden]), names
        """,
    )


def test_oldest_plots_are_left_out_to_fit(tmp_path: Path) -> None:
    out = _round_trip(
        tmp_path,
        """
        import numpy as np
        from matplotlib.figure import Figure
        run("x = 1")
        plots = []
        for i in range(4):
            figure = Figure()
            figure.add_subplot().imshow(np.random.rand(100, 100))
            plots.append((figure, {"number": i}))
        result = save(plots=plots, max_bytes=300_000)
        assert result["status"] == "ok" and result["bytes"] <= 300_000
        """,
        """
        r = restorer()
        print([record["number"] for _, record in r.load_plots()])
        assert r.load("x")
        """,
    )
    assert out.strip() == "[2, 3]"


def test_unnamed_tables_are_left_out_to_fit(tmp_path: Path) -> None:
    out = _round_trip(
        tmp_path,
        """
        import numpy as np
        import pandas as pd
        run("x = 1")
        table = pd.DataFrame(np.random.rand(1000, 100))
        explorers = [(None, {"id": "named"}), (table, {"id": "unnamed"})]
        assert save(explorers=explorers, max_bytes=300_000)["status"] == "ok"
        """,
        """
        r = restorer()
        print([record["id"] for _, record in r.load_explorers()])
        assert r.load("x")
        """,
    )
    assert out.strip() == "['named']"
