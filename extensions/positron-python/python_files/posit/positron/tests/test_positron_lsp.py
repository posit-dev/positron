#
# Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#

"""Tests for the Positron Language Server (positron_lsp.py)."""

import ast
import asyncio
import contextlib
import gc
import logging
import os
import socket
import sys
import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any, cast
from unittest.mock import Mock, patch

import pandas as pd
import polars as pl
import pytest

from positron._vendor import cattrs
from positron._vendor.lsprotocol.types import (
    INITIALIZED,
    WORKSPACE_DID_CHANGE_CONFIGURATION,
    ClientCapabilities,
    ClientCompletionItemOptions,
    CompletionClientCapabilities,
    CompletionItem,
    CompletionParams,
    DidChangeConfigurationClientCapabilities,
    DidChangeConfigurationParams,
    DidOpenNotebookDocumentParams,
    HoverParams,
    InitializedParams,
    InitializeParams,
    InsertReplaceEdit,
    InsertTextFormat,
    MarkupContent,
    MarkupKind,
    NotebookCell,
    NotebookCellKind,
    NotebookDocument,
    Position,
    Range,
    SignatureHelp,
    TextDocumentClientCapabilities,
    TextDocumentIdentifier,
    TextDocumentItem,
    TextDocumentPositionParams,
    WorkspaceClientCapabilities,
)
from positron._vendor.pygls.workspace.position_codec import ServerTextPosition
from positron._vendor.pygls.workspace.text_document import TextDocument
from positron.help_comm import ShowHelpTopicParams
from positron.positron_lsp import (
    HelpTopicParams,
    PositronHover,
    PositronInitializationOptions,
    PositronLanguageServer,
    _get_document_line,
    _get_expression_at_position,
    _parse_os_imports,
    _parse_string_context,
    _refresh_configuration,
    _safe_resolve_expression,
    _set_completion_priority,
    create_server,
)

TEST_DOCUMENT_URI = "file:///test_document.py"
TEST_ENVIRONMENT_VARIABLE = "POSITRON_LSP_TEST_VAR"


def create_test_server(
    namespace: dict[str, Any] | None = None,
    root_path: Path | None = None,
    working_directory: str | None = None,
    *,
    snippet_support: bool | None = None,
) -> PositronLanguageServer:
    """Create a test server with optional namespace."""
    server = create_server()

    init_params = InitializeParams(
        capabilities=ClientCapabilities(
            text_document=TextDocumentClientCapabilities(
                completion=CompletionClientCapabilities(
                    completion_item=ClientCompletionItemOptions(
                        documentation_format=[MarkupKind.Markdown],
                        snippet_support=snippet_support,
                    ),
                )
            )
        ),
        # Optionally set the root path. This seems to only change file completions.
        root_path=str(root_path) if root_path else None,
        initialization_options={
            "positron": cattrs.unstructure(
                PositronInitializationOptions(working_directory=working_directory)
            ),
        },
    )

    # In vendored pygls, protocol is used and lsp_initialize is a generator
    gen = server.protocol.lsp_initialize(init_params)
    try:
        # Consume the generator to complete initialization
        while True:
            next(gen)  # type: ignore[arg-type]
    except StopIteration:
        pass

    # Mock the shell
    server.shell = Mock()
    server.shell.user_ns = {} if namespace is None else namespace
    server.shell.magics_manager.lsmagic.return_value = {
        "cell": {},
        "line": {},
    }

    return server


def create_text_document(server: PositronLanguageServer, uri: str, source: str) -> TextDocument:
    """Create a text document in the server's workspace."""
    server.workspace.put_text_document(TextDocumentItem(uri, "python", 0, source))
    return server.workspace.text_documents[uri]


def create_notebook_document(
    server: PositronLanguageServer, uri: str, cells: list[str]
) -> list[str]:
    """Create a notebook document in the server's workspace."""
    cell_uris = [f"uri-{i}" for i in range(len(cells))]
    server.workspace.put_notebook_document(
        DidOpenNotebookDocumentParams(
            cell_text_documents=[
                TextDocumentItem(
                    uri=cell_uri,
                    language_id="python",
                    text=cell,
                    version=0,
                )
                for cell_uri, cell in zip(cell_uris, cells, strict=True)
            ],
            notebook_document=NotebookDocument(
                uri=uri,
                version=0,
                cells=[
                    NotebookCell(
                        document=cell_uri,
                        kind=NotebookCellKind.Code,
                    )
                    for cell_uri in cell_uris
                ],
                notebook_type="jupyter-notebook",
            ),
        )
    )
    return cell_uris


class _ObjectWithProperty:
    @property
    def prop(self) -> str:
        return "prop"


object_with_property = _ObjectWithProperty()


class _ObjectWithMethod:
    def my_method(self) -> None:
        pass


class _CallableObject:
    def __call__(self) -> None:
        pass


def _my_function() -> None:
    pass


# Namespace for function call parens tests: one item of each kind that matters.
_parens_namespace = {
    "my_function": _my_function,
    "my_builtin": len,
    "my_class": _ObjectWithMethod,
    "my_callable": _CallableObject(),
    "my_variable": 1,
    "obj": _ObjectWithMethod(),
}


# Make a function with parameters to test signature help.
_func_name = "func"
_func_params = ["x=1", "y=1"]
_func_label = f"def {_func_name}({', '.join(_func_params)})"
_func_doc = "A function with parameters."
_func_str = f'''\
{_func_label}:
    """
    {_func_doc}
    """
    pass'''

# Create the actual function via exec() so we can reuse the strings in the test.
exec(_func_str)
func = locals()[_func_name]


class TestGetExpressionAtPosition:
    """Tests for _get_expression_at_position."""

    def test_simple_identifier(self):
        assert _get_expression_at_position("foo", 3) == "foo"

    def test_dotted_expression(self):
        assert _get_expression_at_position("df.columns", 10) == "df.columns"

    def test_middle_of_expression(self):
        assert _get_expression_at_position("os.environ", 5) == "os.environ"

    def test_bracket_expression(self):
        result = _get_expression_at_position("df['col']", 1)
        assert result == "df"
        result = _get_expression_at_position("df['col']", 3)
        assert result == ""
        result = _get_expression_at_position("df['col']", 5)
        assert result == "col"

    def test_empty_line(self):
        result = _get_expression_at_position("", 0)
        assert result == ""

    def test_whitespace_only(self):
        result = _get_expression_at_position("   ", 2)
        assert result == ""


class TestSafeResolveExpression:
    """Tests for _safe_resolve_expression."""

    def test_simple_name(self):
        namespace = {"x": 42}
        result = _safe_resolve_expression(namespace, "x")
        assert result == 42

    def test_attribute_access(self):
        namespace = {"os": os}
        result = _safe_resolve_expression(namespace, "os.path")
        assert result is os.path

    def test_chained_attributes(self):
        import sys

        namespace = {"sys": sys}
        result = _safe_resolve_expression(namespace, "sys.version_info.major")
        assert result == sys.version_info.major

    def test_subscript_with_string(self):
        namespace = {"d": {"key": "value"}}
        result = _safe_resolve_expression(namespace, "d['key']")
        assert result == "value"

    def test_subscript_with_int(self):
        namespace = {"lst": [10, 20, 30]}
        result = _safe_resolve_expression(namespace, "lst[1]")
        assert result == 20

    def test_dataframe_column(self):
        df = pd.DataFrame({"col1": [1, 2, 3]})
        namespace = {"df": df}
        result = _safe_resolve_expression(namespace, "df['col1']")
        assert pd.Series([1, 2, 3]).equals(result)

    def test_undefined_name(self):
        namespace = {}
        result = _safe_resolve_expression(namespace, "undefined")
        assert result is None

    def test_invalid_syntax(self):
        namespace = {"x": 42}
        result = _safe_resolve_expression(namespace, "x +")
        assert result is None

    def test_rejects_function_calls(self):
        namespace = {"len": len}
        result = _safe_resolve_expression(namespace, "len([1,2,3])")
        assert result is None

    def test_rejects_computed_subscript(self):
        namespace = {"d": {"key": "value"}, "k": "key"}
        result = _safe_resolve_expression(namespace, "d[k]")
        assert result is None

    def test_rejects_import(self):
        namespace = {}
        result = _safe_resolve_expression(namespace, "__import__('os')")
        assert result is None

    def test_empty_expression(self):
        namespace = {"x": 42}
        result = _safe_resolve_expression(namespace, "")
        assert result is None


class TestParseOsImports:
    """Tests for _parse_os_imports."""

    def test_simple_import(self):
        result = _parse_os_imports("import os")
        assert result == {"os": "os"}

    def test_aliased_import(self):
        result = _parse_os_imports("import os as system")
        assert result == {"system": "os"}

    def test_multiple_imports(self):
        result = _parse_os_imports("import sys, os, json")
        assert result == {"os": "os"}

    def test_multiple_imports_with_alias(self):
        result = _parse_os_imports("import sys, os as o, json")
        assert result == {"o": "os"}

    def test_multiline_imports(self):
        result = _parse_os_imports("import sys\nimport os\nimport json")
        assert result == {"os": "os"}

    def test_no_os_import(self):
        result = _parse_os_imports("import sys\nimport json")
        assert result == {}

    def test_invalid_syntax(self):
        # Incomplete syntax should still extract import (robust parsing)
        result = _parse_os_imports('import os; os.environ["')
        assert result == {"os": "os"}

    def test_from_import_not_supported(self):
        # from imports are explicitly not supported
        result = _parse_os_imports("from os import environ")
        assert result == {}

    def test_empty_source(self):
        result = _parse_os_imports("")
        assert result == {}

    def test_whitespace_only(self):
        result = _parse_os_imports("   \n  ")
        assert result == {}


