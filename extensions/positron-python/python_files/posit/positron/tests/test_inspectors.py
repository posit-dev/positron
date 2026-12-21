#
# Copyright (C) 2023-2024 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#
import copy
import datetime
import inspect
import sys
import types
from collections.abc import Callable, Iterable
from typing import Any

import numpy as np
import pandas as pd
import polars as pl
import pytest
from fastcore.foundation import L

from positron import inspectors
from positron.inspectors import _get_simplified_qualname, get_inspector
from positron.utils import get_qualname
from positron.variables_comm import VariableKind

from .data import (
    BOOL_CASES,
    BYTES_CASES,
    CLASSES_CASES,
    COMPLEX_CASES,
    FLOAT_CASES,
    INT_CASES,
    NUMPY_SCALAR_CASES,
    RANGE_CASES,
    STRING_CASES,
    TIMESTAMP_CASES,
)
from .utils import get_type_as_str

try:
    import geopandas
    from shapely.geometry import Polygon
except ImportError:
    geopandas = None
    Polygon = None

try:
    import torch
except ImportError:
    torch = None

try:
    import ibis
except ImportError:
    ibis = None


def verify_inspector(
    *,
    value: Any,
    length: int,
    display_value: str,
    is_truncated: bool,
    kind: str,
    display_type: str,
    type_info: str,
    has_children: bool = False,
    has_viewer: bool = False,
    check_deepcopy: bool = True,
    supports_deepcopy: bool = True,
    mutable: bool = False,
    mutate: Callable[[Any], None] | None = None,
    comparison_cost: int | None = None,
) -> None:
    # NOTE: Skip `get_size` for now, since it depends on platform, Python version, and package version.

    inspector = get_inspector(value)

    assert inspector.get_length() == length
    assert inspector.has_children() == has_children
    assert inspector.has_viewer() == has_viewer
    assert inspector.get_display_value() == (display_value, is_truncated)
    assert inspector.get_kind() == kind
    assert inspector.get_display_type() == display_type
    assert inspector.get_type_info() == type_info

    if comparison_cost is not None:
        assert inspector.get_comparison_cost() == comparison_cost

    if check_deepcopy:
        if supports_deepcopy:
            copied = inspector.deepcopy()

            if mutable:
                # Check that the value is the same.
                assert inspector.equals(copied)

                # Verify the reverse direction works (snapshot inspector vs live value).
                # This matches runtime change detection: inspector_for_snapshot.equals(live_value)
                copied_inspector = get_inspector(copied)
                assert type(copied_inspector) is type(inspector), (
                    f"deepcopy changed inspector type from {type(inspector)} to {type(copied_inspector)}"
                )
                assert copied_inspector.equals(value), (
                    "equals must work in both directions for change detection"
                )

                # Mutate the copied object, and check that the original object was not mutated.
                assert mutate is not None, (
                    "mutate function must be provided to test mutable objects"
                )
                mutate(copied)
                assert not inspector.equals(copied)
            else:
                # Deepcopying an immutable object should return the exact same object.

                # Handle an edge case where a bound method object returns a new object not equal to
                # the original but wrapping the same underlying function.
                if isinstance(value, types.MethodType):
                    assert copied.__func__ is value.__func__
                else:
                    assert copied is value
        else:
            with pytest.raises(copy.Error):
                inspector.deepcopy()


class HelperClass:
    """A helper class for testing method functions."""

    def __init__(self):
        self._x = 1

    def fn_no_args(self):
        return "No args"

    def fn_one_arg(self, x: str) -> str:
        return f"One arg {x}"

    def fn_two_args(self, x: int, y: int) -> tuple[int, int]:
        return (x, y)

    @property
    def prop(self):
        return self._x


#
# Test Booleans
#


@pytest.mark.parametrize("value", BOOL_CASES)
def test_inspect_boolean(*, value: bool) -> None:
    verify_inspector(
        value=value,
        length=0,
        is_truncated=False,
        display_value=str(value),
        kind="boolean",
        display_type="bool",
        type_info="bool",
    )


#
# Test Strings
#


@pytest.mark.parametrize("value", STRING_CASES)
def test_inspect_string(value: str) -> None:
    length = len(value)
    verify_inspector(
        value=value,
        is_truncated=False,
        display_value=repr(value),
        kind=VariableKind.String,
        display_type="str",
        type_info="str",
        length=length,
    )


#
# Test Numbers
#


@pytest.mark.parametrize("value", INT_CASES)
def test_inspect_integer(value: int) -> None:
    verify_inspector(
        value=value,
        length=0,
        is_truncated=False,
        display_value=str(value),
        kind=VariableKind.Number,
        display_type="int",
        type_info="int",
    )


@pytest.mark.parametrize("value", NUMPY_SCALAR_CASES)
def test_inspect_numpy_scalars(value: np.integer) -> None:
    dtype = str(value.dtype)
    verify_inspector(
        value=value,
        length=0,
        is_truncated=False,
        display_value=str(value),
        kind=VariableKind.Number,
        display_type=f"numpy.{dtype}",
        type_info=f"numpy.{dtype}",
    )


@pytest.mark.parametrize("value", FLOAT_CASES)
def test_inspect_float(value: float) -> None:
    verify_inspector(
        value=value,
        length=0,
        is_truncated=False,
        display_value=str(value),
        kind=VariableKind.Number,
        display_type="float",
        type_info="float",
    )


@pytest.mark.parametrize("value", COMPLEX_CASES)
def test_inspect_complex(value: complex) -> None:
    verify_inspector(
        value=value,
        length=0,
        is_truncated=False,
        display_value=str(value),
        kind=VariableKind.Number,
        display_type="complex",
        type_info="complex",
    )


#
# Test Classes
#


@pytest.mark.parametrize("value", CLASSES_CASES)
def test_inspect_classes(value: type) -> None:
    verify_inspector(
        value=value,
        length=len([p for p in dir(value) if not (p.startswith("_"))]),
        has_children=True,
        is_truncated=False,
        display_value=str(value),
        kind=VariableKind.Class,
        display_type="type",
        type_info="type",
        supports_deepcopy=False,
    )


#
# Test Bytes
#


@pytest.mark.parametrize("value", BYTES_CASES)
def test_inspect_bytes(value: bytes) -> None:
    length = len(value)
    verify_inspector(
        value=value,
        is_truncated=False,
        display_value=str(value),
        kind=VariableKind.Bytes,
        display_type=f"bytes [{length}]",
        type_info="bytes",
        length=length,
    )


BYTEARRAY_CASES = [
    bytearray(),
    bytearray(0),
    bytearray(1),
    bytearray(b"\x41\x42\x43"),
]


@pytest.mark.parametrize("value", BYTEARRAY_CASES)
def test_inspect_bytearray(value: bytearray) -> None:
    length = len(value)
    verify_inspector(
        value=value,
        is_truncated=False,
        display_value=str(value),
        kind=VariableKind.Bytes,
        display_type=f"bytearray [{length}]",
        type_info="bytearray",
        length=length,
        mutable=True,
        mutate=lambda x: x.append(0),
    )


def test_inspect_memoryview() -> None:
    byte_array = bytearray("東京", "utf-8")
    value = memoryview(byte_array)
    length = len(value)
    verify_inspector(
        value=value,
        is_truncated=False,
        display_value=str(value),
        kind=VariableKind.Bytes,
        display_type=f"memoryview [{length}]",
        type_info="memoryview",
        length=length,
        supports_deepcopy=False,
    )


#
# Test Timestamps
#


@pytest.mark.parametrize("value", TIMESTAMP_CASES)
def test_inspect_timestamp(value: datetime.datetime) -> None:
    verify_inspector(
        value=value,
        length=0,
        is_truncated=False,
        display_value=repr(value),
        kind=VariableKind.Other,
        display_type=type(value).__name__,
        type_info=get_qualname(value),
    )


#
# Test Empty
#

NONE_CASES = [None]


@pytest.mark.parametrize("value", NONE_CASES)
def test_inspect_none(value: None) -> None:
    verify_inspector(
        value=value,
        length=0,
        is_truncated=False,
        display_value="None",
        kind=VariableKind.Empty,
        display_type="NoneType",
        type_info="NoneType",
    )


#
# Test Collections
#

SET_CASES = [
    set(),
    {None},
    set(BOOL_CASES),
    set(INT_CASES),
    set(FLOAT_CASES),
    set(COMPLEX_CASES),
    set(BYTES_CASES),
    set(STRING_CASES),
]


@pytest.mark.parametrize("value", SET_CASES)
def test_inspect_set(value: set) -> None:
    length = len(value)
    verify_inspector(
        value=value,
        is_truncated=False,
        display_value=repr(value),
        kind=VariableKind.Collection,
        display_type=f"set {{{length}}}",
        type_info="set",
        length=length,
        supports_deepcopy=False,
    )