class TestCompletions:
    """Tests for completion functionality."""

    def _completions(
        self,
        server: PositronLanguageServer,
        text_document: TextDocument,
        character: int | None = None,
    ) -> list[CompletionItem]:
        from positron.positron_lsp import _handle_completion

        line = len(text_document.lines) - 1
        if character is None:
            character = len(text_document.lines[line])
        elif character < 0:
            character = len(text_document.lines[line]) + character

        params = CompletionParams(
            TextDocumentIdentifier(text_document.uri),
            text_document.position_to_client_units(ServerTextPosition(line, character)),
        )
        completion_list = _handle_completion(server, params)
        return [] if completion_list is None else list(completion_list.items)

    @pytest.mark.parametrize(
        ("cell_index", "expected_label"),
        [(1, "a'"), (2, "b'")],
    )
    def test_notebook_completions(self, cell_index: int, expected_label: str) -> None:
        """Test that namespace completions work in notebooks."""
        # Create server with a namespace of a few things already ran
        server = create_test_server(namespace={"x": {"a": 0}, "y": {"b": 0}})

        # Create a notebook which overwrites one of the variables
        cell_uris = create_notebook_document(server, "uri", ["y = {'a': 0}", "x['", "y['"])

        # Completions should prefer what's in the namespace
        text_document = server.workspace.get_text_document(cell_uris[cell_index])
        completions = self._completions(server, text_document)
        labels = {c.label for c in completions}
        assert labels == {expected_label}

    @pytest.mark.parametrize(
        ("source", "namespace", "character", "expected_labels"),
        [
            ("x['']", {"x": {"a": 0, "b": 1}}, 3, {"a", "b"}),
            ('x[""]', {"x": {"a": 0, "b": 1}}, 3, {"a", "b"}),
            ("x['", {"x": {"a": 0, "b": 1}}, None, {"a'", "b'"}),
            ('x["', {"x": {"a": 0, "b": 1}}, None, {'a"', 'b"'}),
            ('x[[""]', {"x": pd.DataFrame({"a": [], "b": []})}, 4, {"a", "b"}),
            ("x[['']", {"x": pd.DataFrame({"a": [], "b": []})}, 4, {"a", "b"}),
            ('x[["', {"x": pd.DataFrame({"a": [], "b": []})}, None, {'a"', 'b"'}),
            ("x[['", {"x": pd.DataFrame({"a": [], "b": []})}, None, {"a'", "b'"}),
            ('x[[""]', {"x": {"a": 0, "b": 1}}, 4, set()),
            ("x[['']", {"x": {"a": 0, "b": 1}}, 4, set()),
        ],
    )
    def test_dict_key_completion_with_closing_quote(
        self,
        source: str,
        namespace: dict[str, Any],
        character: int | None,
        expected_labels: set[str],
    ) -> None:
        """Test that dict key completions don't duplicate closing quote when it already exists."""
        server = create_test_server(namespace=namespace)

        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        completions = self._completions(server, text_document, character=character)
        labels = {c.label for c in completions}
        assert labels == expected_labels

    @pytest.mark.parametrize(
        ("source", "expected_labels"),
        [
            ("f(", ["y=", "x=", "a", "f"]),
            ("f(x", ["x=", "a", "f"]),
            ("f(y", ["y=", "a", "f"]),
            ("f(x=", ["a", "f"]),
            ("f(y=", ["a", "f"]),
            ("f(x=1,", ["y=", "a", "f"]),
            ("f(y=1,", ["x=", "a", "f"]),
        ],
    )
    def test_parameter_completions_sorting(self, source: str, expected_labels: list[str]) -> None:
        """Test that parameter completions are sorted first when appropriate."""
        server = create_test_server(namespace={"f": lambda y, x: y + x, "a": 1})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)

        completions = self._completions(server, text_document)
        sorted_completions = sorted(completions, key=lambda c: c.sort_text or c.label)
        labels = [c.label for c in sorted_completions]

        assert labels == expected_labels

    @pytest.mark.parametrize(
        ("source", "namespace", "character", "expected_labels"),
        [
            pytest.param(
                'x["',
                {"x": {"a": object_with_property.prop}},
                None,
                ['a"'],
                id="dict_key_to_property",
            ),
            # When completions match a variable defined in the source _and_ a variable in the user's namespace,
            # prefer the namespace variable.
            pytest.param(
                'x = {"a": 0}\nx["',
                {"x": {"b": 0}},
                None,
                ['b"'],
                id="prefer_namespace_over_source",
            ),
            pytest.param(
                'x["',
                {"x": {"a": 0}},
                None,
                ['a"'],
                id="dict_key_to_int",
            ),
            pytest.param(
                'x["',
                {"x": pd.DataFrame({"a": []})},
                None,
                ['a"'],
                id="pandas_dataframe_string_dict_key",
            ),
            pytest.param(
                'x["',
                {"x": pd.Series({"a": 0})},
                None,
                ['a"'],
                id="pandas_series_string_dict_key",
            ),
            pytest.param(
                "x[",
                {"x": pd.DataFrame({0: []})},
                None,
                ["0"],
                id="pandas_dataframe_int_dict_key",
            ),
            pytest.param(
                'x["',
                {"x": pl.DataFrame({"a": []})},
                None,
                ['a"'],
                id="polars_dataframe_dict_key",
            ),
            pytest.param(
                "x[",
                {"x": pl.Series([0])},
                None,
                ["0"],
                id="polars_series_dict_key",
            ),
            pytest.param(
                "x[",
                {"x": {0: "zero", 1: "one", 2: "two"}},
                None,
                ["0", "1", "2"],
                id="dict_int_keys",
            ),
            pytest.param(
                "x[1",
                {"x": pd.DataFrame({0: [], 10: [], 11: [], 20: []})},
                None,
                ["10", "11"],
                id="pandas_dataframe_int_key_prefix_filter",
            ),
            pytest.param(
                "x[",
                {"x": pd.Series({"a": 0}, dtype="int64")},
                None,
                [],
                id="pandas_series_string_index_no_int_keys",
            ),
            # Double-bracket (multi-column) DataFrame access
            pytest.param(
                'x[["',
                {"x": pd.DataFrame({"a": [], "b": []})},
                None,
                ['a"', 'b"'],
                id="pandas_dataframe_double_bracket",
            ),
            pytest.param(
                "x[['",
                {"x": pd.DataFrame({"a": [], "b": []})},
                None,
                ["a'", "b'"],
                id="pandas_dataframe_double_bracket_single_quote",
            ),
            pytest.param(
                'x[["a", "',
                {"x": pd.DataFrame({"a": [], "b": []})},
                None,
                ['a"', 'b"'],
                id="pandas_dataframe_double_bracket_second_col",
            ),
            pytest.param(
                'x[["',
                {"x": pl.DataFrame({"a": []})},
                None,
                ['a"'],
                id="polars_dataframe_double_bracket",
            ),
            pytest.param(
                'x[[ "',
                {"x": pd.DataFrame({"a": [], "b": []})},
                None,
                ['a"', 'b"'],
                id="pandas_dataframe_double_bracket_whitespace",
            ),
            pytest.param(
                'x[["',
                {"x": {"a": 0, "b": 1}},
                None,
                [],
                id="dict_double_bracket_no_completions",
            ),
            pytest.param(
                'os.environ[["',
                {"os": os},
                None,
                [],
                id="os_environ_double_bracket_no_completions",
            ),
            pytest.param(
                'import os; os.environ[["',
                {},
                None,
                [],
                id="os_environ_double_bracket_from_source_no_completions",
            ),
            pytest.param(
                'x[["',
                {"x": pd.Series({"a": 1, "b": 2})},
                None,
                ['a"', 'b"'],
                id="pandas_series_double_bracket",
            ),
            pytest.param(
                'os.environ["',
                {"os": os},
                None,
                [f'{TEST_ENVIRONMENT_VARIABLE}"'],
                id="os_environ",
            ),
            pytest.param(
                'import os; os.environ[""]',
                {},
                -2,
                [TEST_ENVIRONMENT_VARIABLE],
                id="os_environ_from_source",
            ),
            pytest.param(
                'import os; os.environ["',
                {},
                None,
                [f'{TEST_ENVIRONMENT_VARIABLE}"'],
                id="os_environ_from_source_unclosed",
            ),
            pytest.param(
                'os.getenv("")',
                {"os": os},
                -2,
                [TEST_ENVIRONMENT_VARIABLE],
                id="os_getenv",
            ),
            pytest.param(
                'import os; os.getenv("")',
                {},
                -2,
                [TEST_ENVIRONMENT_VARIABLE],
                id="os_getenv_from_source",
            ),
            pytest.param(
                'os.getenv(key="")',
                {"os": os},
                -2,
                [TEST_ENVIRONMENT_VARIABLE],
                id="os_getenv_keyword",
            ),
            pytest.param(
                'os.getenv(default="")',
                {"os": os},
                -2,
                [],
                id="os_getenv_keyword_default",
            ),
            pytest.param(
                'os.getenv(key="',
                {"os": os},
                None,
                [f'{TEST_ENVIRONMENT_VARIABLE}"'],
                id="os_getenv_keyword_unclosed",
            ),
            pytest.param(
                'os.getenv(default="',
                {"os": os},
                None,
                [],
                id="os_getenv_keyword_default_unclosed",
            ),
            pytest.param(
                'os.getenv("", "")',
                {"os": os},
                len('os.getenv("'),
                [TEST_ENVIRONMENT_VARIABLE],
                id="os_getenv_with_default",
            ),
            pytest.param(
                'os.getenv("", default="")',
                {"os": os},
                len('os.getenv("'),
                [TEST_ENVIRONMENT_VARIABLE],
                id="os_getenv_with_keyword_default",
            ),
            pytest.param(
                'os.getenv("',
                {"os": os},
                None,
                [f'{TEST_ENVIRONMENT_VARIABLE}"'],
                id="os_getenv_unclosed",
            ),
            pytest.param(
                'os.getenv("", "")',
                {"os": os},
                -2,
                [],
                id="os_getenv_wrong_arg",
            ),
            pytest.param(
                'os.getenv("", "',
                {"os": os},
                None,
                [],
                id="os_getenv_wrong_arg_unclosed",
            ),
            # Static analysis tests with aliases
            pytest.param(
                'import os as system; system.environ[""]',
                {},
                -2,
                [TEST_ENVIRONMENT_VARIABLE],
                id="os_environ_from_source_with_alias",
            ),
            pytest.param(
                'import os as system; system.environ["',
                {},
                None,
                [f'{TEST_ENVIRONMENT_VARIABLE}"'],
                id="os_environ_from_source_with_alias_unclosed",
            ),
            pytest.param(
                'import os as o; o.getenv("")',
                {},
                -2,
                [TEST_ENVIRONMENT_VARIABLE],
                id="os_getenv_from_source_with_alias",
            ),
            pytest.param(
                'import os as o; o.getenv("',
                {},
                None,
                [f'{TEST_ENVIRONMENT_VARIABLE}"'],
                id="os_getenv_from_source_with_alias_unclosed",
            ),
            # Multiline import tests
            pytest.param(
                'import sys, os\nos.environ[""]',
                {},
                -2,
                [TEST_ENVIRONMENT_VARIABLE],
                id="os_environ_multiline_import",
            ),
            pytest.param(
                'import os\n\n\nos.getenv("")',
                {},
                -2,
                [TEST_ENVIRONMENT_VARIABLE],
                id="os_getenv_multiline_import",
            ),
            # Tests with os already in namespace (namespace should take priority)
            pytest.param(
                'import os as alias; os.environ[""]',
                {"os": os},
                -2,
                [TEST_ENVIRONMENT_VARIABLE],
                id="os_environ_namespace_priority_over_alias",
            ),
            pytest.param(
                'import os as alias; os.getenv("")',
                {"os": os},
                -2,
                [TEST_ENVIRONMENT_VARIABLE],
                id="os_getenv_namespace_priority_over_alias",
            ),
            pytest.param(
                'import os as alias; alias.environ[""]',
                {"os": os},
                -2,
                [TEST_ENVIRONMENT_VARIABLE],
                id="os_environ_alias_with_os_in_namespace",
            ),
            pytest.param(
                'import os as alias; alias.getenv("")',
                {"os": os},
                -2,
                [TEST_ENVIRONMENT_VARIABLE],
                id="os_getenv_alias_with_os_in_namespace",
            ),
            # --- DataFrame column name completions in method calls ---
            # Pandas positional
            pytest.param(
                'x.drop("")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="pandas_drop_positional",
            ),
            pytest.param(
                'x.groupby("")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="pandas_groupby_positional",
            ),
            pytest.param(
                'x.sort_values("")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="pandas_sort_values_positional",
            ),
            pytest.param(
                'x.set_index("")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="pandas_set_index_positional",
            ),
            pytest.param(
                'x.nlargest(5, "")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="pandas_nlargest_positional",
            ),
            # Pandas keyword
            pytest.param(
                'x.filter(items="")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="pandas_filter_keyword",
            ),
            pytest.param(
                'x.drop(columns="")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="pandas_drop_keyword",
            ),
            pytest.param(
                'x.groupby(by="")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="pandas_groupby_keyword",
            ),
            pytest.param(
                'x.sort_values(by="")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="pandas_sort_values_keyword",
            ),
            pytest.param(
                'x.set_index(keys="")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="pandas_set_index_keyword",
            ),
            pytest.param(
                'x.merge(other, on="")',
                {"x": pd.DataFrame({"col1": [], "col2": []}), "other": pd.DataFrame()},
                -2,
                ["col1", "col2"],
                id="pandas_merge_on_keyword",
            ),
            pytest.param(
                'x.merge(other, left_on="")',
                {"x": pd.DataFrame({"col1": [], "col2": []}), "other": pd.DataFrame()},
                -2,
                ["col1", "col2"],
                id="pandas_merge_left_on_keyword",
            ),
            # Pandas out-of-order keywords
            pytest.param(
                'x.groupby(axis="columns", by="")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="pandas_groupby_out_of_order_keyword",
            ),
            pytest.param(
                'x.sort_values(axis="columns", by="")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="pandas_sort_values_out_of_order_keyword",
            ),
            # Pandas prefix and quote variants
            pytest.param(
                'x.groupby("col")',
                {"x": pd.DataFrame({"col1": [], "col2": [], "other": []})},
                -2,
                ["col1", "col2"],
                id="pandas_groupby_prefix_filter",
            ),
            pytest.param(
                "x.groupby('')",
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="pandas_groupby_single_quote",
            ),
            # Polars positional
            pytest.param(
                'x.sort("")',
                {"x": pl.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="polars_sort_positional",
            ),
            pytest.param(
                'x.select("")',
                {"x": pl.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="polars_select_positional",
            ),
            pytest.param(
                'x.select("x", "")',
                {"x": pl.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="polars_select_variadic_second",
            ),
            pytest.param(
                'x.group_by("")',
                {"x": pl.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="polars_group_by_positional",
            ),
            pytest.param(
                'x.drop("")',
                {"x": pl.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="polars_drop_positional",
            ),
            pytest.param(
                'x.explode("")',
                {"x": pl.DataFrame({"col1": [], "col2": []})},
                -2,
                ["col1", "col2"],
                id="polars_explode_positional",
            ),
            # Polars keyword
            pytest.param(
                'x.join(other, on="")',
                {"x": pl.DataFrame({"col1": [], "col2": []}), "other": pl.DataFrame()},
                -2,
                ["col1", "col2"],
                id="polars_join_on_keyword",
            ),
            # Polars LazyFrame
            pytest.param(
                'lf.sort("")',
                {"lf": pl.DataFrame({"col1": [], "col2": []}).lazy()},
                -2,
                ["col1", "col2"],
                id="polars_lazyframe_sort",
            ),
        ],
    )
    def test_completions(
        self,
        source: str,
        namespace: dict[str, Any],
        character: int | None,
        expected_labels: list[str],
        monkeypatch,
        tmp_path,
    ) -> None:
        # Set the root path to an empty temporary directory so there are no file completions.
        server = create_test_server(namespace, root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)

        # Patch os.environ so that only the test environment variable's completion is ever present.
        with patch.dict(os.environ, clear=True):
            monkeypatch.setenv(TEST_ENVIRONMENT_VARIABLE, "")
            completions = self._completions(server, text_document, character)

        labels = [c.label for c in completions]

        for expected in expected_labels:
            assert expected in labels, f"Expected '{expected}' in {labels}"

    @pytest.mark.parametrize(
        ("source", "namespace", "expected_label"),
        [
            # Pandas dataframe - attribute access
            pytest.param(
                "x.a",
                {"x": pd.DataFrame({"a": []})},
                "a",
                id="pandas_dataframe_attribute",
            ),
            # Polars does not support this
        ],
    )
    def test_completion_contains(
        self,
        source: str,
        namespace: dict[str, Any],
        expected_label: str,
    ) -> None:
        """Test that specific completions are present in the results."""
        server = create_test_server(namespace)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)

        completions = self._completions(server, text_document)
        labels = [c.label for c in completions]

        assert expected_label in labels

    def _assert_has_path_completion(
        self,
        source: str,
        expected_completion: str,
        chars_from_end: int = 1,
        root_path: Path | None = None,
        working_directory: str | None = None,
    ):
        server = create_test_server(root_path=root_path, working_directory=working_directory)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        character = len(source) - chars_from_end
        completions = self._completions(server, text_document, character)

        assert len(completions) == 1

        expected_position = Position(0, character)
        expected_range = Range(expected_position, expected_position)
        assert completions[0].text_edit == InsertReplaceEdit(
            new_text=expected_completion,
            insert=expected_range,
            replace=expected_range,
        )

    @pytest.mark.parametrize(
        ("source", "expected_completion", "chars_from_end"),
        [
            ('""', "my-notebooks.new/", 1),
            # Quotes aren't automatically closed for directories, since the user may want a file.
            ('"', "my-notebooks.new/", 0),
            ('"my"', "-notebooks.new/", 1),
            ('"my-notebooks"', ".new/", 1),
            ('"my-notebooks."', "new/", 1),
            ('"my-notebooks.new"', "/", 1),
            # Check file completions at various points around symbols.
            ('"my-notebooks.new/"', "weather-report.ipynb", 1),
            # Quotes are automatically closed for files, since they end the completion.
            ('"my-notebooks.new/', 'weather-report.ipynb"', 0),
            ('"my-notebooks.new/weather"', "-report.ipynb", 1),
            ('"my-notebooks.new/weather-report"', ".ipynb", 1),
            ('"my-notebooks.new/weather-report."', "ipynb", 1),
            ('"my-notebooks.new/weather-report.ipynb"', "", 1),
        ],
    )
    def test_path_completion(
        self, tmp_path: Path, source: str, expected_completion: str, chars_from_end: int
    ) -> None:
        """Test path completions for files and directories."""
        # See https://github.com/posit-dev/positron/issues/5193.

        dir_ = tmp_path / "my-notebooks.new"
        dir_.mkdir()

        file = dir_ / "weather-report.ipynb"
        file.write_text("")

        self._assert_has_path_completion(
            source,
            expected_completion,
            chars_from_end,
            root_path=tmp_path,
        )

    def test_notebook_path_completions(self, tmp_path: Path) -> None:
        """Test that notebook path completions use the notebook's parent directory."""
        # Notebook path completions should be in the notebook's parent, not root path.
        # See: https://github.com/posit-dev/positron/issues/5948
        notebook_parent = tmp_path / "notebooks"
        notebook_parent.mkdir()

        # Create a file in the notebook's parent.
        file_to_complete = notebook_parent / "data.csv"
        file_to_complete.write_text("")

        self._assert_has_path_completion(
            source='""',
            expected_completion=file_to_complete.name,
            root_path=tmp_path,
            working_directory=str(notebook_parent),
        )

    def test_notebook_path_completions_different_wd(self, tmp_path: Path) -> None:
        """Test that notebook path completions respect custom working directory."""
        notebook_parent = tmp_path / "notebooks"
        notebook_parent.mkdir()

        # Make a different working directory.
        working_directory = tmp_path / "different-working-directory"
        working_directory.mkdir()

        # Create files in the notebook's parent and the working directory.
        bad_file = notebook_parent / "bad-data.csv"
        bad_file.write_text("")
        good_file = working_directory / "good-data.csv"
        good_file.write_text("")

        self._assert_has_path_completion(
            source='""',
            expected_completion=good_file.name,
            root_path=tmp_path,
            working_directory=str(working_directory),
        )

    def test_path_completion_single_quotes(self, tmp_path: Path) -> None:
        """Test path completions with single quotes."""
        file = tmp_path / "data.csv"
        file.write_text("")

        self._assert_has_path_completion(
            source="''",
            expected_completion="data.csv",
            root_path=tmp_path,
        )

    def test_path_completion_hidden_files(self, tmp_path: Path) -> None:
        """Test that hidden files are only shown when prefix starts with '.'."""
        # Create both hidden and visible files
        hidden_file = tmp_path / ".gitignore"
        hidden_file.write_text("")
        visible_file = tmp_path / "readme.md"
        visible_file.write_text("")

        # Without dot prefix, should complete to visible file
        self._assert_has_path_completion(
            source='"r"',
            expected_completion="eadme.md",
            root_path=tmp_path,
        )

    def test_path_completion_hidden_files_with_dot(self, tmp_path: Path) -> None:
        """Test that hidden files are shown when prefix starts with '.'."""
        hidden_file = tmp_path / ".gitignore"
        hidden_file.write_text("")

        self._assert_has_path_completion(
            source='"."',
            expected_completion="gitignore",
            root_path=tmp_path,
        )

    def test_path_completion_empty_directory(self, tmp_path: Path) -> None:
        """Test path completion in empty directory returns no completions."""
        server = create_test_server(root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, '""')
        completions = self._completions(server, text_document, character=1)

        assert len(completions) == 0

    def test_path_completion_nonexistent_path(self, tmp_path: Path) -> None:
        """Test path completion with non-existent directory returns no completions."""
        server = create_test_server(root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, '"nonexistent/"')
        completions = self._completions(server, text_document, character=13)

        assert len(completions) == 0

    def test_path_completion_multiple_files(self, tmp_path: Path) -> None:
        """Test path completion returns multiple matching files."""
        # Create multiple files
        (tmp_path / "data1.csv").write_text("")
        (tmp_path / "data2.csv").write_text("")
        (tmp_path / "other.txt").write_text("")

        server = create_test_server(root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, '"data"')
        completions = self._completions(server, text_document, character=5)

        # Should return 2 completions for files starting with "data"
        assert len(completions) == 2
        labels = {c.label for c in completions}
        assert labels == {"data1.csv", "data2.csv"}

    def test_path_completion_directories_first(self, tmp_path: Path) -> None:
        """Test that directories are listed before files."""
        # Create a directory and a file with same prefix
        (tmp_path / "assets").mkdir()
        (tmp_path / "assets.txt").write_text("")

        server = create_test_server(root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, '"a"')
        completions = self._completions(server, text_document, character=2)

        # Should have 2 completions, with directory first
        assert len(completions) == 2
        assert completions[0].label == "assets"  # Directory first
        assert completions[1].label == "assets.txt"  # File second

    def test_path_completion_falls_back_to_home(self, tmp_path: Path, monkeypatch) -> None:
        """Test that path completions fall back to home directory when no root_path or working_directory."""
        # Create a file in the "fake" home directory
        home_file = tmp_path / "home-file.txt"
        home_file.write_text("")

        # Mock Path.home() to return our temp directory
        monkeypatch.setattr(Path, "home", lambda: tmp_path)

        # Create server with NO root_path and NO working_directory
        server = create_test_server(root_path=None, working_directory=None)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, '"home"')
        completions = self._completions(server, text_document, character=5)

        # Should find the file in the mocked home directory
        assert len(completions) == 1
        assert completions[0].label == "home-file.txt"

    def test_line_magic_completions(self) -> None:
        """Test completions for line magics."""
        server = create_test_server()
        assert server.shell is not None
        cast("Mock", server.shell.magics_manager.lsmagic).return_value = {
            "line": {"timeit": None, "time": None},
            "cell": {},
        }
        text_document = create_text_document(server, TEST_DOCUMENT_URI, "%ti")

        completions = self._completions(server, text_document)
        labels = [c.label for c in completions]

        assert set(labels) == {"%timeit", "%time"}

    def test_cell_magic_completions(self) -> None:
        """Test completions for cell magics."""
        server = create_test_server()
        assert server.shell is not None
        cast("Mock", server.shell.magics_manager.lsmagic).return_value = {
            "line": {},
            "cell": {"timeit": None, "time": None},
        }
        text_document = create_text_document(server, TEST_DOCUMENT_URI, "%%ti")

        completions = self._completions(server, text_document)
        labels = [c.label for c in completions]

        assert set(labels) == {"%%timeit", "%%time"}

    def test_completion_priority_namespace_variable(self) -> None:
        """Namespace variable completions get high priority."""
        server = create_test_server(namespace={"x": 42})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, "x")
        completions = self._completions(server, text_document)

        item = next(c for c in completions if c.label == "x")
        assert isinstance(item.data, dict)
        assert item.data["priority"] == 1

    def test_completion_priority_magic_commands(self) -> None:
        """Magic command completions get low priority."""
        server = create_test_server()
        assert server.shell is not None
        cast("Mock", server.shell.magics_manager.lsmagic).return_value = {
            "line": {"timeit": None},
            "cell": {},
        }
        text_document = create_text_document(server, TEST_DOCUMENT_URI, "%ti")
        completions = self._completions(server, text_document)

        item = next(c for c in completions if c.label == "%timeit")
        assert isinstance(item.data, dict)
        assert item.data["priority"] == -1

    def test_completion_priority_path(self, tmp_path: Path) -> None:
        """Path completions get high priority."""
        (tmp_path / "data.csv").write_text("")
        server = create_test_server(root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, '""')
        completions = self._completions(server, text_document, character=1)

        assert len(completions) == 1
        assert isinstance(completions[0].data, dict)
        assert completions[0].data["priority"] == 1

    def test_completion_priority_dict_key(self) -> None:
        """Dict key completions get high priority."""
        server = create_test_server(namespace={"x": {"a": 0}})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, 'x["')
        completions = self._completions(server, text_document)

        item = next(c for c in completions if "a" in c.label)
        assert isinstance(item.data, dict)
        assert item.data["priority"] == 1

    @pytest.mark.parametrize(
        ("source", "namespace", "character"),
        [
            pytest.param(
                'x.nlargest(5, 3, "")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                id="pandas_nlargest_wrong_positional",
            ),
            pytest.param(
                'x.unknown_method("")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                id="unknown_method",
            ),
            pytest.param(
                'mydict.groupby("")',
                {"mydict": {"col1": 0}},
                -2,
                id="not_a_dataframe",
            ),
            pytest.param(
                'x.merge("")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                id="pandas_merge_positional_not_column",
            ),
            pytest.param(
                'x.filter("")',
                {"x": pd.DataFrame({"col1": [], "col2": []})},
                -2,
                id="pandas_filter_positional_keyword_only",
            ),
        ],
    )
    def test_no_column_completions(
        self,
        source: str,
        namespace: dict[str, Any],
        character: int,
        tmp_path: Path,
    ) -> None:
        """Test that column completions are NOT returned for invalid contexts."""
        server = create_test_server(namespace, root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        completions = self._completions(server, text_document, character)
        column_completions = [c for c in completions if c.detail == "column"]
        assert column_completions == [], (
            f"Expected no column completions, got {[c.label for c in column_completions]}"
        )

    @pytest.mark.parametrize(
        ("source", "character", "expected_labels"),
        [
            pytest.param('df.groupby("")', -2, {"alpha", "beta"}, id="column_argument"),
            pytest.param('print("")', -2, set(), id="function_argument"),
            pytest.param("print('d", None, set(), id="single_quotes"),
            pytest.param('x = "d', None, set(), id="assignment"),
            pytest.param('x = "df.al', None, set(), id="attribute_text"),
            pytest.param(r'x = "\"d', None, set(), id="escaped_quote"),
            pytest.param('x = """\nd', None, set(), id="triple_quoted"),
            pytest.param('f"d', None, set(), id="fstring_text"),
            pytest.param('f"{{d', None, set(), id="fstring_escaped_brace"),
            pytest.param('f"{df} d', None, set(), id="fstring_after_field"),
            pytest.param(
                'print("\U0001f680"); df.groupby("")', -2, {"alpha", "beta"}, id="after_emoji"
            ),
            pytest.param('x = "df.groupby(', None, set(), id="call_text"),
            pytest.param('x = """\ndf.groupby(', None, set(), id="triple_quoted_call_text"),
            pytest.param('x = "a\\\r\nd', None, set(), id="crlf_continuation"),
            pytest.param(
                'x = f"""\n{1\n"""\n"""\nd', None, set(), id="docstring_after_unclosed_field"
            ),
            pytest.param('f"{1:d', None, set(), id="format_spec"),
            pytest.param('f"{1:{2}d', None, set(), id="format_spec_after_nested_field"),
            pytest.param('f"{1:{2:03}d', None, set(), id="format_spec_after_nested_format_spec"),
        ],
    )
    def test_no_names_in_string(
        self, source: str, character: int | None, expected_labels: set[str], tmp_path: Path
    ) -> None:
        """Test that names, parameters, and magics aren't offered inside string literals."""
        namespace = {"df": pd.DataFrame({"alpha": [], "beta": []})}
        server = create_test_server(namespace, root_path=tmp_path)
        assert server.shell is not None
        cast("Mock", server.shell.magics_manager.lsmagic).return_value = {
            "line": {"debug": None},
            "cell": {"debug": None},
        }
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        completions = self._completions(server, text_document, character)
        assert {c.label for c in completions} == expected_labels

    @pytest.mark.parametrize(
        "source",
        [
            pytest.param('print("a", d', id="after_string"),
            pytest.param('f"{d', id="fstring_field"),
            pytest.param('f"{{{d', id="fstring_field_after_escaped_brace"),
            pytest.param('rf"{d', id="raw_fstring_field"),
            pytest.param(r'rf"\{d', id="fstring_field_after_backslash"),
            pytest.param(r'rf"\{{{d', id="fstring_field_after_backslash_and_escaped_brace"),
            pytest.param('x = rf"""\\{{"""\nd', id="after_backslash_and_escaped_brace"),
            pytest.param('f"""\n{d', id="triple_quoted_fstring_field"),
            pytest.param('x = """\n""" + d', id="after_triple_quoted"),
            pytest.param('x = f"""{1:#x}"""\nd', id="after_format_spec_hash"),
            pytest.param('x = "oops\nd', id="after_unterminated_line"),
            pytest.param("# don't\nd", id="after_comment_apostrophe"),
            pytest.param('x = "a\\\r\nb" + d', id="after_crlf_continuation"),
            pytest.param('x = f"""\n{1:%b \'%y}\n"""\nd', id="after_format_spec_quote"),
            pytest.param('print(f"{1:\'>10}", d', id="after_format_spec_quote_same_line"),
            pytest.param('f"{1:{d', id="format_spec_nested_field"),
            pytest.param('f"{1:{2:03}}" + d', id="after_nested_format_spec"),
            pytest.param('f"{1:{2:03" + d', id="after_unclosed_nested_format_spec"),
            pytest.param('x = f"""\n{1\n"""\nd', id="after_unclosed_triple_quoted_field"),
            pytest.param("x = f'''\n{[1\n'''\nd", id="after_unclosed_triple_quoted_bracket"),
            pytest.param('f"{[1][0:d', id="fstring_slice"),
            pytest.param('f"{(lambda: d', id="fstring_lambda"),
            pytest.param('f"{ {1: d', id="fstring_dict"),
            pytest.param('print("d[", d', id="after_subscript_text"),
            pytest.param("f\"config['{d", id="fstring_field_after_subscript_text"),
            pytest.param('f"plot({d', id="fstring_field_after_call_text"),
            pytest.param("print(\n    d", id="multiline_call"),
            pytest.param('f"{x.shape[0]} rows of {d', id="fstring_field_after_period"),
            pytest.param('print("Done.", d', id="after_period_in_string"),
            pytest.param("x = 1.5 * d", id="after_float"),
            pytest.param('f"""\n# {d', id="fstring_field_after_hash"),
            pytest.param('f"""\n!{d', id="fstring_field_after_exclamation"),
            pytest.param('f"""\n%{d', id="fstring_field_after_percent"),
            pytest.param('f"""\nfrom {d', id="fstring_field_after_from"),
            pytest.param("import os; d", id="after_import_statement"),
            pytest.param("from os import (\n    path,\n)\nd", id="after_parenthesized_import"),
        ],
    )
    def test_names_outside_string_content(self, source: str, tmp_path: Path) -> None:
        """Test that names are still offered in code near strings and in f-string fields."""
        server = create_test_server({"df": 1}, root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        completions = self._completions(server, text_document)
        assert "df" in {c.label for c in completions}

    @pytest.mark.parametrize(
        "source",
        [
            pytest.param('x = "abc"', id="assignment"),
            pytest.param('open("")', id="empty_string"),
            pytest.param('df.groupby("alpha"', id="column_argument"),
            pytest.param('os.getenv("HOME"', id="environment_variable"),
            pytest.param('f"{df}"', id="fstring"),
        ],
    )
    def test_no_completions_after_closing_quote(self, source: str, tmp_path: Path) -> None:
        """Test that typing a closing quote, which is a trigger character, offers nothing."""
        (tmp_path / "data.csv").touch()
        namespace = {"df": pd.DataFrame({"alpha": []}), "os": os}
        server = create_test_server(namespace, root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        character = source.rindex('"') + 1
        assert self._completions(server, text_document, character) == []

    @pytest.mark.parametrize(
        "source",
        [
            pytest.param('"""', id="opening_triple_quote"),
            pytest.param("'''", id="opening_triple_single_quote"),
            pytest.param('"""Doc."', id="first_closing_quote"),
            pytest.param('"""Doc.""', id="second_closing_quote"),
            pytest.param('"""\ndon\'', id="apostrophe_in_docstring"),
            pytest.param("x = \"don'", id="apostrophe_in_string"),
            pytest.param(r'x = "She said \"', id="escaped_quote_in_string"),
        ],
    )
    def test_no_paths_after_quote_in_string(self, source: str, tmp_path: Path) -> None:
        """Test that typing a quote that doesn't open a single-line string doesn't offer paths."""
        (tmp_path / "data.csv").touch()
        server = create_test_server(root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        assert self._completions(server, text_document) == []

    @pytest.mark.parametrize(
        "source",
        [
            pytest.param("x = \"d['", id="dict_key"),
            pytest.param("x = \"df['al", id="column"),
            pytest.param("x = \"df[['", id="double_bracket_column"),
            pytest.param("x = \"df.groupby('", id="column_argument"),
            pytest.param("x = \"os.getenv('", id="environment_variable"),
            pytest.param('"""\ndf["', id="column_in_docstring"),
            pytest.param('"""\ndf.groupby("', id="column_argument_in_docstring"),
            pytest.param("f\"{1} df['", id="column_in_fstring_text"),
        ],
    )
    def test_no_keys_or_columns_in_string_text(self, source: str, tmp_path: Path) -> None:
        """Test that a string's text isn't completed like code, even if it looks like code."""
        namespace = {"d": {"key": 1}, "df": pd.DataFrame({"alpha": []}), "os": os}
        server = create_test_server(namespace, root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        assert self._completions(server, text_document) == []

    @pytest.mark.parametrize(
        ("source", "expected_label"),
        [
            pytest.param("f\"{d['", "key'", id="dict_key"),
            pytest.param("f\"{df['", "alpha'", id="column"),
            pytest.param("f\"{df.groupby('", "alpha", id="column_argument"),
            pytest.param('f"""\n# {df[\'', "alpha'", id="column_after_hash"),
        ],
    )
    def test_keys_and_columns_in_fstring_field(self, source: str, expected_label: str) -> None:
        """Test that a string in an f-string field is still completed as part of the code there."""
        namespace = {"d": {"key": 1}, "df": pd.DataFrame({"alpha": []})}
        server = create_test_server(namespace)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        assert [c.label for c in self._completions(server, text_document)] == [expected_label]

    @pytest.mark.parametrize(
        "source",
        [
            # Lists and tuples
            pytest.param('df.groupby(["', id="list"),
            pytest.param('df.groupby(["alpha", "', id="list_second_item"),
            pytest.param('df.groupby(by=["alpha", "', id="list_keyword"),
            pytest.param('df.nlargest(5, ["alpha", "', id="list_second_argument"),
            pytest.param('df.drop_duplicates(("alpha", "', id="tuple"),
            pytest.param('df.groupby([f(1, 2), g["a", "b"], "', id="list_after_nested_commas"),
            pytest.param('df.groupby(["a,b", "', id="list_after_comma_in_string"),
            pytest.param('pldf.select(["alpha", "', id="polars_list"),
            # Later positional arguments
            pytest.param('pldf.sort("alpha", "', id="polars_sort_second_column"),
            pytest.param('pldf.explode("alpha", "', id="polars_explode_second_column"),
            pytest.param('pldf.join(pldf, "', id="polars_join_positional"),
            pytest.param('pldf.remove("', id="polars_remove"),
            pytest.param('df.join(df, "', id="join_positional"),
            pytest.param('df.merge(df, "inner", "', id="merge_on_positional"),
            pytest.param('df.merge(df, "inner", None, "', id="merge_left_on_positional"),
            pytest.param('df.merge(df, "inner", None, "alpha", "', id="merge_right_on_positional"),
            pytest.param('df.pivot_table("alpha", "', id="pivot_table_index_positional"),
            pytest.param('df.pivot_table("alpha", "beta", "', id="pivot_table_columns_positional"),
            pytest.param('df.rolling(2, on="', id="rolling"),
            pytest.param('pldf.select(*["alpha", "', id="polars_unpacked_list"),
            # Dict keys
            pytest.param('df.rename(columns={"', id="dict"),
            pytest.param('df.rename(columns={"alpha": "a", "', id="dict_second_key"),
            pytest.param('df.agg({"', id="dict_positional"),
            pytest.param('df.agg({"alpha": ["min", "max"], "', id="dict_after_list_value"),
            pytest.param('df.pivot_table(aggfunc={"', id="dict_aggfunc"),
            pytest.param('pldf.rename({"', id="polars_rename"),
            pytest.param('pldf.cast({"', id="polars_cast"),
            # Indexers
            pytest.param('df.loc[:, "', id="loc"),
            pytest.param('df.loc[:, ["', id="loc_list"),
            pytest.param('df.loc[:, ["alpha", "', id="loc_list_second_item"),
            pytest.param('df.loc[("a", "b"), "', id="loc_after_tuple"),
            pytest.param('df.loc[df["alpha"] > 1, "', id="loc_after_mask"),
            pytest.param('df.loc[:, "alpha":"', id="loc_slice_stop"),
            pytest.param('df.loc[:, : "', id="loc_slice_stop_without_start"),
            pytest.param('df.loc["a":"b", start:"', id="loc_slice_stop_after_name"),
            pytest.param('df.at[0, "', id="at"),
            # Arbitrary keyword arguments
            pytest.param('pldf.select(x="', id="polars_select_keyword"),
            pytest.param('pldf.with_columns("alpha", x="', id="polars_with_columns_keyword"),
            pytest.param('pldf.group_by(x="', id="polars_group_by_keyword"),
            pytest.param('df.agg(total=("', id="named_aggregation"),
            # More than one line
            pytest.param('df.groupby(\n    "', id="multiline"),
            pytest.param('df.groupby(\r\n    "', id="multiline_crlf"),
            pytest.param(
                'df.sort_values(\n    by=[\n        "alpha",\n        "', id="multiline_list"
            ),
            pytest.param(
                'df.rename(\n    columns={\n        "alpha": "a",\n        "', id="multiline_dict"
            ),
            pytest.param("df.groupby(  # (it's, a comment\n    \"", id="multiline_comment"),
            pytest.param('df.loc[\n    :,\n    "', id="multiline_loc"),
            pytest.param('print(1\ndf.groupby("', id="after_unclosed_call"),
            pytest.param('x = 1)\ndf.groupby("', id="after_unmatched_bracket"),
            # Prefixes and f-string fields
            pytest.param('df.groupby(by=r"', id="raw_string"),
            pytest.param("f\"{df.groupby(['alpha', '", id="fstring_field"),
            pytest.param('print("df.drop(", df.groupby("', id="after_call_text"),
        ],
    )
    def test_column_completions_by_context(self, source: str) -> None:
        """Test that column names are offered wherever the cursor's argument takes them."""
        data = {"alpha": [1], "beta": [2]}
        server = create_test_server({"df": pd.DataFrame(data), "pldf": pl.DataFrame(data)})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        completions = self._completions(server, text_document)
        assert {c.label for c in completions} == {"alpha", "beta"}

    @pytest.mark.parametrize(
        "source",
        [
            pytest.param('df.rename(columns={"alpha": "', id="dict_value"),
            pytest.param('df.agg({"alpha": ["', id="dict_list_value"),
            pytest.param('df.rename({"', id="rename_row_labels"),
            pytest.param('df.agg("', id="agg_function_name"),
            pytest.param('df.agg(["', id="agg_function_name_list"),
            pytest.param('df.groupby({"', id="groupby_dict"),
            pytest.param('df.groupby([["', id="nested_list"),
            pytest.param('df.loc["', id="loc_row"),
            pytest.param('df.loc[["', id="loc_row_list"),
            pytest.param('df.loc[("alpha", "', id="loc_row_tuple"),
            pytest.param('df.loc["a":"', id="loc_row_slice_stop"),
            pytest.param('df["a":"', id="row_slice_stop"),
            pytest.param('df.loc[:, lambda x: "', id="loc_lambda"),
            pytest.param('df.at[0, "alpha":"', id="at_slice_stop"),
            pytest.param('df.at["', id="at_row"),
            pytest.param('df.at[0, ["', id="at_list"),
            pytest.param('df.iloc[0, "', id="iloc"),
            pytest.param('df.agg(total=("alpha", "', id="named_aggregation_function"),
            pytest.param('df.agg(total="', id="named_aggregation_without_tuple"),
            pytest.param('df.assign(x="', id="assign_value"),
            pytest.param('pldf.filter(alpha="', id="polars_filter_value"),
            pytest.param('pldf.select(x=["', id="polars_literal_list"),
            pytest.param('pldf.filter(x == "', id="comparison"),
            pytest.param('df.groupby(print("', id="nested_call"),
            pytest.param('df.groupby("alpha")\nprint("', id="after_call"),
            pytest.param('f().df.groupby("', id="attribute_of_call"),
        ],
    )
    def test_no_column_completions_by_context(self, source: str, tmp_path: Path) -> None:
        """Test that column names aren't offered for strings that aren't column names."""
        data = {"alpha": [1], "beta": [2]}
        namespace = {"df": pd.DataFrame(data), "pldf": pl.DataFrame(data)}
        server = create_test_server(namespace, root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        assert self._completions(server, text_document) == []

    @pytest.mark.parametrize(
        ("source", "expected_labels"),
        [
            pytest.param('["', {"data.csv"}, id="list"),
            pytest.param('x in ["', {"data.csv"}, id="list_after_keyword"),
            pytest.param('open(\n    "', {"data.csv"}, id="multiline_call"),
            pytest.param('x["', set(), id="subscript"),
            pytest.param('f()["', set(), id="subscript_of_call"),
        ],
    )
    def test_paths_by_context(self, source: str, expected_labels: set[str], tmp_path: Path) -> None:
        """Test that file paths are offered in lists and calls, but not in subscripts."""
        (tmp_path / "data.csv").touch()
        server = create_test_server(root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        assert {c.label for c in self._completions(server, text_document)} == expected_labels

    @pytest.mark.parametrize(
        ("source", "expected"),
        [
            pytest.param('df.groupby("|")', 'df.groupby("net.total")', id="empty"),
            pytest.param('df.groupby("', 'df.groupby("net.total"', id="unclosed"),
            pytest.param('df.groupby("net.|")', 'df.groupby("net.total")', id="after_dot"),
            pytest.param('df.groupby("unit pr|")', 'df.groupby("unit price")', id="after_space"),
            pytest.param('df.loc[:, ["net.', 'df.loc[:, ["net.total"', id="list_after_dot"),
            pytest.param('df["net.|"]', 'df["net.total"]', id="subscript_after_dot"),
            pytest.param('d["a-b|"]', 'd["a-b.c"]', id="dict_key_after_hyphen"),
            pytest.param('os.getenv("A.|")', 'os.getenv("A.B")', id="environment_variable"),
            pytest.param('"🚀", df["🚀 a|"]', '"🚀", df["🚀 a.b"]', id="emoji"),
            pytest.param("df.groupby('dr|')", r"df.groupby('driver\'s age')", id="same_quote"),
            pytest.param('df.groupby("dr|")', 'df.groupby("driver\'s age")', id="other_quote"),
            pytest.param("df['dr", r"df['driver\'s age'", id="subscript_same_quote"),
        ],
    )
    def test_accept_key(self, source: str, expected: str, monkeypatch) -> None:
        """Test that accepting a key replaces what was typed and leaves a valid string."""
        columns = ["net.total", "unit price", "🚀 a.b", "driver's age"]
        namespace = {
            "df": pd.DataFrame({column: [] for column in columns}),
            "d": {"a-b.c": 1},
            "os": os,
        }
        monkeypatch.setenv("A.B", "")
        server = create_test_server(namespace)
        before, _, after = source.partition("|")
        text_document = create_text_document(server, TEST_DOCUMENT_URI, before + after)

        edit = self._completions(server, text_document, len(before))[0].text_edit

        assert isinstance(edit, InsertReplaceEdit)
        cursor = text_document.position_to_client_units(ServerTextPosition(0, len(before)))
        assert edit.insert.end == cursor
        typed = before.encode("utf-16-le")[: edit.insert.start.character * 2].decode("utf-16-le")
        assert typed + edit.new_text + after == expected

    @pytest.mark.parametrize(
        ("source", "key"),
        [
            pytest.param('d["C:', "C:\\Users\\me", id="backslash"),
            pytest.param('d[r"C:', "C:\\Users\\me", id="raw_string"),
            pytest.param('d[Rb"C:', "C:\\Users\\me", id="raw_bytes"),
            pytest.param('d[bR"C:', "C:\\Users\\me", id="bytes_raw"),
            pytest.param("d['a", "a\\'b", id="backslash_before_quote"),
        ],
    )
    def test_accept_key_with_backslash(self, source: str, key: str) -> None:
        """Test that accepting a key with a backslash leaves a string with the same value."""
        server = create_test_server({"d": {key: 1}})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        (completion,) = self._completions(server, text_document)
        assert isinstance(completion.text_edit, InsertReplaceEdit)
        accepted = source[: completion.text_edit.insert.start.character]
        value = ast.literal_eval(accepted.removeprefix("d[") + completion.text_edit.new_text)
        assert (value.decode() if isinstance(value, bytes) else value) == key

    def test_accept_key_in_middle_of_word(self) -> None:
        """Test that replacing, instead of inserting, also removes the rest of the word."""
        server = create_test_server({"df": pd.DataFrame({"alpha": []})})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, 'df["alxyz"]')
        (completion,) = self._completions(server, text_document, len('df["al'))
        assert completion.text_edit == InsertReplaceEdit(
            new_text="alpha",
            insert=Range(Position(0, 4), Position(0, 6)),
            replace=Range(Position(0, 4), Position(0, 9)),
        )

    @pytest.mark.parametrize("source", ['print("some text \\\nx', 'df["some text \\\nx'])
    def test_no_keys_in_continued_string(self, source: str, tmp_path: Path) -> None:
        """Test that a string that started on an earlier line isn't completed as a key."""
        server = create_test_server({"df": pd.DataFrame({"x": []})}, root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        assert self._completions(server, text_document) == []

    def test_no_columns_with_other_types(self) -> None:
        """Test that columns that aren't strings aren't offered in a string."""
        server = create_test_server({"df": pd.DataFrame({"alpha": [], 0: []})})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, 'df.loc[:, "')
        assert [c.label for c in self._completions(server, text_document)] == ["alpha"]

    @pytest.mark.parametrize(
        ("source", "expected_labels"),
        [
            pytest.param('d[\n    "', {'key"'}, id="dict_key"),
            pytest.param('d["other", "', set(), id="tuple_key"),
            pytest.param('f().d["', set(), id="attribute_of_call"),
            pytest.param('os.getenv(\n    "', {f'{TEST_ENVIRONMENT_VARIABLE}"'}, id="getenv"),
            pytest.param('os.getenv(\n    "HOME",\n    "', set(), id="getenv_default"),
        ],
    )
    def test_keys_by_context(
        self, source: str, expected_labels: set[str], tmp_path: Path, monkeypatch
    ) -> None:
        """Test that keys and environment variables depend on the enclosing call or subscript."""
        server = create_test_server({"d": {"key": 1}, "os": os}, root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        with patch.dict(os.environ, clear=True):
            monkeypatch.setenv(TEST_ENVIRONMENT_VARIABLE, "")
            completions = self._completions(server, text_document)
        assert {c.label for c in completions} == expected_labels

    @pytest.mark.parametrize(
        ("source", "expected_labels"),
        [
            pytest.param("func(\n    ", {"arg=", "other="}, id="multiline"),
            pytest.param("func(\n    arg=1,\n    ", {"other="}, id="multiline_already_provided"),
            pytest.param("func(  # note\n    o", {"other="}, id="multiline_partial_name"),
            pytest.param("func(g(arg=1), ", {"arg=", "other="}, id="after_nested_keyword"),
            pytest.param('func("arg=1", ', {"arg=", "other="}, id="after_keyword_in_string"),
            pytest.param("func([", set(), id="list_item"),
            pytest.param("func(1 + ", set(), id="operand"),
            pytest.param("func([1), ", set(), id="after_unclosed_list"),
            pytest.param("func(arg=", set(), id="value"),
            pytest.param('f"func({d', set(), id="call_in_fstring_text"),
            pytest.param('f"{func(', {"arg=", "other="}, id="call_in_fstring_field"),
            pytest.param('print("func(", d', set(), id="call_in_string"),
        ],
    )
    def test_parameters_by_context(self, source: str, expected_labels: set[str]) -> None:
        """Test that parameter names are only offered where an argument starts."""
        server = create_test_server({"func": lambda arg, other: (arg, other)})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        completions = self._completions(server, text_document)
        assert {c.label for c in completions if c.detail == "parameter"} == expected_labels

    def test_no_magics_in_fstring_field(self) -> None:
        """Test that magics aren't offered in an f-string field that starts a line."""
        server = create_test_server({"df": 1})
        assert server.shell is not None
        cast("Mock", server.shell.magics_manager.lsmagic).return_value = {
            "line": {"debug": None},
            "cell": {"debug": None},
        }
        text_document = create_text_document(server, TEST_DOCUMENT_URI, 'f"""\n{d')
        assert [c.label for c in self._completions(server, text_document)] == ["df"]

    @pytest.mark.parametrize(
        "source",
        [
            "from os.path import d",
            "from os import d",
            "from os import path, d",
            "import d",
            "from os import (\n    d",
            "from os import (\n    path,\n    d",
            "from os import (\n    # Paths (all)\n    path,  # noqa: F401\n    d",
        ],
    )
    def test_no_names_in_import(self, source: str) -> None:
        """Test that session names and magics aren't offered in import statements."""
        server = create_test_server({"df": 1})
        assert server.shell is not None
        cast("Mock", server.shell.magics_manager.lsmagic).return_value = {
            "line": {"debug": None},
            "cell": {"debug": None},
        }
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        assert self._completions(server, text_document) == []

    @pytest.mark.parametrize("source", ['x = "d[', 'x = "d[1', '"""\nd[1'])
    def test_no_integer_keys_in_string(self, source: str, tmp_path: Path) -> None:
        """Test that integer keys aren't offered in string text."""
        server = create_test_server({"d": {1: "a", 2: "b"}}, root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        assert self._completions(server, text_document) == []

    def test_integer_keys_in_fstring_field(self) -> None:
        """Test that integer keys are still offered in f-string fields."""
        server = create_test_server({"d": {1: "a", 2: "b"}})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, 'f"{d[')
        assert {c.label for c in self._completions(server, text_document)} == {"1", "2"}

    def test_no_paths_after_string(self, tmp_path: Path) -> None:
        """Test that file paths aren't offered in code after a string."""
        (tmp_path / "data.csv").touch()
        server = create_test_server({"df": 1}, root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, 'x = "a"d')
        assert {c.label for c in self._completions(server, text_document)} == {"df"}

    @pytest.mark.parametrize(
        "source", ["# d", 'f"""\n{(\n# d', '# say "', "!d", '!ls "', '# f"{d', 'x = """\n"""\n# d']
    )
    def test_no_completions_in_comment_or_shell_command(self, source: str, tmp_path: Path) -> None:
        """Test that nothing is offered in comments and shell commands, even after a quote."""
        (tmp_path / "data.csv").touch()
        server = create_test_server({"df": 1}, root_path=tmp_path)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        assert self._completions(server, text_document) == []

    @pytest.mark.parametrize("source", ["df.head().d", "df['a'].d", "df. d"])
    def test_no_names_after_attribute_dot(self, source: str) -> None:
        """Test that names aren't offered as attributes of an expression we can't resolve."""
        server = create_test_server({"df": pd.DataFrame({"a": []})})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)
        assert self._completions(server, text_document) == []

    def test_no_parameters_after_attribute_dot(self) -> None:
        """Test that a call's parameters aren't offered as attributes of an argument."""
        server = create_test_server({"func": lambda arg: arg, "obj": _ObjectWithProperty()})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, "func(obj.")
        assert [c.label for c in self._completions(server, text_document)] == ["prop"]

    def test_names_in_fstring_field_after_emoji(self) -> None:
        """Test that an emoji, which the client counts as two characters, doesn't shift the cursor."""
        server = create_test_server({"df": 1})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, 'f"\U0001f680 {d}"')
        completions = self._completions(server, text_document, -2)
        assert {c.label for c in completions} == {"df"}

    @pytest.mark.parametrize(
        ("source", "label", "expected_insert_text"),
        [
            ("my_fu", "my_function", "my_function($0)"),
            ("my_bu", "my_builtin", "my_builtin($0)"),
            ("obj.my_m", "my_method", "my_method($0)"),
            ("print(my_fu", "my_function", "my_function($0)"),
            # Pyrefly only adds parens to functions and methods, so these must not get them.
            ("my_cl", "my_class", None),
            ("my_ca", "my_callable", None),
            ("my_va", "my_variable", None),
        ],
    )
    def test_function_call_parens(
        self, source: str, label: str, expected_insert_text: str | None
    ) -> None:
        """Routines get the same call parens snippet as Pyrefly when completeFunctionParens is on."""
        server = create_test_server(namespace=_parens_namespace, snippet_support=True)
        server._complete_function_parens = True  # noqa: SLF001
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)

        item = next(c for c in self._completions(server, text_document) if c.label == label)

        expected_format = InsertTextFormat.Snippet if expected_insert_text else None
        assert (item.insert_text, item.insert_text_format) == (
            expected_insert_text,
            expected_format,
        )

    def test_function_call_parens_without_snippet_support(self) -> None:
        """Without snippet support, routines get plain empty parens."""
        server = create_test_server(namespace=_parens_namespace, snippet_support=False)
        server._complete_function_parens = True  # noqa: SLF001
        text_document = create_text_document(server, TEST_DOCUMENT_URI, "my_fu")

        item = next(c for c in self._completions(server, text_document) if c.label == "my_function")

        assert (item.insert_text, item.insert_text_format) == (
            "my_function()",
            InsertTextFormat.PlainText,
        )

    @pytest.mark.parametrize(
        "source",
        [
            "my_fu",
            "obj.my_m",
        ],
    )
    def test_function_call_parens_setting_off(self, source: str) -> None:
        """With completeFunctionParens off (the default), no item gets insert text."""
        server = create_test_server(namespace=_parens_namespace, snippet_support=True)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)

        completions = self._completions(server, text_document)

        assert completions
        assert [c.insert_text for c in completions] == [None] * len(completions)

    @pytest.mark.parametrize(
        "source",
        [
            "import my_fu",
            "  import my_fu",
            "from my_module import my_fu",
            "import obj.my_m",
            "from obj.my_m",
            "def my_fu",
            "async def my_fu",
            "class my_fu",
        ],
    )
    def test_function_call_parens_skipped_in_non_call_context(self, source: str) -> None:
        """Like Pyrefly, no parens on import lines or definition names."""
        server = create_test_server(namespace=_parens_namespace, snippet_support=True)
        server._complete_function_parens = True  # noqa: SLF001
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)

        completions = self._completions(server, text_document)

        assert [c.insert_text for c in completions] == [None] * len(completions)

    @pytest.mark.parametrize(
        ("source", "label", "expected_insert_text"),
        [
            # Expected values match what Pyrefly emits for the same source ("|" is the cursor).
            # Bare names in store positions get no parens.
            ("my_fu| = 1", "my_function", None),
            ("x, my_fu| = 1, 2", "my_function", None),
            ("my_fu|, x = 1, 2", "my_function", None),
            ("my_f|u = 1", "my_function", None),
            ("my_fu| += 1", "my_function", None),
            ("(my_fu| := 1)", "my_function", None),
            ("print(my_fu|=1)", "my_function", None),
            ("for my_fu| in []: pass", "my_function", None),
            ("for my_fu|", "my_function", None),
            ("for a, my_fu| in []: pass", "my_function", None),
            ("[y for my_fu| in []]", "my_function", None),
            ("with open('x') as my_fu|: pass", "my_function", None),
            ("del my_fu|", "my_function", None),
            ("del a, my_fu|", "my_function", None),
            ("global my_fu|", "my_function", None),
            ("lambda my_fu|: 0", "my_function", None),
            ("lambda a, my_fu|: 0", "my_function", None),
            # Bare names in load positions get parens.
            ("x = my_fu|", "my_function", "my_function($0)"),
            ("my_fu| == 1", "my_function", "my_function($0)"),
            ("my_fu| != 1", "my_function", "my_function($0)"),
            ("my_fu| <= 1", "my_function", "my_function($0)"),
            ("print(my_fu|, x=1)", "my_function", "my_function($0)"),
            ("lambda x=my_fu|: 0", "my_function", "my_function($0)"),
            ("print(x=my_fu|)", "my_function", "my_function($0)"),
            ("x: my_fu| = 1", "my_function", "my_function($0)"),
            ("for x in my_fu|", "my_function", "my_function($0)"),
            ("[my_fu| for y in []]", "my_function", "my_function($0)"),
            ("my_fu|()", "my_function", "my_function($0)"),
            # Pyrefly always adds parens to attributes, even in store positions.
            ("obj.my_m| = 1", "my_method", "my_method($0)"),
            ("obj.my_m| += 1", "my_method", "my_method($0)"),
            ("del obj.my_m|", "my_method", "my_method($0)"),
            ("obj.my_m|()", "my_method", "my_method($0)"),
        ],
    )
    def test_function_call_parens_expression_context(
        self, source: str, label: str, expected_insert_text: str | None
    ) -> None:
        """Parens depend on whether the name is loaded or stored, matching Pyrefly."""
        server = create_test_server(namespace=_parens_namespace, snippet_support=True)
        server._complete_function_parens = True  # noqa: SLF001
        before, after = source.split("|")
        text_document = create_text_document(server, TEST_DOCUMENT_URI, before + after)

        completions = self._completions(server, text_document, character=len(before))
        item = next(c for c in completions if c.label == label)

        assert item.insert_text == expected_insert_text


class TestRefreshConfiguration:
    """Tests for reading python.analysis settings from the client."""

    @pytest.mark.parametrize(
        ("response", "expected"),
        [
            ([{"completeFunctionParens": True}], True),
            ([{"completeFunctionParens": False}], False),
            ([{}], False),
            ([None], False),
            ([], False),
        ],
    )
    def test_complete_function_parens(self, response: list[Any], expected: bool) -> None:  # noqa: FBT001
        """The setting is read from the python.analysis section."""
        server = create_test_server()
        server._complete_function_parens = not expected  # noqa: SLF001

        async def workspace_configuration_async(_params: Any) -> list[Any]:
            return response

        with patch.object(server, "workspace_configuration_async", workspace_configuration_async):
            asyncio.run(_refresh_configuration(server))

        assert server._complete_function_parens is expected  # noqa: SLF001

    def test_request_failure_keeps_value(self) -> None:
        """A failed configuration request keeps the current value."""
        server = create_test_server()
        server._complete_function_parens = True  # noqa: SLF001

        async def workspace_configuration_async(_params: Any) -> list[Any]:
            raise RuntimeError("client went away")

        with patch.object(server, "workspace_configuration_async", workspace_configuration_async):
            asyncio.run(_refresh_configuration(server))

        assert server._complete_function_parens is True  # noqa: SLF001

    @pytest.mark.parametrize("dynamic_registration", [True, False])
    def test_initialized(self, dynamic_registration: bool) -> None:  # noqa: FBT001
        """On initialized, the server reads settings and, if allowed, registers for changes."""
        server = create_test_server()
        server.protocol.client_capabilities.workspace = WorkspaceClientCapabilities(
            did_change_configuration=DidChangeConfigurationClientCapabilities(
                dynamic_registration=dynamic_registration
            )
        )
        registered_methods: list[str] = []

        async def client_register_capability_async(params: Any) -> None:
            registered_methods.extend(r.method for r in params.registrations)

        async def workspace_configuration_async(_params: Any) -> list[Any]:
            return [{"completeFunctionParens": True}]

        handler = server.protocol.fm.features[INITIALIZED]
        with (
            patch.object(
                server, "client_register_capability_async", client_register_capability_async
            ),
            patch.object(server, "workspace_configuration_async", workspace_configuration_async),
        ):
            asyncio.run(handler(InitializedParams()))

        expected_methods = [WORKSPACE_DID_CHANGE_CONFIGURATION] if dynamic_registration else []
        assert (registered_methods, server._complete_function_parens) == (expected_methods, True)  # noqa: SLF001

    def test_did_change_configuration(self) -> None:
        """A configuration change notification re-reads the settings."""
        server = create_test_server()
        server._complete_function_parens = True  # noqa: SLF001

        async def workspace_configuration_async(_params: Any) -> list[Any]:
            return [{"completeFunctionParens": False}]

        handler = server.protocol.fm.features[WORKSPACE_DID_CHANGE_CONFIGURATION]
        with patch.object(server, "workspace_configuration_async", workspace_configuration_async):
            asyncio.run(handler(DidChangeConfigurationParams(settings=None)))

        assert server._complete_function_parens is False  # noqa: SLF001

    @pytest.mark.parametrize("snippet_support", [True, False, None])
    def test_snippet_support_from_capabilities(self, snippet_support: bool | None) -> None:  # noqa: FBT001
        """Snippet support is read from the client capabilities on initialize."""
        server = create_test_server(snippet_support=snippet_support)
        assert server._snippet_support is bool(snippet_support)  # noqa: SLF001


class TestSetCompletionPriority:
    """Tests for _set_completion_priority."""

    def test_existing_data_keys_preserved(self):
        """Existing keys in data dict are preserved when priority is set."""
        item = CompletionItem(label="foo", data={"resolve_id": 42})
        _set_completion_priority([item])
        assert isinstance(item.data, dict)
        assert item.data["resolve_id"] == 42
        assert item.data["priority"] == 1

    def test_magic_gets_low_priority(self):
        """Magic commands get low priority."""
        item = CompletionItem(label="%magic")
        _set_completion_priority([item])
        assert isinstance(item.data, dict)
        assert item.data["priority"] == -1

    def test_non_magic_gets_high_priority(self):
        """Non-magic items get high priority."""
        item = CompletionItem(label="regular")
        _set_completion_priority([item])
        assert isinstance(item.data, dict)
        assert item.data["priority"] == 1

    def test_none_data_replaced(self):
        """Items with no data get a new dict with priority."""
        item = CompletionItem(label="foo")
        assert item.data is None
        _set_completion_priority([item])
        assert item.data == {"priority": 1}


class TestCompletionItemResolve:
    """Tests for completion item resolve functionality."""

    @pytest.mark.parametrize(
        ("source", "namespace", "expected_detail_contains", "expected_doc_contains"),
        [
            pytest.param(
                'x["',
                {"x": {"a": object_with_property.prop}},
                "str",
                None,
                id="dict_key_to_property",
            ),
            pytest.param(
                'x["',
                {"x": {"a": 0}},
                "int",
                None,
                id="dict_key_to_int",
            ),
            pytest.param(
                "x",
                {"x": 0},
                "int",
                None,
                id="int",
            ),
            pytest.param(
                "x",
                {"x": pd.DataFrame({"col1": [1, 2, 3]})},
                "DataFrame (3 x 1)",
                "col1",
                id="pandas_dataframe",
            ),
            pytest.param(
                'x["',
                {"x": pd.DataFrame({"a": [1, 2, 3]})},
                "int64 (3)",
                "dtype: int64",
                id="pandas_dataframe_dict_key",
            ),
            pytest.param(
                "x",
                {"x": pd.Series([1, 2, 3])},
                "int64 (3)",
                "dtype: int64",
                id="pandas_series",
            ),
            pytest.param(
                "x",
                {"x": pl.DataFrame({"col1": [1, 2, 3]})},
                "DataFrame (3 x 1)",
                "col1",
                id="polars_dataframe",
            ),
            pytest.param(
                'x["',
                {"x": pl.DataFrame({"a": [1, 2, 3]})},
                "Int64 (3)",
                "1",
                id="polars_dataframe_dict_key",
            ),
            pytest.param(
                "x[",
                {"x": {0: "hello"}},
                "str",
                None,
                id="dict_int_key_resolve",
            ),
            pytest.param(
                "x[",
                {"x": pd.DataFrame({0: [1, 2, 3]})},
                "int64 (3)",
                "dtype: int64",
                id="pandas_dataframe_int_key_resolve",
            ),
            pytest.param(
                "x",
                {"x": pl.Series([1, 2, 3])},
                "Int64 (3)",
                "1",
                id="polars_series",
            ),
        ],
    )
    def test_completion_item_resolve(
        self,
        source: str,
        namespace: dict[str, Any],
        expected_detail_contains: str,
        expected_doc_contains: str | None,
    ) -> None:
        """Test that completion items can be resolved with additional details."""
        from positron.positron_lsp import _handle_completion, _handle_completion_resolve

        server = create_test_server(namespace)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)

        line = len(text_document.lines) - 1
        character = len(text_document.lines[line])
        params = CompletionParams(
            TextDocumentIdentifier(text_document.uri),
            Position(line, character),
        )
        completion_list = _handle_completion(server, params)

        assert completion_list is not None
        assert len(completion_list.items) > 0

        item = completion_list.items[0]

        # Dict/int key completions defer detail to resolve for performance
        is_subscript_completion = '["' in source or "['" in source or source.endswith("[")
        if is_subscript_completion:
            # Verify detail is not set initially and data has expected structure
            assert item.detail is None
            assert item.data is not None
            assert item.data.get("type") in ("dict_key", "int_key")
            assert "expr" in item.data
            assert "key" in item.data

        resolved_item = _handle_completion_resolve(server, item)
        assert resolved_item.detail is not None
        assert expected_detail_contains in resolved_item.detail

        # Check documentation preview for DataFrame/Series
        if expected_doc_contains is not None:
            assert resolved_item.documentation is not None
            doc_value = (
                resolved_item.documentation.value
                if isinstance(resolved_item.documentation, MarkupContent)
                else resolved_item.documentation
            )
            assert expected_doc_contains in doc_value


class TestSignatureHelp:
    """Tests for signature help functionality."""

    def _signature_help(
        self,
        server: PositronLanguageServer,
        text_document: TextDocument,
        position: Position,
    ) -> SignatureHelp | None:
        from positron.positron_lsp import _handle_signature_help

        params = TextDocumentPositionParams(TextDocumentIdentifier(text_document.uri), position)
        return _handle_signature_help(server, params)

    @pytest.mark.parametrize(
        ("source", "namespace"),
        [
            pytest.param(
                "func(",
                {"func": func},
                id="from_namespace",
            ),
        ],
    )
    def test_positron_signature_help(self, source: str, namespace: dict[str, Any]) -> None:
        """Test signature help on functions."""
        server = create_test_server(namespace)
        text_document = create_text_document(server, TEST_DOCUMENT_URI, source)

        # Position at end of document
        line = len(text_document.lines) - 1
        character = len(text_document.lines[line])
        position = Position(line, character)

        sig_help = self._signature_help(server, text_document, position)

        assert sig_help is not None
        assert len(sig_help.signatures) == 1
        assert sig_help.signatures[0].label == _func_label[len("def ") :]

    def test_signature_help_on_function(self) -> None:
        """Signature help should work on functions."""
        server = create_test_server({"print": print})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, "print(")

        sig_help = self._signature_help(server, text_document, Position(0, 6))

        assert sig_help is not None
        assert len(sig_help.signatures) == 1
        assert sig_help.signatures[0].label.startswith("print(")

    def test_signature_help_on_custom_function(self) -> None:
        """Signature help should work on user-defined functions."""

        def custom_func(a: int, b: str) -> None:
            pass

        server = create_test_server({"custom_func": custom_func})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, "custom_func(")

        sig_help = self._signature_help(server, text_document, Position(0, 12))

        assert sig_help is not None
        assert len(sig_help.signatures) == 1
        assert sig_help.signatures[0].label.startswith("custom_func(")

    def test_notebook_signature_help(self) -> None:
        """Test that signature help works across notebook cells."""
        server = create_test_server({"func": func})

        # Create a notebook which defines a function in one cell and uses it in another
        func_def = "def func(x, y):\n    pass"
        cell_uris = create_notebook_document(server, "uri", [func_def, "func("])
        text_document = server.workspace.get_text_document(cell_uris[1])

        sig_help = self._signature_help(server, text_document, Position(0, 12))

        assert sig_help is not None
        assert len(sig_help.signatures) == 1
        assert sig_help.signatures[0].label == _func_label[len("def ") :]