LIST_WITH_CYCLE = [1, 2]
LIST_WITH_CYCLE.append(LIST_WITH_CYCLE)  # type: ignore
LIST_CASES = [
    [],
    NONE_CASES,
    BOOL_CASES,
    INT_CASES,
    FLOAT_CASES,
    COMPLEX_CASES,
    BYTES_CASES,
    BYTEARRAY_CASES,
    STRING_CASES,
]


@pytest.mark.parametrize("value", LIST_CASES)
def test_inspect_list(value: list) -> None:
    length = len(value)
    verify_inspector(
        value=value,
        is_truncated=False,
        display_value=repr(value),
        kind=VariableKind.Collection,
        display_type=f"list [{length}]",
        type_info="list",
        length=length,
        has_children=length > 0,
        has_viewer=length > 0,
        supports_deepcopy=False,
    )


@pytest.mark.parametrize("value", RANGE_CASES)
def test_inspect_range(value: range) -> None:
    length = len(value)
    verify_inspector(
        value=value,
        is_truncated=False,
        display_value=repr(value),
        kind=VariableKind.Collection,
        display_type=f"range [{length}]",
        type_info="range",
        length=length,
    )


FASTCORE_LIST_WITH_CYCLE = L([1, 2])
FASTCORE_LIST_WITH_CYCLE.append(FASTCORE_LIST_WITH_CYCLE)  # type: ignore
FASTCORE_LIST_CASES = [
    L(),
    L(NONE_CASES),
    L(BOOL_CASES),
    L(INT_CASES),
    L(FLOAT_CASES),
    L(COMPLEX_CASES),
    L(BYTES_CASES),
    L(BYTEARRAY_CASES),
    L(STRING_CASES),
]


@pytest.mark.parametrize("value", FASTCORE_LIST_CASES)
def test_inspect_fastcore_list(value: L) -> None:
    length = len(value)
    verify_inspector(
        value=value,
        is_truncated=False,
        display_value=repr(value),
        kind=VariableKind.Collection,
        display_type=f"L [{length}]",
        type_info="fastcore.foundation.L",
        length=length,
        has_children=length > 0,
        supports_deepcopy=False,
    )


#
# Test Maps
#


MAP_WITH_CYCLE = {}
MAP_WITH_CYCLE["cycle"] = MAP_WITH_CYCLE
MAP_CASES = [
    {},  # empty dict
    {"": None},  # empty key
    {10: "Ten"},  # int key
    {"A": True},  # bool value
    {"B": 1},  # int value
    {"C": -1.01},  # float value
    {"D": complex(1, 2)},  # complex value
    {"E": "Echo"},  # str value
    {"F": b"Foxtrot"},  # bytes value
    {"G": bytearray(b"\x41\x42\x43")},  # byterray value
    {"H": (1, 2, 3)},  # tuple value
    {"I": [1, 2, 3]},  # list value
    {"J": {1, 2, 3}},  # set value
    {"K": range(3)},  # range value
    {"L": {"L1": 1, "L2": 2, "L3": 3}},  # nested dict value
]


@pytest.mark.parametrize("value", MAP_CASES)
def test_inspect_map(value: dict) -> None:
    length = len(value)
    verify_inspector(
        value=value,
        is_truncated=False,
        display_value=repr(value),
        kind=VariableKind.Map,
        display_type=f"dict [{length}]",
        type_info="dict",
        length=length,
        has_children=length > 0,
        has_viewer=length > 0,
        supports_deepcopy=False,
    )


#
# Test Functions
#
helper = HelperClass()


FUNCTION_CASES = [
    lambda: None,  # No argument lambda function
    lambda x: x,  # Single argument lambda function
    lambda x, y: x + y,  # Multiple argument lambda function
    helper.fn_no_args,  # No argument method
    helper.fn_one_arg,  # Single argument method with single return type
    helper.fn_two_args,  # Multiple argument method with tuple return type
]


@pytest.mark.parametrize("value", FUNCTION_CASES)
def test_inspect_function(value: Callable) -> None:
    expected_type = "method" if isinstance(value, types.MethodType) else "function"
    verify_inspector(
        value=value,
        length=0,
        is_truncated=False,
        display_value=f"{value.__qualname__}{inspect.signature(value)}",
        kind=VariableKind.Function,
        display_type=expected_type,
        type_info=expected_type,
    )


#
# Test objects
#

OBJECTS_CASES = [helper]


@pytest.mark.parametrize("value", OBJECTS_CASES)
def test_inspect_object(value: Any) -> None:
    verify_inspector(
        value=value,
        length=4,
        has_children=True,
        is_truncated=False,
        display_value=str(value),
        kind=VariableKind.Other,
        display_type="HelperClass",
        type_info="positron.tests.test_inspectors.HelperClass",
        supports_deepcopy=False,
    )


#
# Test property
#
PROPERTY_CASES = [HelperClass.prop]


@pytest.mark.parametrize("value", PROPERTY_CASES)
def test_inspect_property(value: property) -> None:
    verify_inspector(
        value=value,
        length=0,
        is_truncated=False,
        display_value=str(value),
        kind=VariableKind.Other,
        display_type="property",
        type_info="property",
    )


#
# Test arrays
#


@pytest.mark.parametrize(
    ("value", "display_value"),
    [
        (np.array([1, 2, 3], dtype=np.int64), "[1,2,3]"),  # 1D
        (np.array([[1, 2, 3], [4, 5, 6]], dtype=np.int64), "[[1,2,3],\n [4,5,6]]"),  # 2D
    ],
)
def test_inspect_numpy_array(value: np.ndarray, display_value: str) -> None:
    shape = value.shape
    display_shape = f"({shape[0]})" if len(shape) == 1 else str(tuple(shape))
    verify_inspector(
        value=value,
        display_value=display_value,
        kind=VariableKind.Collection,
        display_type=f"numpy.int64 {display_shape}",
        type_info="numpy.ndarray",
        has_children=True,
        is_truncated=True,
        length=shape[0],
        mutable=True,
        mutate=lambda x: x.fill(0),
    )


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (np.array([3, 10]), "[3,10]"),
        (np.array([-1, 10]), "[-1,10]"),
        (np.array([[1, 2], [10, 20]]), "[[1,2],\n [10,20]]"),
        (np.array([1.5, 10.25]), "[1.5,10.25]"),
        (np.array([1 / 3, 10.0]), "[0.33333333,10.]"),
        (np.array([True, False]), "[True,False]"),
        (np.array([1 + 2j, 10 + 20j]), "[1.+2.j,10.+20.j]"),
        (np.array([1, 100], dtype="m8[s]"), "[1,100]"),
        (np.array(["2020-01-01", "NaT"], dtype="M8[D]"), "['2020-01-01','NaT']"),
        (np.array(["a b", "c"]), "['a b','c']"),
        (np.arange(100), "[0,1,2,3,4,5,6,7,8,...,91,92,93,94,95,96,97,98,99]"),
    ],
)
def test_numpy_array_display_value_has_no_padding(value: np.ndarray, expected: str) -> None:
    display_value, _ = get_inspector(value).get_display_value()
    assert display_value == expected


def test_numpy_array_display_value_keeps_row_indentation_when_summarized() -> None:
    display_value, _ = get_inspector(np.arange(60).reshape(20, 3)).get_display_value()
    lines = display_value.split("\n")
    assert lines[0] == "[[0,1,2],"
    assert lines[9] == " ...,"
    assert lines[-1] == " [57,58,59]]"


def test_numpy_array_display_value_keeps_custom_formatter_spaces() -> None:
    with np.printoptions(formatter={"float": lambda x: f"{x} kg"}):
        display_value, _ = get_inspector(np.array([1.5, 2.0])).get_display_value()
    assert display_value == "[1.5 kg,2.0 kg]"


@pytest.mark.parametrize(
    "value",
    [
        np.array(1, dtype=np.int64),
    ],
)
def test_inspect_numpy_array_0d(value: np.ndarray) -> None:
    verify_inspector(
        value=value,
        display_value="1",
        kind=VariableKind.Number,
        display_type="numpy.int64",
        type_info="numpy.ndarray",
        is_truncated=True,
        length=0,
        mutable=True,
        mutate=lambda x: x.fill(0),
    )


#
# Test tables
#