class TestHover:
    """Tests for hover functionality."""

    def _hover(
        self,
        server: PositronLanguageServer,
        text_document: TextDocument,
        position: Position,
    ) -> PositronHover | None:
        from positron.positron_lsp import _handle_hover

        params = HoverParams(TextDocumentIdentifier(text_document.uri), position)
        return _handle_hover(server, params)  # type: ignore[arg-type]

    def test_hover_on_variable(self) -> None:
        """Hover should work on variables."""
        server = create_test_server({"x": 42})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, "x")

        hover = self._hover(server, text_document, Position(0, 0))

        assert hover is not None
        assert hover.contents.value.startswith("""**x**: `int`

---
int([x]) -> integer""")
        assert hover.data["priority"] == -1

    def test_hover_on_dataframe(self) -> None:
        """Hover should work on DataFrames."""
        df = pd.DataFrame({"col1": [1, 2, 3]})
        server = create_test_server({"df": df})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, "df")

        hover = self._hover(server, text_document, Position(0, 0))

        assert hover is not None
        assert hover.contents.value.startswith("""**df**: `DataFrame`

```
   col1
0     1
1     2
2     3
```

---
Two-dimensional,""")
        assert hover.data["priority"] == 1

    def test_hover_on_pandas_series(self) -> None:
        """Hover should work on pandas Series."""
        s = pd.Series([10, 20, 30], name="vals")
        server = create_test_server({"s": s})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, "s")

        hover = self._hover(server, text_document, Position(0, 0))

        assert hover is not None
        assert "**s**: `Series`" in hover.contents.value
        assert "dtype" in hover.contents.value
        assert hover.data["priority"] == 1

    def test_hover_on_polars_series(self) -> None:
        """Hover should work on polars Series."""
        s = pl.Series("vals", [10, 20, 30])
        server = create_test_server({"s": s})
        text_document = create_text_document(server, TEST_DOCUMENT_URI, "s")

        hover = self._hover(server, text_document, Position(0, 0))

        assert hover is not None
        assert "**s**: `Series`" in hover.contents.value
        assert "vals" in hover.contents.value
        assert hover.data["priority"] == 1