def test_inspect_pandas_dataframe() -> None:
    value = pd.DataFrame({"a": [1, 2, 3], "b": ["3", "4", "5"]})
    rows, cols = value.shape

    def mutate(x):
        x["c"] = [5, 6, 7]

    verify_inspector(
        value=value,
        display_value=f"[{rows} rows x {cols} columns] pandas.DataFrame",
        kind=VariableKind.Table,
        display_type=f"DataFrame [{rows}x{cols}]",
        type_info=get_type_as_str(value),
        has_children=True,
        has_viewer=True,
        is_truncated=True,
        length=cols,
        comparison_cost=rows * cols,
        mutable=True,
        mutate=mutate,
    )


@pytest.mark.skipif(geopandas is None, reason="geopandas is not available")
def test_inspect_geopandas_dataframe() -> None:
    assert Polygon
    assert geopandas
    p1 = Polygon([(0, 0), (1, 0), (1, 1)])
    p2 = Polygon([(0, 0), (1, 0), (1, 1), (0, 1)])
    p3 = Polygon([(2, 0), (3, 0), (3, 1), (2, 1)])

    value = geopandas.GeoDataFrame({"g": geopandas.GeoSeries([p1, p2, p3]), "data": [0, 1, 2]})

    rows, cols = value.shape
    # Comparison cost should exclude geometry column (1 non-geom column * 3 rows = 3)
    non_geom_cols = cols - 1

    def mutate(x):
        # Mutate non-geometry data (deepcopy only copies non-geometry columns)
        x["data"] = [9, 9, 9]

    verify_inspector(
        value=value,
        display_value=f"[{rows} rows x {cols} columns] geopandas.GeoDataFrame",
        kind=VariableKind.Table,
        display_type=f"GeoDataFrame [{rows}x{cols}]",
        type_info=get_type_as_str(value),
        has_children=True,
        has_viewer=True,
        is_truncated=True,
        length=cols,
        mutable=True,
        mutate=mutate,
        comparison_cost=rows * non_geom_cols,
    )


@pytest.mark.parametrize(
    "value",
    [
        pd.RangeIndex(0, 2),
        pd.Index([0, 1]),
        pd.date_range("2021-01-01 00:00:00", "2021-01-01 02:00:00", freq="h"),
        pd.MultiIndex.from_tuples([(0, "a"), (1, "b"), (2, "c")]),
    ],
)
def test_inspect_pandas_index(value: pd.Index) -> None:
    (rows,) = value.shape
    not_range_index = not isinstance(value, pd.RangeIndex)

    verify_inspector(
        value=value,
        display_value=f"{_get_simplified_qualname(value)} {value.to_list()}"
        if not_range_index
        else repr(value),
        kind=VariableKind.Map,
        display_type=f"{value.dtype} [{rows}]",
        type_info=get_qualname(value),
        has_children=not_range_index,
        is_truncated=False,
        length=rows,
    )


@pytest.mark.parametrize(
    "value",
    [
        pd.Series({"a": 0, "b": 1}),
    ],
)
def test_inspect_pandas_series(value: pd.Series) -> None:
    (rows,) = value.shape

    def mutate(x):
        x.iloc[0] = 1

    verify_inspector(
        value=value,
        display_value=f"pandas.Series {value.to_list()!r}",
        kind=VariableKind.Table,
        display_type=f"int64 [{rows}]",
        type_info=get_type_as_str(value),
        has_children=True,
        has_viewer=True,
        is_truncated=False,
        length=rows,
        mutable=True,
        mutate=mutate,
    )


@pytest.mark.skipif(geopandas is None, reason="geopandas is not available")
def test_inspect_geopandas_series() -> None:
    assert Polygon
    assert geopandas
    value = geopandas.GeoSeries(
        [
            Polygon([(0, 0), (1, 0), (1, 1)]),
            Polygon([(0, 0), (1, 0), (1, 1), (0, 1)]),
            Polygon([(2, 0), (3, 0), (3, 1), (2, 1)]),
        ]
    )
    (rows,) = value.shape

    verify_inspector(
        value=value,
        display_value=f"geopandas.GeoSeries {value.to_list()!r}",
        kind=VariableKind.Table,
        display_type=f"geometry [{rows}]",
        type_info=get_type_as_str(value),
        has_children=True,
        has_viewer=True,
        is_truncated=False,
        length=rows,
        mutable=True,
        # GeoSeries excludes itself from change detection (deepcopy raises copy.Error)
        supports_deepcopy=False,
    )


def test_inspect_pandas_series_duplicate_labels() -> None:
    # #3388
    value = pd.Series([0, 1, 2, 3], index=[0, 1, 0, 1])

    inspector = get_inspector(value)
    assert list(inspector.get_children()) == [0, 1, 2, 3]
    assert inspector.get_child(0) == 0
    assert inspector.get_display_name(0) == "0"

    assert inspector.get_child(1) == 1
    assert inspector.get_display_name(1) == "1"

    assert inspector.get_child(2) == 2
    assert inspector.get_display_name(2) == "0"

    assert inspector.get_display_name(3) == "1"


@pytest.mark.parametrize(
    "value",
    [
        pl.DataFrame({"a": [1, 2], "b": [3, 4]}),
    ],
)
def test_inspect_polars_dataframe(value: pl.DataFrame) -> None:
    rows, cols = value.shape
    verify_inspector(
        value=value,
        display_value=f"[{rows} rows x {cols} columns] polars.DataFrame",
        kind=VariableKind.Table,
        display_type=f"DataFrame [{rows}x{cols}]",
        type_info=get_type_as_str(value),
        has_children=True,
        has_viewer=True,
        is_truncated=True,
        length=rows,
        mutable=True,
        mutate=lambda x: x.drop_in_place(x.columns[0]),
    )


@pytest.mark.parametrize(
    "value",
    [
        pl.Series([0, 1]),
    ],
)
def test_inspect_polars_series(value: pl.Series) -> None:
    (rows,) = value.shape

    def mutate(x):
        x[0] = 1

    verify_inspector(
        value=value,
        display_value=f"polars.Series {value.to_list()!r}",
        kind=VariableKind.Map,
        display_type=f"Int64 [{rows}]",
        type_info=get_type_as_str(value),
        has_children=True,
        is_truncated=False,
        length=rows,
        mutable=True,
        mutate=mutate,
    )


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        (pd.Series({"a": 0, "b": 1}), range(2)),
        (pl.Series([0, 1]), range(2)),
        (pd.DataFrame({"a": [1, 2], "b": ["3", "4"]}), range(2)),
        (pl.DataFrame({"a": [1, 2], "b": ["3", "4"]}), ["a", "b"]),
        (pd.Index([0, 1]), range(2)),
        (
            pd.Index(
                [
                    datetime.datetime(2021, 1, 1, tzinfo=datetime.timezone.utc),
                    datetime.datetime(2021, 1, 2, tzinfo=datetime.timezone.utc),
                ]
            ),
            range(2),
        ),
        (np.array([0, 1]), range(2)),  # 1D
        (np.array([[0, 1], [2, 3]]), range(2)),  # 2D
    ],
)
def test_get_children(data: Any, expected: Iterable) -> None:
    children = get_inspector(data).get_children()

    if isinstance(children, pd.Index):
        children = children.to_list()

    assert children == expected


def test_inspect_sklearn_estimator_children(monkeypatch) -> None:
    ensemble = pytest.importorskip("sklearn.ensemble")
    svm = pytest.importorskip("sklearn.svm")
    x = np.random.default_rng(0).normal(size=(50, 2))
    y = (x[:, 0] > 0).astype(int)

    # Listing children must not evaluate properties, which can be slow on large models
    calls = []
    monkeypatch.setattr(
        ensemble.RandomForestClassifier,
        "estimators_samples_",
        property(lambda _self: calls.append(1)),
    )
    forest = ensemble.RandomForestClassifier(n_estimators=2).fit(x, y)
    inspector = get_inspector(forest)
    assert isinstance(inspector, inspectors.SklearnEstimatorInspector)
    assert "estimators_samples_" in inspector.get_children()
    assert inspector.get_length() == len(list(inspector.get_children()))
    assert calls == []

    # Methods hidden by sklearn's available_if stay hidden
    children = list(get_inspector(svm.SVC().fit(x, y)).get_children())
    assert "predict" in children
    assert "predict_proba" not in children

    # Fitted-attribute properties are hidden before fitting
    unfitted = list(get_inspector(ensemble.RandomForestClassifier()).get_children())
    assert "feature_importances_" not in unfitted
    assert "estimators_samples_" not in unfitted
    assert "n_estimators" in unfitted


def test_inspect_sklearn_estimator_subclass() -> None:
    ensemble = pytest.importorskip("sklearn.ensemble")

    class MyForest(ensemble.RandomForestClassifier):
        pass

    assert isinstance(get_inspector(MyForest()), inspectors.SklearnEstimatorInspector)