class TestHelpTopic:
    """Tests for help topic requests."""

    @pytest.mark.parametrize(
        ("source", "namespace", "expected_topic"),
        [
            # A variable in the user's namespace should resolve
            ("x", {"x": 0}, "builtins.int"),
            # A function should resolve
            ("len", {"len": len}, "builtins.len"),
        ],
    )
    def test_help_topic_request(
        self,
        source: str,
        namespace: dict[str, Any],
        expected_topic: str | None,
    ) -> None:
        from positron.positron_lsp import _handle_help_topic

        server = create_test_server(namespace)
        create_text_document(server, TEST_DOCUMENT_URI, source)

        params = HelpTopicParams(TextDocumentIdentifier(TEST_DOCUMENT_URI), Position(0, 0))
        topic = _handle_help_topic(server, params)

        if expected_topic is None:
            assert topic is None
        else:
            assert topic == ShowHelpTopicParams(topic=expected_topic)


class TestParseStringContext:
    """Tests for the _parse_string_context helper."""

    @pytest.mark.parametrize(
        ("text", "expected"),
        [
            # No string literal
            ("foo(bar", None),
            ("x = 42", None),
            # Single-quoted string
            ("open('hello", ("'", "hello", "open(")),
            # Double-quoted string
            ('os.getenv("HOME', ('"', "HOME", "os.getenv(")),
            # Empty prefix
            ("f('", ("'", "", "f(")),
            # before_string captures everything before the opening quote
            ('df.groupby("', ('"', "", "df.groupby(")),
        ],
    )
    def test_parse_string_context(self, text: str, expected: tuple | None) -> None:
        result = _parse_string_context(text)
        if expected is None:
            assert result is None
        else:
            assert result is not None
            assert result.quote_char == expected[0]
            assert result.prefix == expected[1]
            assert result.before_string == expected[2]