@pytest.mark.parametrize(
    ("value", "key", "expected"),
    [
        (helper, "fn_no_args", helper.fn_no_args),
        (pd.Series({"a": 0, "b": 1}), 0, 0),
        (pl.Series([0, 1]), 0, 0),
        (
            pd.DataFrame({"a": [1, 2], "b": ["3", "4"]}),
            0,
            pd.Series([1, 2], name="a"),
        ),
        (
            pl.DataFrame({"a": [1, 2], "b": ["3", "4"]}),
            "a",
            pl.Series(values=[1, 2], name="a"),
        ),
        (pd.Index([0, 1]), 0, 0),
        (
            pd.Index(
                [
                    datetime.datetime(2021, 1, 1, tzinfo=datetime.timezone.utc),
                    datetime.datetime(2021, 1, 2, tzinfo=datetime.timezone.utc),
                ]
            ),
            0,
            datetime.datetime(2021, 1, 1, tzinfo=datetime.timezone.utc),
        ),
        (np.array([0, 1]), 0, 0),  # 1D
        (np.array([[0, 1], [2, 3]]), 0, [0, 1]),  # 2D
    ],
)
def test_get_child(value: Any, key: Any, expected: Any) -> None:
    child = get_inspector(value).get_child(key)
    assert get_inspector(child).equals(expected)


@pytest.mark.skipif(ibis is None, reason="ibis not available")
def test_inspect_ibis_exprs() -> None:
    assert ibis
    # Make sure we don't return an executed repr
    ibis.options.interactive = True

    test_df = pd.DataFrame({"a": [1, 2, 1, 1, 2], "b": ["foo", "bar", "baz", "qux", None]})
    _, columns = test_df.shape
    t = ibis.memtable(test_df)
    table_type = "ibis.Table"

    verify_inspector(
        value=t,
        display_value=f"[{columns} columns] {table_type}",
        kind=VariableKind.Table,
        display_type=f"Table [{columns} columns]",
        type_info=get_type_as_str(t),
        has_children=True,
        is_truncated=True,
        length=2,
        mutable=False,
        has_viewer=True,
    )

    a_sum = t["a"].sum()  # type: ignore
    int_type = "ibis.expr.types.numeric.IntegerScalar"

    verify_inspector(
        value=a_sum,
        display_value=int_type,
        kind=VariableKind.Other,
        display_type="ibis.Expr",
        type_info=get_type_as_str(a_sum),
        has_children=False,
        is_truncated=True,
        length=0,
        mutable=False,
    )


@pytest.mark.skipif(ibis is None, reason="ibis not available")
def test_inspect_ibis_table_subclass() -> None:
    # Table subclasses like Join must use the table inspector (#11301)
    assert ibis
    ibis.options.interactive = True

    main = ibis.memtable({"a": [1, 2, 3]})
    other = ibis.memtable({"a": [1, 2, 3], "b": [4, 5, 6]})
    joined = main.left_join(other, "a")
    assert type(joined) is not ibis.Table
    columns = len(joined.columns)

    verify_inspector(
        value=joined,
        display_value=f"[{columns} columns] ibis.Table",
        kind=VariableKind.Table,
        display_type=f"{type(joined).__name__} [{columns} columns]",
        type_info=get_type_as_str(joined),
        has_children=True,
        is_truncated=True,
        length=columns,
        mutable=False,
        has_viewer=True,
    )


# TODO(wesm): these size values are only currently used for computing
# comparison costs. We should align on # of cells vs. # of bytes for
# these comparisons (possibly based on more experiments)
@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (np.array([[1, 2, 3], [4, 5, 6]], dtype="int64"), 48),
        (torch.Tensor([[1, 2, 3], [4, 5, 6]]) if torch else None, 24),
        (pd.Series([1, 2, 3, 4]), 32),
        (pl.Series([1, 2, 3, 4]), 32),
        (pd.DataFrame({"a": [1, 2], "b": ["3", "4"]}), 4),
        (pl.DataFrame({"a": [1, 2], "b": ["3", "4"]}), 4),
        (pd.Index([0, 1]), 16),
    ],
)
def test_arrays_maps_get_size(value: Any, expected: int) -> None:
    if value is None:
        return
    inspector = get_inspector(value)
    assert inspector.get_size() == expected


class VeryLongClassNameThatShouldDefinitelyBeTruncatedBecauseItIsWayTooLong:
    pass


@pytest.mark.parametrize(
    "value",
    [
        pytest.param("The quick brown fox jumps over the lazy dog", id="string"),
        pytest.param(sys.maxsize * 100, id="int"),
        pytest.param(sys.float_info.max, id="float"),
        pytest.param(complex(sys.float_info.min, sys.float_info.max), id="complex"),
        pytest.param(
            VeryLongClassNameThatShouldDefinitelyBeTruncatedBecauseItIsWayTooLong,
            id="class",
        ),
        pytest.param(b"The quick brown fox jumps over the lazy dog", id="bytes"),
        pytest.param(bytearray(b"The quick brown fox jumps over the lazy dog"), id="bytearray"),
        pytest.param(set(range(20)), id="set"),
        pytest.param(frozenset(range(20)), id="frozenset"),
        pytest.param(list(range(20)), id="list"),
        pytest.param(LIST_WITH_CYCLE, id="list_cycle"),
        pytest.param(range(12345678901), id="range"),
        pytest.param(L(range(20)), id="fastcore_list"),
        pytest.param(FASTCORE_LIST_WITH_CYCLE, id="fastcore_list_cycle"),
        pytest.param({str(i): i for i in range(20)}, id="map"),
        pytest.param(MAP_WITH_CYCLE, id="map_cycle"),
        pytest.param(
            datetime.datetime(2021, 1, 1, 1, 23, 45, tzinfo=datetime.timezone.utc),
            id="timestamp_datetime",
        ),
        pytest.param(pd.Timestamp("2021-01-01 01:23:45"), id="timestamp_pandas"),
        pytest.param(pd.Index(list(range(20))), id="pandas_index"),
        pytest.param(pd.Series(list(range(20))), id="pandas_series"),
        pytest.param(
            pd.DataFrame({"a": list(range(20)), "b": list(range(20))}),
            id="pandas_dataframe",
        ),
        pytest.param(pl.Series(list(range(20))), id="polars_series"),
        pytest.param(
            pl.DataFrame({"a": list(range(20)), "b": list(range(20))}),
            id="polars_dataframe",
        ),
        pytest.param(np.ones((20, 20)), id="numpy_array"),
        pytest.param(
            torch.ones((20, 20)) if torch else None,
            id="torch_tensor",
            marks=pytest.mark.skipif(torch is None, reason="torch not available"),
        ),
    ],
)
def test_truncated_display_value(value, snapshot, monkeypatch) -> None:
    if value is None:
        return
    # Patch the maximum string length for faster and more readable tests.
    monkeypatch.setattr(inspectors, "MAX_ITEMS_BY_LEVEL", (20, 10))
    monkeypatch.setattr(inspectors, "MAX_CHARACTERS", 20)
    monkeypatch.setattr(inspectors, "MAX_CHARACTERS_NESTED", 10)

    for _ in range(3):
        display_value, is_truncated = get_inspector(value).get_display_value()
        assert display_value == snapshot
        assert is_truncated, f"Expected value to be truncated: {value!r}, got {display_value!r}"

        value = [value]


@pytest.mark.parametrize(
    "iterator_factory",
    [
        pytest.param(lambda: map(int, ["1", "2", "3"]), id="map"),
        pytest.param(lambda: filter(None, [1, 2, 3]), id="filter"),
        pytest.param(lambda: zip([1, 2], [3, 4], strict=True), id="zip"),
        pytest.param(lambda: (x for x in [1, 2, 3]), id="generator"),
    ],
)
def test_iterators_not_consumed(iterator_factory: Callable) -> None:
    """
    Test that iterator objects are not consumed during inspection.

    This is a regression test for https://github.com/posit-dev/positron/issues/9230
    where Python's map() objects were incorrectly routed to MapInspector (designed
    for Mapping types like dict), causing the iterator to be consumed.
    """
    iterator = iterator_factory()

    # Get the inspector and call methods that are called during variable inspection
    inspector = get_inspector(iterator)

    # MapInspector should NOT be used for iterator types
    assert type(inspector).__name__ != "MapInspector", (
        f"Iterator {type(iterator).__name__} should not use MapInspector"
    )

    # Get display value - this should NOT consume the iterator
    _ = inspector.get_display_value()

    # The iterator should still yield its first element
    first_element = next(iterator)
    assert first_element is not None, (
        f"Iterator {type(iterator).__name__} was consumed during inspection. "
        f"Expected first element but got StopIteration."
    )