class TestGetDocumentLine:
    """Tests for the _get_document_line helper."""

    def test_basic(self) -> None:
        server = create_test_server()
        create_text_document(server, TEST_DOCUMENT_URI, "hello\nworld")
        params = CompletionParams(
            TextDocumentIdentifier(TEST_DOCUMENT_URI),
            Position(1, 3),
        )
        ctx = _get_document_line(server, params)
        assert ctx.line == "world"

    def test_empty_document(self) -> None:
        server = create_test_server()
        create_text_document(server, TEST_DOCUMENT_URI, "")
        params = CompletionParams(
            TextDocumentIdentifier(TEST_DOCUMENT_URI),
            Position(0, 0),
        )
        ctx = _get_document_line(server, params)
        assert ctx.line == ""

    def test_out_of_range_line(self) -> None:
        server = create_test_server()
        create_text_document(server, TEST_DOCUMENT_URI, "hello")
        params = CompletionParams(
            TextDocumentIdentifier(TEST_DOCUMENT_URI),
            Position(5, 0),
        )
        ctx = _get_document_line(server, params)
        assert ctx.line == ""


@contextlib.contextmanager
def _capture_unraisable() -> Iterator[list[str]]:
    """Capture exceptions reported via sys.unraisablehook (e.g. during GC).

    The "coroutine ignored GeneratorExit" RuntimeError that this module guards
    against is raised when Python finalizes a suspended coroutine, and is
    surfaced through the unraisable hook rather than as a normal exception.
    """
    messages: list[str] = []
    original = sys.unraisablehook

    def hook(unraisable: Any) -> None:
        messages.append(f"{unraisable.exc_type.__name__}: {unraisable.exc_value}")

    sys.unraisablehook = hook
    try:
        yield messages
    finally:
        sys.unraisablehook = original


class TestServerLifecycle:
    """Tests for starting, stopping, and restarting the language server thread."""

    @staticmethod
    def _start_ready_server() -> tuple[PositronLanguageServer, int]:
        """Start a server and block until it reports ``server_started``."""
        server = create_server()
        ready = threading.Event()
        port_box: dict[str, int] = {}

        comm = Mock()

        def _send(msg: dict[str, Any]) -> None:
            if msg.get("msg_type") == "server_started":
                port_box["port"] = msg["content"]["port"]
                ready.set()

        comm.send.side_effect = _send

        server.start(lsp_host="127.0.0.1", shell=Mock(), comm=comm)
        assert ready.wait(timeout=10), "LSP server did not report server_started"
        return server, port_box["port"]

    def test_stop_exits_thread_cleanly(self) -> None:
        """stop() must wake the loop so the server thread actually exits."""
        with _capture_unraisable() as unraisables:
            server, _ = self._start_ready_server()
            thread = server._server_thread  # noqa: SLF001

            server.stop()

            assert thread is not None
            thread.join(timeout=10)
            assert not thread.is_alive()

            gc.collect()

        assert server._loop is not None  # noqa: SLF001
        assert server._loop.is_closed()  # noqa: SLF001
        assert not any("GeneratorExit" in message for message in unraisables), unraisables

    def test_client_disconnect_shuts_down_cleanly(self) -> None:
        """A client disconnect tears the loop down without a stray coroutine."""
        with _capture_unraisable() as unraisables:
            server, port = self._start_ready_server()
            thread = server._server_thread  # noqa: SLF001

            # Connecting then closing exercises the lsp_connection teardown
            # path (run_async returns -> _stop_serving()).
            client = socket.create_connection(("127.0.0.1", port), timeout=10)
            client.close()

            assert thread is not None
            thread.join(timeout=10)
            assert not thread.is_alive()

            gc.collect()

        assert not any("GeneratorExit" in message for message in unraisables), unraisables

    def test_restart_shuts_down_previous_thread(self) -> None:
        """Restarting must cleanly stop the previous thread, not orphan it."""
        with _capture_unraisable() as unraisables:
            server, _ = self._start_ready_server()
            first_thread = server._server_thread  # noqa: SLF001

            ready = threading.Event()
            comm = Mock()

            def _send(msg: dict[str, Any]) -> None:
                if msg.get("msg_type") == "server_started":
                    ready.set()

            comm.send.side_effect = _send
            server.start(lsp_host="127.0.0.1", shell=Mock(), comm=comm)
            assert ready.wait(timeout=10), "restarted LSP server did not start"

            assert first_thread is not None
            assert not first_thread.is_alive()

            server.stop()
            second_thread = server._server_thread  # noqa: SLF001
            if second_thread is not None:
                second_thread.join(timeout=10)

            gc.collect()

        assert not any("GeneratorExit" in message for message in unraisables), unraisables

    def test_exit_notification_does_not_raise_system_exit(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        """An LSP `exit` notification shuts down without a SystemExit traceback.

        The LSP runs on a thread inside the kernel, so the `exit` handler must
        not call sys.exit(). See https://github.com/posit-dev/positron/issues/15046.
        """
        with caplog.at_level(logging.ERROR, logger="asyncio"):
            server, port = self._start_ready_server()
            thread = server._server_thread  # noqa: SLF001

            body = b'{"jsonrpc": "2.0", "method": "exit"}'
            client = socket.create_connection(("127.0.0.1", port), timeout=10)
            try:
                client.sendall(b"Content-Length: %d\r\n\r\n" % len(body) + body)

                assert thread is not None
                thread.join(timeout=10)
                assert not thread.is_alive()
            finally:
                client.close()

        asyncio_errors = [r for r in caplog.records if r.name == "asyncio"]
        assert asyncio_errors == []
