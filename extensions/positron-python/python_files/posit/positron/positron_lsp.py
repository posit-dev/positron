#
# Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#

"""
Positron Language Server for Python.

A stripped-down LSP server that provides Positron-specific features:
- Namespace-aware completions (variables from the active Python session)
- DataFrame/Series column completions
- Environment variable completions
- Magic command completions
- Hover with type info, docstring, and DataFrame preview
- Signature help
- Help topic resolution

Static analysis features (go-to-definition, references, rename, symbols, diagnostics)
are delegated to third-party extensions like Pyrefly.
"""

from __future__ import annotations

import ast
import asyncio
import contextlib
import enum
import inspect
import keyword
import logging
import os
import re
import threading
from functools import lru_cache
from pathlib import Path
from types import MappingProxyType
from typing import TYPE_CHECKING, Any, NamedTuple

from ._vendor import attrs, cattrs
from ._vendor.lsprotocol import types
from ._vendor.pygls.io_ import run_async
from ._vendor.pygls.lsp.server import LanguageServer
from ._vendor.pygls.protocol import LanguageServerProtocol, lsp_method
from .help_comm import ShowHelpTopicParams

if TYPE_CHECKING:
    from collections.abc import Callable, Generator

    from comm.base_comm import BaseComm

    from ._vendor.pygls.workspace.text_document import TextDocument
    from .positron_ipkernel import PositronShell

logger = logging.getLogger(__name__)

# Prefixes for special Python/IPython syntax
_COMMENT_PREFIX = "#"
_LINE_MAGIC_PREFIX = "%"
_CELL_MAGIC_PREFIX = "%%"
_SHELL_PREFIX = "!"

# Custom LSP method for help topic requests
_HELP_TOPIC = "positron/textDocument/helpTopic"

# Highest-priority item wins deduplication in Positron core.
_PRIORITY_HIGH = 1
_PRIORITY_LOW = -1

# Client settings section that holds completeFunctionParens (shared with Pyrefly).
_ANALYSIS_CONFIG_SECTION = "python.analysis"


@attrs.define
class PositronHover:
    """Hover response with an extra ``data`` field for priority.

    Extends lsprotocol's Hover with a ``data`` field carrying priority info.
    See the patch to the client's protocol in positron-python/src/client/positron/lsp.ts.
    """

    contents: types.MarkupContent = attrs.field()
    data: dict[str, int] = attrs.field()


# Pre-compiled regex patterns used throughout the LSP server
_RE_STATEMENT_SPLIT = re.compile(r"[;\n]")
"""Split source code by statement separators (semicolons or newlines)"""

_RE_INT_KEY_ACCESS = re.compile(r"(\w[\w\.]*)\s*\[\s*(\d*)$")
"""Integer-key subscript access: e.g. `obj[` or `obj[12`

Groups: (1) expression, (2) optional digit prefix"""

_RE_DOTTED_IDENTIFIER = re.compile(r"([\w\.]+)$")
"""Trailing dotted identifier: e.g. `os.path.join`

Group: (1) dotted name"""

_RE_ITEM_START = re.compile(
    r"(?:\s|\\|#.*\n)*(?:(?P<keyword>\w+)\s*=(?!=)(?:\s|\\|#.*\n)*)?\*?[bfrtu]{0,2}", re.IGNORECASE
)
"""Text between the start of an item in brackets and a value that starts there: `by=`, or usually nothing

This covers line breaks, comments, `*` unpacking, and the prefix of a string.

Group: keyword argument name"""

_RE_SLICE_STOP_START = re.compile(r"""\s*(?:"[^"\n]*"|'[^'\n]*'|[\w.]+)?\s*:\s*""")
"""Text between the start of a subscript item and the stop of a slice: `"start":`, or only `:`"""

_RE_KEYWORD_ARGUMENT = re.compile(r"(?:\s|\\|#.*\n)*(\w+)\s*=(?!=)")
"""Start of a keyword argument with a value: `by=`

Group: (1) keyword argument name"""

_RE_PARTIAL_ARGUMENT = re.compile(r"(?:\s|\\|#.*\n)*(\w*)")
"""Argument that can still become a keyword argument name, since it's only a partial word

Group: (1) partial name, possibly empty"""

_RE_TRAILING_WORD = re.compile(r"(\w*)$")
"""Trailing word characters (partial identifier being typed)

Group: (1) word prefix, possibly empty"""

_RE_LEADING_WORD = re.compile(r"^\w*")
"""Leading word characters (rest of the identifier after the cursor)"""

_RE_ALIAS_ENVIRON = re.compile(r"^(\w+)\.environ$")
"""Static detection of `<alias>.environ`

Group: (1) alias name"""

_RE_STRING_LITERAL = re.compile(r'(["\'])([^"\']*)?$')
"""Cursor inside a string literal: opening quote with optional content

Groups: (1) quote char, (2) optional string content"""

_RE_STRING_SCAN = re.compile(r"\\(?:\r\n|[^{}])|[\"'#()\[\]{}:,\n]")
"""Characters that can change which string, bracket, or item in brackets the text after them is in

A backslash escapes the next character or CRLF line ending, except for braces: `rf"\\{x}"` has a
replacement field."""

_RE_FORMAT_STRING_PREFIX = re.compile(r"(?<!\w)(?:[ft]r?|r[ft])$", re.IGNORECASE)
"""Prefix before the opening quote of an f-string or t-string"""

_RE_RAW_STRING_PREFIX = re.compile(r"(?<!\w)(?:[bft]?r|r[bft])$", re.IGNORECASE)
"""Prefix before the opening quote of a raw string"""

_RE_ALIAS_GETENV = re.compile(r"^(\w+)\.getenv$")
"""Static detection of `<alias>.getenv`

Group: (1) alias name"""

_RE_ATTRIBUTE_ACCESS = re.compile(r".*?(\w[\w\.]*)\.(\w*)$")
"""Attribute access at end of line: `expr.attr_prefix`

Groups: (1) base expression, (2) attribute prefix"""

_RE_ATTRIBUTE_POSITION = re.compile(r"\.\s*\w*$")
"""Cursor where only an attribute name can go, even if we can't resolve what it's on: `f().attr`"""

_RE_TRAILING_TOKEN = re.compile(r"\s*([^\s]*)$")
"""Trailing non-whitespace token (last word including special chars)

Group: (1) token"""

_RE_LEADING_PERCENT = re.compile(r"^(%*)")
"""Leading percent signs for magic commands

Group: (1) percent characters"""

_RE_NO_CALL_PARENS_CONTEXT = re.compile(r"^\s*(?:import\s|from\s|(?:async\s+)?def\s|class\s)")
"""Lines where Pyrefly does not add call parens: imports and def/class names"""

_RE_IMPORT_STATEMENT = re.compile(r"^\s*(?:from|import)\s[^;]*$")
"""Cursor in an import statement, where names from the session aren't useful"""

_RE_PARENTHESIZED_IMPORT = re.compile(
    r"^[ \t]*from\s[^\n(]*\simport\s*\((?:[\w\s,]|#.*\n)*\Z", re.MULTILINE
)
"""Source that ends in the parentheses of an import, which can span lines: `from x import (a, b`"""

_RE_ASSIGNMENT_AFTER = re.compile(r"^\s*(?:[-+*/%&|^@:]|//|\*\*|<<|>>)?=(?!=)")
"""Text after a name that makes it an assignment target or keyword argument name: `= 1`, `+= 1`, `:= 1`"""

_RE_TARGET_LIST_AFTER = re.compile(r"^\s*,[\w\s,.*]*=(?!=)")
"""Text after a name that makes it the first item of an assignment target list: `, y = 1, 2`"""

_RE_STORE_TARGET_BEFORE = re.compile(
    r"(?:^|[\s(\[{;])"
    r"(?:(?:del|global|nonlocal)\s+(?:[\w.]+\s*,\s*)*"
    r"|for\s+(?:\*?\w+\s*,\s*)*\*?"
    r"|as\s+"
    r"|lambda\s+(?:\**\w+\s*,\s*)*\**)$"
)
"""Text before a name that makes it a store target: `del`, `global`, `nonlocal`, `for`, `as`, lambda params"""

_RE_ANNOTATION_BEFORE = re.compile(r":\s*$")
"""Text before a name that makes it an annotation, which is loaded: `x: `"""

_ANY_POSITIONAL = -1
"""Sentinel for variadic positional parameters (e.g., polars `select(*exprs)`)."""

_ANY_KEYWORD = "**"
"""Sentinel for arbitrary keyword parameters (e.g., polars `select(**named_exprs)`)."""


@enum.unique
class _ColForm(enum.Enum):
    """Where column names go in an argument."""

    NAME = enum.auto()  # `"col"`
    NAMES = enum.auto()  # `"col"` or `["col1", "col2"]`
    KEYS = enum.auto()  # `{"col": ...}`
    FIRST_IN_TUPLE = enum.auto()  # `("col", ...)`


class _ColParam(NamedTuple):
    """Parameter that accepts column names in a DataFrame method."""

    name: str
    pos: int | None
    form: _ColForm = _ColForm.NAMES


class _StringContext(NamedTuple):
    """Cursor position inside a string literal."""

    quote_char: str  # opening quote (' or ")
    prefix: str  # text typed inside the string so far
    before_string: str  # text_before_cursor up to the opening quote


def _parse_string_context(
    text_before_cursor: str,
) -> _StringContext | None:
    """Return string-literal context if the cursor is inside one, else None."""
    match = _RE_STRING_LITERAL.search(text_before_cursor)
    if not match:
        return None
    return _StringContext(
        quote_char=match.group(1),
        prefix=match.group(2) or "",
        before_string=text_before_cursor[: match.start()],
    )


class _PartialKey(NamedTuple):
    """Dictionary key, column name, or similar that is being typed in a string."""

    text: str  # text typed so far
    quote: str  # opening quote (' or ")
    is_raw: bool  # whether the string has a prefix like `r`, so backslashes aren't escapes
    has_closing_quote: bool
    insert_range: types.Range  # text typed so far, in the client's units
    replace_range: types.Range  # that, plus the rest of the word after the cursor

    def with_closing_quote(self, key: str) -> str:
        """Add the closing quote to a key, unless there already is one."""
        return key if self.has_closing_quote else f"{key}{self.quote}"

    def complete(self, key: str) -> types.InsertReplaceEdit:
        """Return the edit that completes this to `key`.

        The range is explicit since the client would only replace the last word, like `total` in
        `net.total`.
        """
        escaped_key = key if self.is_raw else key.replace("\\", "\\\\")
        escaped_key = escaped_key.replace(self.quote, f"\\{self.quote}")
        return types.InsertReplaceEdit(
            new_text=self.with_closing_quote(escaped_key),
            insert=self.insert_range,
            replace=self.replace_range,
        )


def _get_partial_key(
    document: TextDocument,
    position: types.Position,
    *,
    text: str,
    quote: str,
    is_raw: bool,
    text_after_cursor: str,
) -> _PartialKey:
    """Return the key being typed at the client's `position`."""
    count_units = document.position_codec.client_num_units
    rest_of_word = _RE_LEADING_WORD.match(text_after_cursor)
    assert rest_of_word is not None
    start = types.Position(position.line, position.character - count_units(text))
    replace_end = types.Position(
        position.line, position.character + count_units(rest_of_word.group())
    )
    return _PartialKey(
        text=text,
        quote=quote,
        is_raw=is_raw,
        has_closing_quote=text_after_cursor[rest_of_word.end() :].lstrip().startswith(quote),
        insert_range=types.Range(start, position),
        replace_range=types.Range(start, replace_end),
    )


class _DocumentContext(NamedTuple):
    """Document and current line for a position-based request."""

    document: TextDocument
    line: str


def _get_document_line(
    server: PositronLanguageServer,
    params: types.CompletionParams | types.TextDocumentPositionParams | HelpTopicParams,
) -> _DocumentContext:
    """Extract the document and current line from a position request."""
    document = server.workspace.get_text_document(params.text_document.uri)
    lines = document.lines
    line_idx = params.position.line
    line = lines[line_idx] if lines and 0 <= line_idx < len(lines) else ""
    return _DocumentContext(document=document, line=line)


_PANDAS_AGG_PARAMS = [
    _ColParam("func", 0, _ColForm.KEYS),
    _ColParam(_ANY_KEYWORD, None, _ColForm.FIRST_IN_TUPLE),
]

_PANDAS_FORMAT_PARAMS = [
    _ColParam("columns", None),
    _ColParam("col_space", None, _ColForm.KEYS),
    _ColParam("formatters", None, _ColForm.KEYS),
]

_PANDAS_COLUMN_METHODS: dict[str, list[_ColParam]] = {
    "agg": _PANDAS_AGG_PARAMS,
    "aggregate": _PANDAS_AGG_PARAMS,
    "asof": [_ColParam("subset", 1)],
    "astype": [_ColParam("dtype", 0, _ColForm.KEYS)],
    "boxplot": [_ColParam("column", 0), _ColParam("by", 1)],
    "groupby": [_ColParam("by", 0)],
    "hist": [_ColParam("column", 0), _ColParam("by", 1)],
    "sort_values": [_ColParam("by", 0)],
    "drop": [_ColParam("labels", 0), _ColParam("columns", None)],
    "dropna": [_ColParam("subset", None)],
    "fillna": [_ColParam("value", 0, _ColForm.KEYS)],
    "isin": [_ColParam("values", 0, _ColForm.KEYS)],
    "set_index": [_ColParam("keys", 0)],
    "merge": [
        _ColParam("on", 2),
        _ColParam("left_on", 3),
        _ColParam("right_on", 4),
    ],
    "drop_duplicates": [_ColParam("subset", 0)],
    "duplicated": [_ColParam("subset", 0)],
    "pivot": [
        _ColParam("index", None),
        _ColParam("columns", None),
        _ColParam("values", None),
    ],
    "pivot_table": [
        _ColParam("values", 0),
        _ColParam("index", 1),
        _ColParam("columns", 2),
        _ColParam("aggfunc", 3, _ColForm.KEYS),
    ],
    "melt": [_ColParam("id_vars", 0), _ColParam("value_vars", 1)],
    "nlargest": [_ColParam("columns", 1)],
    "nsmallest": [_ColParam("columns", 1)],
    "explode": [_ColParam("column", 0)],
    "value_counts": [_ColParam("subset", 0)],
    "get": [_ColParam("key", 0)],
    "pop": [_ColParam("item", 0)],
    "join": [_ColParam("on", 1)],
    "reindex": [_ColParam("columns", None)],
    "rename": [
        # Not `mapper`, which renames row labels by default
        _ColParam("columns", None, _ColForm.KEYS),
    ],
    "replace": [_ColParam("to_replace", 0, _ColForm.KEYS)],
    "resample": [_ColParam("on", None)],
    "rolling": [_ColParam("on", None)],
    "round": [_ColParam("decimals", 0, _ColForm.KEYS)],
    "filter": [_ColParam("items", None)],
    "to_csv": [_ColParam("columns", None)],
    "to_excel": [_ColParam("columns", None)],
    "to_hdf": [_ColParam("data_columns", None)],
    "to_html": _PANDAS_FORMAT_PARAMS,
    "to_latex": [_ColParam("columns", None), _ColParam("formatters", None, _ColForm.KEYS)],
    "to_parquet": [_ColParam("partition_cols", None)],
    "to_records": [_ColParam("column_dtypes", 1, _ColForm.KEYS)],
    "to_sql": [_ColParam("dtype", None, _ColForm.KEYS)],
    "to_stata": [
        _ColParam("convert_dates", None, _ColForm.KEYS),
        _ColParam("variable_labels", None, _ColForm.KEYS),
        _ColParam("convert_strl", None),
        _ColParam("value_labels", None, _ColForm.KEYS),
    ],
    "to_string": _PANDAS_FORMAT_PARAMS,
    "to_xml": [_ColParam("attr_cols", None), _ColParam("elem_cols", None)],
    "transform": [_ColParam("func", 0, _ColForm.KEYS)],
}
"""Pandas DataFrame methods with arguments that contain column names."""

_POLARS_EXPR_PARAMS = [
    _ColParam("exprs", _ANY_POSITIONAL),
    _ColParam(_ANY_KEYWORD, None, _ColForm.NAME),
]

_POLARS_COLUMN_METHODS: dict[str, list[_ColParam]] = {
    "bottom_k": [_ColParam("by", None)],
    "cast": [_ColParam("dtypes", 0, _ColForm.KEYS)],
    "select": _POLARS_EXPR_PARAMS,
    "select_seq": _POLARS_EXPR_PARAMS,
    "group_by": [
        _ColParam("by", _ANY_POSITIONAL),
        _ColParam(_ANY_KEYWORD, None, _ColForm.NAME),
    ],
    "group_by_dynamic": [_ColParam("index_column", 0), _ColParam("group_by", None)],
    "sort": [_ColParam("by", _ANY_POSITIONAL)],
    "drop": [_ColParam("columns", _ANY_POSITIONAL)],
    "drop_nans": [_ColParam("subset", 0)],
    "drop_nulls": [_ColParam("subset", 0)],
    "join": [
        _ColParam("on", 1),
        _ColParam("left_on", None),
        _ColParam("right_on", None),
    ],
    "join_asof": [
        _ColParam("on", None),
        _ColParam("left_on", None),
        _ColParam("right_on", None),
        _ColParam("by", None),
        _ColParam("by_left", None),
        _ColParam("by_right", None),
    ],
    "map_columns": [_ColParam("column_names", 0)],
    "n_unique": [_ColParam("subset", 0)],
    "rename": [_ColParam("mapping", 0, _ColForm.KEYS)],
    "rolling": [_ColParam("index_column", 0), _ColParam("group_by", None)],
    "rows_by_key": [_ColParam("key", 0)],
    "to_dummies": [_ColParam("columns", 0)],
    "to_jax": [_ColParam("label", None), _ColParam("features", None)],
    "to_torch": [_ColParam("label", None), _ColParam("features", None)],
    "top_k": [_ColParam("by", None)],
    "unique": [_ColParam("subset", 0)],
    "unnest": [_ColParam("columns", _ANY_POSITIONAL)],
    "unstack": [_ColParam("columns", None)],
    "update": [
        _ColParam("on", 1),
        _ColParam("left_on", None),
        _ColParam("right_on", None),
    ],
    "upsample": [_ColParam("time_column", 0), _ColParam("group_by", None)],
    "explode": [_ColParam("columns", _ANY_POSITIONAL)],
    "unpivot": [_ColParam("on", 0), _ColParam("index", None)],
    "melt": [_ColParam("id_vars", 0), _ColParam("value_vars", 1)],
    "pivot": [
        _ColParam("on", 0),
        _ColParam("index", None),
        _ColParam("values", None),
    ],
    "partition_by": [_ColParam("by", _ANY_POSITIONAL)],
    "get_column": [_ColParam("name", 0)],
    "with_columns": _POLARS_EXPR_PARAMS,
    "with_columns_seq": _POLARS_EXPR_PARAMS,
    "write_excel": [
        _ColParam("column_formats", None, _ColForm.KEYS),
        _ColParam("column_widths", None, _ColForm.KEYS),
        _ColParam("hidden_columns", None),
    ],
    "write_parquet": [_ColParam("partition_by", None)],
    # Not `**constraints`, whose strings are values to compare with
    "filter": [_ColParam("predicates", _ANY_POSITIONAL)],
    "remove": [_ColParam("predicates", _ANY_POSITIONAL)],
}
"""Polars DataFrame/LazyFrame methods with arguments that contain column names."""


@enum.unique
class _MagicType(str, enum.Enum):
    cell = "cell"
    line = "line"


@attrs.define
class HelpTopicParams:
    """Parameters for the helpTopic request."""

    text_document: types.TextDocumentIdentifier = attrs.field()
    position: types.Position = attrs.field()


@attrs.define
class HelpTopicRequest:
    """A helpTopic request message."""

    id: int | str = attrs.field()
    params: HelpTopicParams = attrs.field()
    method: str = _HELP_TOPIC
    jsonrpc: str = attrs.field(default="2.0")


@attrs.define
class PositronInitializationOptions:
    """Positron-specific language server initialization options."""

    working_directory: str | None = attrs.field(default=None)


def _safe_resolve_expression(namespace: dict[str, Any], expr: str) -> Any | None:
    """
    Safely resolve an expression to an object from the namespace.

    This parses the expression as an AST and only allows safe node types:
    - Name: variable lookup from namespace
    - Attribute: getattr() access
    - Subscript with string/int literal: __getitem__() access

    Returns None if the expression is unsafe, invalid, or evaluation fails.
    """
    if not expr or not expr.strip():
        return None

    try:
        tree = ast.parse(expr, mode="eval")
    except SyntaxError:
        return None

    def resolve_node(node: ast.expr) -> Any:
        """Recursively resolve an AST node to its value."""
        if isinstance(node, ast.Name):
            # Variable lookup from namespace
            if node.id not in namespace:
                raise KeyError(node.id)
            return namespace[node.id]

        elif isinstance(node, ast.Attribute):
            # Attribute access: resolve base, then getattr
            base = resolve_node(node.value)
            return getattr(base, node.attr)

        elif isinstance(node, ast.Subscript):
            # Subscript access: only allow string/int literals
            base = resolve_node(node.value)
            key = node.slice

            if isinstance(key, ast.Constant) and isinstance(key.value, (str, int)):
                return base[key.value]
            # Reject computed subscripts like df[var]
            raise ValueError("Only string/int literal subscripts allowed")

        else:
            # Reject all other node types (Call, BinOp, etc.)
            raise ValueError(f"Unsafe node type: {type(node).__name__}")

    try:
        return resolve_node(tree.body)
    except Exception:
        return None


@lru_cache(maxsize=32)
def _parse_os_imports(source: str) -> MappingProxyType[str, str]:
    """
    Parse import statements to find os module imports.

    Returns a mapping of alias -> 'os' for any imports of the os module.
    Only supports `import os` and `import os as <alias>` forms.
    Does NOT support `from os import ...` (out of scope).

    Returns empty mapping if source is empty, invalid, or has no os imports.

    The return value is immutable (MappingProxyType) since results are cached.
    """
    if not source or not source.strip():
        return MappingProxyType({})

    imports: dict[str, str] = {}

    # First try parsing the whole source
    try:
        tree = ast.parse(source, mode="exec")
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name == "os":
                        key = alias.asname or "os"
                        imports[key] = "os"
        return MappingProxyType(imports)
    except SyntaxError:
        pass

    # If whole source fails to parse (e.g., incomplete code during typing),
    # try to extract and parse just the import statements
    # Split by common statement separators and try each part
    for part in _RE_STATEMENT_SPLIT.split(source):
        part = part.strip()
        if not part.startswith("import "):
            continue
        try:
            tree = ast.parse(part, mode="exec")
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    for alias in node.names:
                        if alias.name == "os":
                            key = alias.asname or "os"
                            imports[key] = "os"
        except SyntaxError:
            continue

    return MappingProxyType(imports)


def _get_expression_at_position(line: str, character: int) -> str:
    """
    Extract the expression at the given character position.

    This handles dotted expressions like `df.columns` or `os.path.join`.
    """
    if not line or character < 0 or character > len(line):
        return ""

    # Find start of expression (including dots)
    start = character
    while start > 0:
        c = line[start - 1]
        if c.isalnum() or c == "_" or c == ".":
            start -= 1
        else:
            break

    # Find end of word (not including dots since we're usually at end of expression)
    end = character
    while end < len(line) and (line[end].isalnum() or line[end] == "_"):
        end += 1

    return line[start:end]


class PositronLanguageServerProtocol(LanguageServerProtocol):
    """Custom protocol for the Positron language server."""

    def __init__(self, server: PositronLanguageServer, converter: cattrs.Converter):
        super().__init__(server, converter)

    @lru_cache  # noqa: B019
    def get_message_type(self, method: str) -> type | None:
        """Override to include custom Positron LSP messages."""
        if method == _HELP_TOPIC:
            return HelpTopicRequest
        return super().get_message_type(method)

    @lsp_method(types.INITIALIZE)
    def lsp_initialize(
        self, params: types.InitializeParams
    ) -> Generator[Any, Any, types.InitializeResult]:
        """Handle the initialize request."""
        server: PositronLanguageServer = self._server  # type: ignore[assignment]

        # Parse Positron-specific initialization options
        try:
            raw_opts = (params.initialization_options or {}).get("positron", {})
            init_opts = cattrs.structure(raw_opts, PositronInitializationOptions)
        except cattrs.BaseValidationError as error:
            msg = f"Invalid PositronInitializationOptions, using defaults: {cattrs.transform_error(error)}"
            server.window_show_message(
                types.ShowMessageParams(message=msg, type=types.MessageType.Error)
            )
            init_opts = PositronInitializationOptions()

        # Store the working directory (using params.root_path since workspace may not be initialized yet)
        server._working_directory = init_opts.working_directory or params.root_path  # noqa: SLF001

        completion = (
            params.capabilities.text_document and params.capabilities.text_document.completion
        )
        completion_item = completion and completion.completion_item
        server._snippet_support = bool(completion_item and completion_item.snippet_support)  # noqa: SLF001

        # Yield to parent implementation which handles workspace setup
        return (yield from super().lsp_initialize(params))

    @lsp_method(types.EXIT)
    def lsp_exit(self, *args) -> Generator[Any, Any, None]:
        """
        Handle the exit notification without calling sys.exit().

        The base pygls handler calls sys.exit(), which is correct for a standalone
        server process. Positron runs the server on a thread inside the kernel, so
        SystemExit would escape the connection callback and asyncio would log it as
        an unhandled exception. Instead, close the writer. The client connection
        then closes and `start_tcp` tears down the server.
        """
        # Call the user handler first, the same as the base handler.
        if (user_handler := self.fm.features.get(types.EXIT)) is not None:
            yield user_handler, args, None

        if self.writer is not None:
            self.writer.close()


class PositronLanguageServer(LanguageServer):
    """
    Positron Language Server for Python.

    Provides namespace-aware completions and Positron-specific LSP features.
    """

    # Narrows the base attribute; pygls builds it from the protocol_cls we pass in.
    protocol: PositronLanguageServerProtocol  # pyright: ignore[reportIncompatibleVariableOverride]

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)

        # Reference to the IPython shell for namespace access
        self.shell: PositronShell | None = None

        # LSP comm for frontend communication
        self._comm: BaseComm | None = None

        # Working directory
        self._working_directory: str | None = None

        # Server thread
        self._server_thread: threading.Thread | None = None
        self._stop_event: threading.Event | None = None

        # Event loop for the server thread
        self._loop: asyncio.AbstractEventLoop | None = None

        # Debug mode
        self._debug = False

        # Cache for magic completions
        self._magic_completions: dict[str, tuple] = {}

        # Client capabilities and settings that shape completion insert text
        self._snippet_support = False
        self._complete_function_parens = False

    def start_tcp(self, host: str, port: int = 0) -> None:
        """Start the TCP server. The default port of 0 lets the OS pick one."""
        # Create a new event loop for the LSP server thread
        self._loop = asyncio.new_event_loop()
        self._loop.set_debug(self._debug)
        asyncio.set_event_loop(self._loop)

        self._stop_event = stop_event = threading.Event()

        async def lsp_connection(
            reader: asyncio.StreamReader, writer: asyncio.StreamWriter
        ) -> None:
            """Handle an incoming LSP connection."""
            logger.debug("Connected to LSP client")
            self.protocol.set_writer(writer)  # type: ignore[attr-defined]
            try:
                await run_async(
                    stop_event=stop_event,
                    reader=reader,
                    protocol=self.protocol,
                    logger=logger,
                    error_handler=self.report_server_error,
                )
            finally:
                logger.debug("LSP connection closed")
                # Close this connection's transport so the server can detach it
                # and wait_closed() (awaited by serve_forever) can complete.
                writer.close()
                # Stop accepting connections so serve_forever() returns; the
                # thread's finally block performs the full teardown. Closing the
                # loop from here would fail because it is still running.
                self._stop_serving()

        async def start_server() -> None:
            self._server = await asyncio.start_server(lsp_connection, host, port)

            # Find the port we're listening on
            for socket in self._server.sockets:
                addr, bound_port = socket.getsockname()
                if addr == host:
                    logger.info("LSP server listening on %s:%d", host, bound_port)
                    break
            else:
                raise AssertionError("Unable to determine LSP server port")

            # Notify the frontend that the server is ready
            if self._comm is None:
                logger.warning("LSP comm not set, cannot send server_started message")
            else:
                logger.info("LSP server ready, sending server_started message")
                self._comm.send({"msg_type": "server_started", "content": {"port": bound_port}})

            # Serve until stopped
            async with self._server:
                await self._server.serve_forever()

        # Run the server
        try:
            self._loop.run_until_complete(start_server())
        except (KeyboardInterrupt, SystemExit):
            pass
        except asyncio.CancelledError:
            logger.debug("Server was cancelled")
        finally:
            self._shutdown_server()

    def start(self, lsp_host: str, shell: PositronShell, comm: BaseComm) -> None:
        """
        Start the LSP server.

        Parameters
        ----------
        lsp_host
            Host address to bind to
        shell
            Reference to the IPython shell for namespace access
        comm
            Comm for communicating with the frontend
        """
        self._comm = comm
        self.shell = shell

        # Reset shutdown flag if restarting
        self.protocol._shutdown = False  # noqa: SLF001

        # Stop any existing server thread
        existing_thread = self._server_thread
        if existing_thread is not None and existing_thread.is_alive():
            logger.warning("LSP server thread already exists, shutting it down")
            self.stop()
            existing_thread.join(timeout=5)
            if existing_thread.is_alive():
                logger.warning("LSP server thread did not exit after 5s, dropping it")

        # Start the server in a new thread
        logger.info("Starting LSP server thread")
        self._server_thread = threading.Thread(
            target=self.start_tcp,
            args=(lsp_host,),
            name="PositronLSPThread",
            daemon=True,  # Allow process to exit while thread is running
        )
        self._server_thread.start()

    def _shutdown_server(self) -> None:
        """Internal shutdown logic. Runs on the server thread once the loop is idle."""
        logger.info("Shutting down LSP server")

        if self._stop_event:
            self._stop_event.set()

        if self._thread_pool:
            self._thread_pool.shutdown()

        if self._server:
            self._server.close()

        if self._loop and not self._loop.is_closed():
            # Cancel and drain any pending tasks (e.g. serve_forever) before
            # closing the loop. Closing a loop while a coroutine is still
            # suspended makes Python throw GeneratorExit into it on garbage
            # collection, printing a spurious "coroutine ignored GeneratorExit"
            # RuntimeError to the Console.
            pending = asyncio.all_tasks(self._loop)
            for task in pending:
                task.cancel()
            if pending:
                self._loop.run_until_complete(asyncio.gather(*pending, return_exceptions=True))
            self._loop.run_until_complete(self._loop.shutdown_asyncgens())
            self._loop.close()

        self._server_thread = None

    def _stop_serving(self) -> None:
        """Close the asyncio server so serve_forever() returns.

        Must run on the server thread's event loop, either directly from a loop
        callback or scheduled via ``call_soon_threadsafe``.
        """
        if self._server is not None:
            self._server.close()

    def stop(self) -> None:
        """Stop the LSP server from another thread."""
        if self._stop_event is None:
            logger.warning("Cannot stop LSP server, it was not started")
            return
        self._stop_event.set()

        # Setting the threading.Event alone does not interrupt the running event
        # loop. Schedule the server to close on the loop thread so serve_forever()
        # returns and the thread exits cleanly instead of being orphaned with a
        # suspended coroutine.
        loop = self._loop
        if loop is not None and not loop.is_closed():
            with contextlib.suppress(RuntimeError):
                loop.call_soon_threadsafe(self._stop_serving)

    def set_debug(self, debug: bool) -> None:  # noqa: FBT001
        """Enable or disable debug mode."""
        self._debug = debug


def create_server() -> PositronLanguageServer:
    """Create and configure the Positron language server."""
    server = PositronLanguageServer(
        name="positron-lsp",
        version="0.1.0",
        protocol_cls=PositronLanguageServerProtocol,  # type: ignore[arg-type]
        text_document_sync_kind=types.TextDocumentSyncKind.Incremental,
        notebook_document_sync=types.NotebookDocumentSyncOptions(
            notebook_selector=[
                types.NotebookDocumentFilterWithCells(
                    notebook="jupyter-notebook",
                    cells=[types.NotebookCellLanguage(language="python")],
                )
            ]
        ),
    )

    _register_features(server)
    return server


def _register_features(server: PositronLanguageServer) -> None:
    """Register LSP features with the server."""

    # --- Configuration ---
    @server.feature(types.INITIALIZED)
    async def initialized(_params: types.InitializedParams) -> None:
        """Read client settings, and ask the client to report when they change."""
        dynamic_registration = _client_supports_did_change_configuration_registration(server)
        if dynamic_registration:
            try:
                await server.client_register_capability_async(
                    types.RegistrationParams(
                        registrations=[
                            types.Registration(
                                id="positron-did-change-configuration",
                                method=types.WORKSPACE_DID_CHANGE_CONFIGURATION,
                                register_options={"section": _ANALYSIS_CONFIG_SECTION},
                            )
                        ]
                    )
                )
            except Exception:
                logger.warning("Failed to register for configuration changes", exc_info=True)
        await _refresh_configuration(server)

    @server.feature(types.WORKSPACE_DID_CHANGE_CONFIGURATION)
    async def did_change_configuration(_params: types.DidChangeConfigurationParams) -> None:
        """Re-read client settings."""
        await _refresh_configuration(server)

    # --- Completion ---
    @server.feature(
        types.TEXT_DOCUMENT_COMPLETION,
        types.CompletionOptions(
            trigger_characters=[".", "'", '"', _LINE_MAGIC_PREFIX],
            resolve_provider=True,
        ),
    )
    def completion(params: types.CompletionParams) -> types.CompletionList | None:
        """Provide completions from the namespace and magics."""
        return _handle_completion(server, params)

    @server.feature(types.COMPLETION_ITEM_RESOLVE)
    def completion_item_resolve(params: types.CompletionItem) -> types.CompletionItem:
        """Resolve additional completion item details."""
        return _handle_completion_resolve(server, params)

    # --- Hover ---
    @server.feature(types.TEXT_DOCUMENT_HOVER)
    def hover(params: types.TextDocumentPositionParams) -> PositronHover | None:
        """Provide hover information."""
        return _handle_hover(server, params)

    # --- Signature Help ---
    @server.feature(
        types.TEXT_DOCUMENT_SIGNATURE_HELP,
        types.SignatureHelpOptions(trigger_characters=["(", ","]),
    )
    def signature_help(params: types.TextDocumentPositionParams) -> types.SignatureHelp | None:
        """Provide signature help."""
        return _handle_signature_help(server, params)

    # --- Help Topic ---
    @server.feature(_HELP_TOPIC)
    def help_topic(params: HelpTopicParams) -> ShowHelpTopicParams | None:
        """Return the help topic for the symbol at the cursor."""
        return _handle_help_topic(server, params)


def _client_supports_did_change_configuration_registration(server: PositronLanguageServer) -> bool:
    """Whether the client accepts dynamic registration for configuration changes."""
    workspace = server.client_capabilities.workspace
    did_change = workspace and workspace.did_change_configuration
    return bool(did_change and did_change.dynamic_registration)


async def _refresh_configuration(server: PositronLanguageServer) -> None:
    """Pull the settings this server uses from the client."""
    try:
        result = await server.workspace_configuration_async(
            types.ConfigurationParams(
                items=[types.ConfigurationItem(section=_ANALYSIS_CONFIG_SECTION)]
            )
        )
    except Exception:
        logger.warning("Failed to read %s settings", _ANALYSIS_CONFIG_SECTION, exc_info=True)
        return

    config = result[0] if result and isinstance(result[0], dict) else {}
    server._complete_function_parens = config.get("completeFunctionParens") is True  # noqa: SLF001


# --- Completion Handlers ---


def _set_completion_priority(items: list[types.CompletionItem]) -> None:
    """Set priority on positron-python completion items for deduplication.

    High for most items (win over static analysis), low for magic commands (lose to static analysis).
    """
    for item in items:
        is_magic = isinstance(item.label, str) and item.label.startswith(_LINE_MAGIC_PREFIX)
        priority = _PRIORITY_LOW if is_magic else _PRIORITY_HIGH
        if isinstance(item.data, dict):
            item.data["priority"] = priority
        else:
            item.data = {"priority": priority}


def _handle_completion(
    server: PositronLanguageServer, params: types.CompletionParams
) -> types.CompletionList | None:
    """Handle completion requests."""
    document, line = _get_document_line(server, params)
    trimmed_line = line.lstrip()
    source_before_line = "".join(document.lines[: params.position.line])

    # Don't complete comments or shell commands
    # A line in a multi-line string can start with the same characters, but it's neither of those
    if trimmed_line.startswith((_COMMENT_PREFIX, _SHELL_PREFIX)) and not _is_in_string_content(
        _open_contexts(source_before_line)
    ):
        return None

    items: list[types.CompletionItem] = []
    server._magic_completions.clear()  # noqa: SLF001

    # Get text before cursor for context
    # The client counts some characters, like emoji, as more than one unit
    character = document.position_from_client_units(params.position).character
    text_before_cursor = line[:character]
    text_after_cursor = line[character:]

    # Scan from the start of the document, since a string may have opened on an earlier line
    source_before_cursor = source_before_line + text_before_cursor
    open_contexts = _open_contexts(source_before_cursor)
    in_string_content = _is_in_string_content(open_contexts)

    # The string completions below assume that the last quote on the line opened the string
    if in_string_content and not _is_last_quote_opening(open_contexts, source_before_cursor):
        return None

    # Nothing can go right after a closing quote, but typing one triggers completions
    if not in_string_content and text_before_cursor.endswith(("'", '"')):
        return None

    in_open_string = _is_in_open_string(open_contexts)
    in_attribute_position = _RE_ATTRIBUTE_POSITION.search(text_before_cursor) is not None

    # Check for parameter completion first (e.g., inside a function call like "f(")
    if not in_string_content and not in_attribute_position:
        items.extend(_get_parameter_completions(server, open_contexts, source_before_cursor))

    argument = (
        _get_string_argument(open_contexts, source_before_cursor) if in_string_content else None
    )

    # Check for integer key access pattern (e.g., x[ or x[12)
    int_key_match = _RE_INT_KEY_ACCESS.search(text_before_cursor)
    if int_key_match and not in_string_content:
        items.extend(
            _get_int_key_completions(
                server,
                expr=int_key_match.group(1),
                prefix=int_key_match.group(2) or "",
            )
        )

    if in_string_content:
        # Check for keys, environment variables, and column names
        string_items = _get_string_argument_completions(
            server,
            open_contexts[-1],
            argument,
            source_before_cursor=source_before_cursor,
            text_after_cursor=text_after_cursor,
            document=document,
            position=params.position,
        )
        items.extend(string_items)

        # Check for path completions in other string literals, except in subscripts
        if not string_items and not (argument and argument.bracket == "["):
            path_items = _get_path_completions(
                server, text_before_cursor, text_after_cursor, params.position
            )
            if path_items:
                _set_completion_priority(path_items)
                return types.CompletionList(is_incomplete=False, items=path_items)
    elif not int_key_match:
        if in_attribute_position:
            items.extend(_get_attribute_completions(server, text_before_cursor))
        elif not in_open_string and trimmed_line.startswith(
            (_LINE_MAGIC_PREFIX, _CELL_MAGIC_PREFIX)
        ):
            # Magic command completion only
            pass  # Will add magics below
        elif not in_open_string and (
            _RE_IMPORT_STATEMENT.search(text_before_cursor)
            or _RE_PARENTHESIZED_IMPORT.search(source_before_cursor)
        ):
            # Only modules and their members are useful here, and static analysis offers those
            return None
        else:
            # Namespace completions - always include these so users can use positional arguments
            # When inside a function call, don't filter by prefix to allow any namespace item
            items.extend(
                _get_namespace_completions(
                    server,
                    text_before_cursor,
                    text_after_cursor,
                    filter_prefix=not _is_inside_parens(open_contexts),
                )
            )

    # Add magic completions if appropriate
    is_completing_attribute = "." in trimmed_line
    has_whitespace = " " in trimmed_line
    has_string = '"' in trimmed_line or "'" in trimmed_line
    if not (in_open_string or is_completing_attribute or has_whitespace or has_string):
        items.extend(_get_magic_completions(server, text_before_cursor))

    if items:
        _set_completion_priority(items)
    return types.CompletionList(is_incomplete=False, items=items) if items else None


def _get_parameter_completions(
    server: PositronLanguageServer, contexts: list[_OpenContext], source: str
) -> list[types.CompletionItem]:
    """Get parameter name completions when the cursor is at the start of a call's argument."""
    call = contexts[-1] if contexts else None
    if server.shell is None or not isinstance(call, _OpenBracket) or call.char != "(":
        return []

    # Only the start of an argument can be a parameter name
    partial_match = _RE_PARTIAL_ARGUMENT.fullmatch(source, call.item_starts[-1])
    if not partial_match:
        return []
    partial_prefix = partial_match.group(1)

    # Safely resolve the callable
    obj = _safe_resolve_expression(
        server.shell.user_ns, _get_accessed_expression(source, call) or ""
    )
    if obj is None or not callable(obj):
        return []

    # Find all keyword arguments already provided (param=value)
    already_provided = {
        match.group(1)
        for start in call.item_starts[:-1]
        if (match := _RE_KEYWORD_ARGUMENT.match(source, start))
    }

    items = []
    try:
        sig = inspect.signature(obj)
        for i, param in enumerate(sig.parameters.values()):
            # Skip *args and **kwargs style parameters
            if param.kind in (inspect.Parameter.VAR_POSITIONAL, inspect.Parameter.VAR_KEYWORD):
                continue

            # Skip parameters already provided
            if param.name in already_provided:
                continue

            # If there's a partial prefix, only include parameters that start with it
            if partial_prefix and not param.name.startswith(partial_prefix):
                continue

            # Create completion for parameter name with "="
            items.append(
                types.CompletionItem(
                    label=f"{param.name}=",
                    kind=types.CompletionItemKind.Variable,
                    # Use "0" prefix to sort before namespace completions (which use "a")
                    sort_text=f"0{i:03d}_{param.name}",
                    detail="parameter",
                )
            )
    except (ValueError, TypeError):
        # Can't get signature for this callable
        pass

    return items


def _get_namespace_completions(
    server: PositronLanguageServer,
    text_before_cursor: str,
    text_after_cursor: str = "",
    *,
    filter_prefix: bool = True,
) -> list[types.CompletionItem]:
    """Get completions from the shell's namespace.

    Args:
        server: The language server instance
        text_before_cursor: The text before the cursor position
        text_after_cursor: The text after the cursor position
        filter_prefix: If True, filter completions by the partial word being typed.
                      If False, return all namespace items (useful when inside function calls
                      where user might want to use items as positional arguments).
    """
    if server.shell is None:
        return []

    items = []
    # Get the partial word being typed
    match = _RE_TRAILING_WORD.search(text_before_cursor)
    assert match is not None
    prefix = match.group(1)

    add_call_parens = _should_add_call_parens(
        server, text_before_cursor
    ) and not _is_name_store_context(text_before_cursor[: match.start()], text_after_cursor)

    for name, obj in server.shell.user_ns.items():
        # Skip private names unless explicitly typing underscore
        if name.startswith("_") and not prefix.startswith("_"):
            continue
        # Filter by prefix if requested
        if filter_prefix and not name.startswith(prefix):
            continue

        kind = _get_completion_kind(obj)
        item = types.CompletionItem(
            label=name,
            kind=kind,
            sort_text=f"a{name}",  # Sort after parameter completions
            detail=type(obj).__name__,
        )
        if add_call_parens:
            _add_call_parens(server, item, obj)
        items.append(item)

    return items


def _should_add_call_parens(server: PositronLanguageServer, text_before_cursor: str) -> bool:
    """Whether routine completions should insert call parens at this position."""
    return server._complete_function_parens and not _RE_NO_CALL_PARENS_CONTEXT.match(  # noqa: SLF001
        text_before_cursor
    )


def _is_name_store_context(text_before_name: str, text_after_cursor: str) -> bool:
    """Whether a bare name at the cursor is stored (assigned, deleted, bound) rather than loaded.

    Pyrefly adds no call parens to names in store contexts or to keyword argument names,
    so this matches its rules for the common cases without a full parse.
    """
    text_after_name = _RE_LEADING_WORD.sub("", text_after_cursor, count=1)
    if _RE_ASSIGNMENT_AFTER.match(text_after_name):
        return not _RE_ANNOTATION_BEFORE.search(text_before_name)
    if _RE_TARGET_LIST_AFTER.match(text_after_name) and _find_enclosing_paren(text_before_name) < 0:
        return True
    return _RE_STORE_TARGET_BEFORE.search(text_before_name) is not None


def _add_call_parens(server: PositronLanguageServer, item: types.CompletionItem, obj: Any) -> None:
    """Make a routine's completion insert call parens, matching Pyrefly's insert text.

    Core deduplicates completions by insert text, so this must match what Pyrefly emits
    exactly. Pyrefly only adds parens to functions and methods, which is why this uses
    ``inspect.isroutine`` rather than ``callable`` (classes and callable instances are excluded).
    """
    if not inspect.isroutine(obj):
        return
    if server._snippet_support:  # noqa: SLF001
        item.insert_text = f"{item.label}($0)"
        item.insert_text_format = types.InsertTextFormat.Snippet
    else:
        item.insert_text = f"{item.label}()"
        item.insert_text_format = types.InsertTextFormat.PlainText


def _get_dict_key_completions(
    server: PositronLanguageServer,
    *,
    expr: str,
    partial_key: _PartialKey,
    document: TextDocument | None = None,
    exclude_dicts: bool = False,
) -> list[types.CompletionItem]:
    """Get dict key completions for dict-like objects (dict, DataFrame, Series, os.environ)."""
    if server.shell is None:
        return []

    # Safely resolve the expression
    obj = _safe_resolve_expression(server.shell.user_ns, expr)
    if obj is None:
        # Try static analysis fallback for os.environ
        if not exclude_dicts and document is not None:
            os_imports = _parse_os_imports(document.source)
            # Check if expr is "<alias>.environ" where alias maps to "os"
            match = _RE_ALIAS_ENVIRON.match(expr)
            if match and os_imports.get(match.group(1)) == "os":
                return _make_env_var_completions(partial_key)
        return []

    items = []
    keys: list[str] = []

    # Get keys based on the type of object.
    # Double-bracket access (df[["col"]]) only makes sense for DataFrames/Series,
    # not plain dicts or environ (which would raise TypeError on list keys).
    if isinstance(obj, dict):
        if not exclude_dicts:
            keys = [str(k) for k in obj if isinstance(k, str)]
    elif _is_environ_like(obj):
        if not exclude_dicts:
            return _make_env_var_completions(partial_key)
    elif _is_dataframe_like(obj):
        # pandas/polars DataFrame - only string columns for string key access
        with contextlib.suppress(Exception):
            keys = [str(k) for k in obj.columns if isinstance(k, str)]
    elif _is_series_like(obj):
        # pandas Series with string index
        with contextlib.suppress(Exception):
            keys = [str(k) for k in obj.index if isinstance(k, str)]

    # Filter by prefix and create completion items
    for key in keys:
        if not key.startswith(partial_key.text):
            continue
        # Defer detail computation to completionItem/resolve for performance
        items.append(
            types.CompletionItem(
                label=partial_key.with_closing_quote(key),
                kind=types.CompletionItemKind.Field,
                sort_text=f"a{key}",
                text_edit=partial_key.complete(key),
                data={"type": "dict_key", "expr": expr, "key": key},
            )
        )

    return items


def _get_int_key_completions(
    server: PositronLanguageServer,
    *,
    expr: str,
    prefix: str,
) -> list[types.CompletionItem]:
    """Get integer key completions for dict-like objects.

    Handles dict with int keys, DataFrame with int columns, pandas
    Series with int index, and polars Series (positional index).
    """
    if server.shell is None:
        return []

    obj = _safe_resolve_expression(server.shell.user_ns, expr)
    if obj is None:
        return []

    int_keys: list[int] = []

    with contextlib.suppress(Exception):
        if isinstance(obj, dict):
            int_keys = [k for k in obj if isinstance(k, int) and not isinstance(k, bool)]
        elif _is_dataframe_like(obj):
            int_keys = [k for k in obj.columns if isinstance(k, int)]
        elif _is_series_like(obj):
            module = type(obj).__module__
            if "polars" in module:
                int_keys = list(range(len(obj)))
            else:
                int_keys = [k for k in obj.index if isinstance(k, int)]

    items: list[types.CompletionItem] = []
    for key in int_keys:
        label = str(key)
        if not label.startswith(prefix):
            continue
        items.append(
            types.CompletionItem(
                label=label,
                kind=types.CompletionItemKind.Field,
                sort_text=f"a{label}",
                insert_text=label,
                data={"type": "int_key", "expr": expr, "key": key},
            )
        )

    return items


def _get_dict_value_detail(
    obj: Any, key: str | int
) -> tuple[str | None, types.MarkupContent | None]:
    """Get the detail string and documentation for a dict-like key's value.

    Args:
        obj: The dict-like object (dict, DataFrame, Series)
        key: The key to look up

    Returns:
        A tuple of (detail, documentation) for the value
    """
    with contextlib.suppress(Exception):
        if isinstance(obj, dict):
            value = obj.get(key)
            if value is not None:
                return type(value).__name__, None
        elif _is_dataframe_like(obj):
            # DataFrame column is a Series - show dtype (length) + repr preview
            column = obj[key]
            detail = _get_series_detail(column)
            preview = _get_series_repr_preview(column)
            documentation = (
                types.MarkupContent(
                    kind=types.MarkupKind.Markdown,
                    value=f"```\n{preview}\n```",
                )
                if preview
                else None
            )
            return detail, documentation
        elif _is_series_like(obj):
            value = obj[key]
            return type(value).__name__, None
    return None, None


def _is_environ_like(obj: Any) -> bool:
    """Check if object is os.environ or similar."""
    type_name = type(obj).__name__
    return type_name == "_Environ" or (
        hasattr(obj, "keys") and hasattr(obj, "__getitem__") and type_name.startswith("_Environ")
    )


def _make_env_var_completions(partial_key: _PartialKey) -> list[types.CompletionItem]:
    """Create completion items for environment variables matching the partial key."""
    items = []
    for key in os.environ:
        if not key.startswith(partial_key.text):
            continue
        items.append(
            types.CompletionItem(
                label=partial_key.with_closing_quote(key),
                kind=types.CompletionItemKind.Field,
                sort_text=f"a{key}",
                text_edit=partial_key.complete(key),
            )
        )
    return items


# --- Path Completion Helpers ---


def _get_path_completion_base_dir(server: PositronLanguageServer) -> Path:
    """Get the base directory for path completions.

    Priority:
    1. server._working_directory (notebook parent or custom workspace)
    2. server.workspace.root_path (project root)
    3. User's home directory (fallback)
    """
    # Priority 1: Working directory (notebook context)
    if server._working_directory:  # noqa: SLF001
        try:
            return Path(server._working_directory)  # noqa: SLF001
        except (ValueError, TypeError):
            pass

    # Priority 2: Workspace root path
    if server.workspace and server.workspace.root_path:
        try:
            return Path(server.workspace.root_path)
        except (ValueError, TypeError):
            pass

    # Priority 3: User's home directory
    return Path.home()


def _parse_partial_path(partial_path: str) -> tuple[str, str]:
    """Parse a partial path into directory and filename components.

    Examples:
        "" → ("", "")
        "my" → ("", "my")
        "dir/" → ("dir/", "")
        "dir/file" → ("dir/", "file")

    Returns:
        Tuple of (directory_part, filename_prefix)
    """
    if not partial_path:
        return ("", "")

    # Normalize path separators to os.sep for processing
    normalized = partial_path.replace("/", os.sep)

    # Check if path ends with separator (completing in a directory)
    if normalized.endswith(os.sep):
        return (partial_path, "")

    # Split into directory and filename
    directory, filename = os.path.split(normalized)

    # Add trailing separator to directory if non-empty
    if directory:
        # Keep original separators in the directory part
        dir_end = len(partial_path) - len(filename)
        directory = partial_path[:dir_end]

    return (directory, filename)


def _scan_directory_for_completions(
    base_dir: Path,
    relative_dir: str,
    filename_prefix: str,
) -> list[tuple[str, bool]]:
    """Scan a directory for matching filesystem entries.

    Args:
        base_dir: Base directory path
        relative_dir: Relative directory from base (e.g., "subdir/")
        filename_prefix: Prefix to filter results (e.g., "my")

    Returns:
        List of (name, is_directory) tuples for matching entries, sorted
        with directories first, then files, alphabetically within each group.
    """
    try:
        # Construct target directory
        if relative_dir:
            # Normalize separators and strip trailing separator
            normalized_dir = relative_dir.replace("/", os.sep).rstrip(os.sep)
            target_dir = base_dir / normalized_dir
        else:
            target_dir = base_dir

        # Check if directory exists and is readable
        if not target_dir.exists() or not target_dir.is_dir():
            return []

        results = []

        # List directory contents
        for entry in target_dir.iterdir():
            entry_name = entry.name

            # Skip hidden files unless prefix starts with "."
            if entry_name.startswith(".") and not filename_prefix.startswith("."):
                continue

            # Filter by prefix (case-sensitive on Unix, case-insensitive on Windows)
            if os.name == "nt":
                if not entry_name.lower().startswith(filename_prefix.lower()):
                    continue
            else:
                if not entry_name.startswith(filename_prefix):
                    continue

            # Add to results
            is_directory = entry.is_dir()
            results.append((entry_name, is_directory))

        # Sort: directories first, then files, alphabetically within each group
        results.sort(key=lambda x: (not x[1], x[0].lower()))

        return results

    except (OSError, PermissionError):
        return []


def _get_path_completions(
    server: PositronLanguageServer,
    text_before_cursor: str,
    text_after_cursor: str,
    position: types.Position,
) -> list[types.CompletionItem]:
    """Get filesystem path completions for string literals.

    Provides incremental completions for paths, completing one segment at a time.
    Directories get trailing slashes, files get auto-closed quotes.

    Args:
        server: The language server instance
        text_before_cursor: Text before cursor position
        text_after_cursor: Text after cursor position
        position: Cursor position for text edit range

    Returns:
        List of completion items for matching filesystem paths
    """
    # Detect if cursor is inside a string literal
    sc = _parse_string_context(text_before_cursor)
    if sc is None:
        return []

    partial_path = sc.prefix
    has_closing_quote = text_after_cursor.lstrip().startswith(sc.quote_char)

    # Get base directory
    base_dir = _get_path_completion_base_dir(server)

    # Parse partial path into directory and filename prefix
    directory_part, filename_prefix = _parse_partial_path(partial_path)

    # Scan directory for matches
    entries = _scan_directory_for_completions(base_dir, directory_part, filename_prefix)
    if not entries:
        return []

    # Create completion items
    items = []
    completion_range = types.Range(position, position)

    for entry_name, is_directory in entries:
        # Calculate what text to insert (incremental completion)
        # Remove the prefix that user has already typed
        remaining = entry_name[len(filename_prefix) :]

        if is_directory:
            # Directories get trailing separator
            completion_text = remaining + "/"
        else:
            # Files: auto-close quote if needed
            completion_text = remaining if has_closing_quote else remaining + sc.quote_char

        # Use InsertReplaceEdit as expected by tests
        text_edit = types.InsertReplaceEdit(
            new_text=completion_text,
            insert=completion_range,
            replace=completion_range,
        )

        kind = types.CompletionItemKind.Folder if is_directory else types.CompletionItemKind.File

        items.append(
            types.CompletionItem(
                label=entry_name,
                kind=kind,
                sort_text=f"0{entry_name}",  # Sort before namespace completions
                text_edit=text_edit,
            )
        )

    return items


def _is_getenv_key(
    server: PositronLanguageServer, argument: _Argument, document: TextDocument
) -> bool:
    """Check if an argument is the key of an `os.getenv()` call, and not the default."""
    if server.shell is None or argument.bracket != "(" or argument.containers:
        return False
    if not argument.expr.endswith("getenv"):
        return False
    if argument.keyword != "key" and (argument.keyword is not None or argument.position > 0):
        return False

    # Verify it's actually os.getenv (from namespace or static import analysis)
    if _safe_resolve_expression(server.shell.user_ns, argument.expr) is os.getenv:
        return True
    match = _RE_ALIAS_GETENV.match(argument.expr)
    return match is not None and _parse_os_imports(document.source).get(match.group(1)) == "os"


def _get_string_argument_completions(
    server: PositronLanguageServer,
    string: _OpenContext,
    argument: _Argument | None,
    *,
    source_before_cursor: str,
    text_after_cursor: str,
    document: TextDocument,
    position: types.Position,
) -> list[types.CompletionItem]:
    """Get completions for a string based on the call or subscript that it's in."""
    if argument is None or not isinstance(string, _OpenString):
        return []

    text = source_before_cursor[string.start :]
    # A backslash can continue the string from an earlier line, but an edit can't span lines
    if "\n" in text:
        return []

    text_before_quote = source_before_cursor[: string.start - len(string.quote)]
    partial_key = _get_partial_key(
        document,
        position,
        text=text,
        quote=string.quote,
        is_raw=_RE_RAW_STRING_PREFIX.search(text_before_quote[-3:]) is not None,
        text_after_cursor=text_after_cursor,
    )

    # Subscripts, e.g. `x["` or `df[["a", "`
    if argument.bracket == "[" and argument.position == 0:
        containers = [container.char for container in argument.containers]
        if argument.is_slice_stop or containers not in ([], ["["]):
            return []
        return _get_dict_key_completions(
            server,
            expr=argument.expr,
            partial_key=partial_key,
            document=document,
            exclude_dicts=bool(containers),
        )

    if _is_getenv_key(server, argument, document):
        return _make_env_var_completions(partial_key)

    obj = _get_column_argument_dataframe(server, argument)
    if obj is None:
        return []
    return _make_column_completions(obj, partial_key)


def _find_enclosing_paren(text: str) -> int:
    """Find position of the opening parenthesis for the enclosing function call."""
    depth = 0
    for i in range(len(text) - 1, -1, -1):
        c = text[i]
        if c == ")":
            depth += 1
        elif c == "(":
            if depth == 0:
                return i
            depth -= 1
    return -1


def _count_arg_commas(args_text: str) -> int:
    """Count commas in function arguments, ignoring those inside strings or nested parens."""
    count = 0
    in_string = False
    string_char = ""
    depth = 0
    for c in args_text:
        if in_string:
            if c == string_char:
                in_string = False
        elif c in "\"'":
            in_string = True
            string_char = c
        elif c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
        elif c == "," and depth == 0:
            count += 1
    return count


class _OpenString(NamedTuple):
    """String literal that is still open at some point in the source."""

    quote: str  # full opening quote, e.g. `'` or `'''`
    is_format: bool  # f-string or t-string, which can hold code in braces
    start: int  # position of the string's first character, after the opening quote


class _OpenBracket(NamedTuple):
    """Bracket in code that is still open at some point in the source."""

    char: str  # `(`, `[`, or `{`
    start: int  # position of the bracket
    item_starts: list[int]  # where each comma-separated item starts, up to the current one


class _Nesting(enum.Enum):
    """Part of an f-string replacement field that is still open at some point in the source."""

    FIELD = enum.auto()  # expression in a replacement field, e.g. after `f"{`
    FORMAT_SPEC = enum.auto()  # text after the field's colon, e.g. after `f"{x:`


_OpenContext = _OpenString | _OpenBracket | _Nesting

_CLOSING_BRACKETS = {"(": ")", "[": "]", "{": "}"}


def _scan_string_char(text: str, pos: int, string: _OpenString, stack: list[_OpenContext]) -> int:
    """Handle a delimiter at `pos` in string content. Returns the next position to scan."""
    if text.startswith(string.quote, pos):
        stack.pop()
        return pos + len(string.quote)
    if string.is_format and text[pos] == "{":
        if text.startswith("{{", pos):
            return pos + 2
        stack.append(_Nesting.FIELD)
    return pos + 1


def _scan_format_spec_char(text: str, pos: int, stack: list[_OpenContext]) -> int:
    """Handle a delimiter at `pos` in a format spec. Returns the next position to scan."""
    # Format specs can be nested, like `f"{x:{width:03}}"`, so the string can be further down
    for i in range(len(stack) - 1, -1, -1):
        context = stack[i]
        if isinstance(context, _OpenString):
            if text.startswith(context.quote, pos):
                del stack[i:]
                return pos + len(context.quote)
            break
    if text[pos] == "{":
        stack.append(_Nesting.FIELD)
    elif text[pos] == "}":
        stack.pop()
    return pos + 1


def _scan_code_char(text: str, pos: int, stack: list[_OpenContext]) -> int:
    """Handle a delimiter at `pos` in code. Returns the next position to scan."""
    char = text[pos]
    if char in "\"'":
        quote = char * 3 if text.startswith(char * 3, pos) else char
        # A prefix has at most two characters, plus one to check that it isn't part of a longer name
        is_format = _RE_FORMAT_STRING_PREFIX.search(text[max(0, pos - 3) : pos]) is not None
        start = pos + len(quote)
        if len(quote) == 3 and _close_enclosing_string(quote, stack):
            return start
        stack.append(_OpenString(quote, is_format, start))
        return start
    if char == "#" and not _is_in_open_string(stack):
        line_end = text.find("\n", pos)
        return len(text) if line_end < 0 else line_end
    context = stack[-1] if stack else None
    if char in "([{":
        stack.append(_OpenBracket(char, pos, [pos + 1]))
    elif char in ")]}":
        _close_bracket(char, stack)
    elif char == "," and isinstance(context, _OpenBracket):
        context.item_starts.append(pos + 1)
    elif char == ":" and context is _Nesting.FIELD:
        stack[-1] = _Nesting.FORMAT_SPEC
    return pos + 1


def _close_enclosing_string(quote: str, stack: list[_OpenContext]) -> bool:
    """Close the f-string that opened with `quote`, if one of its fields is still open.

    Python 3.12+ allows the same quotes in a field, but with triple quotes, it's much more likely
    that the field is half-typed, like in `f'''{x'''`. Reading them as a new string would swap
    code and string text in the rest of the document.
    """
    for i, context in enumerate(stack):
        if isinstance(context, _OpenString) and context.quote == quote:
            del stack[i:]
            return True
    return False


def _close_bracket(char: str, stack: list[_OpenContext]) -> None:
    """Close the bracket or replacement field that `char` ends, and any unclosed brackets in it.

    A closing bracket that doesn't match anything is ignored.
    """
    for i in range(len(stack) - 1, -1, -1):
        context = stack[i]
        if isinstance(context, _OpenBracket):
            if _CLOSING_BRACKETS[context.char] == char:
                del stack[i:]
                return
        else:
            if context is _Nesting.FIELD and char == "}":
                del stack[i:]
            return


def _close_single_line_strings(stack: list[_OpenContext]) -> None:
    """Drop unterminated single-line strings at a newline, so they don't affect later lines.

    This also drops f-strings with a line break in a replacement field, which Python 3.12+ allows,
    since they look the same as a half-typed f-string.
    """
    for i, context in enumerate(stack):
        if isinstance(context, _OpenString) and len(context.quote) == 1:
            del stack[i:]
            return


def _open_contexts(text: str) -> list[_OpenContext]:
    """Return the strings, replacement fields, and brackets still open at the end of `text`.

    They're ordered outermost first.
    """
    stack: list[_OpenContext] = []
    pos = 0
    while match := _RE_STRING_SCAN.search(text, pos):
        pos = match.start()
        context = stack[-1] if stack else None
        if text[pos] == "\\":
            pos = match.end()
        elif text[pos] == "\n":
            _close_single_line_strings(stack)
            pos += 1
        elif isinstance(context, _OpenString):
            pos = _scan_string_char(text, pos, context, stack)
        elif context is _Nesting.FORMAT_SPEC:
            pos = _scan_format_spec_char(text, pos, stack)
        else:
            pos = _scan_code_char(text, pos, stack)
    return stack


def _is_in_open_string(contexts: list[_OpenContext]) -> bool:
    """Check if cursor is in a string literal, including in an f-string expression."""
    return any(isinstance(context, _OpenString) for context in contexts)


def _is_inside_parens(contexts: list[_OpenContext]) -> bool:
    """Check if cursor is anywhere inside parentheses, like those of a call."""
    return any(isinstance(context, _OpenBracket) and context.char == "(" for context in contexts)


def _is_in_string_content(contexts: list[_OpenContext]) -> bool:
    """Check if cursor is in the text of a string literal, not in an f-string expression."""
    if not contexts:
        return False
    return isinstance(contexts[-1], _OpenString) or contexts[-1] is _Nesting.FORMAT_SPEC


def _is_last_quote_opening(contexts: list[_OpenContext], source: str) -> bool:
    """Check if the last quote in `source` is the one that opened the string the cursor is in.

    That excludes triple-quoted strings, like docstrings, and text after another quote, like in
    `"don't`, `"say \\"`, or `"df['`.
    """
    context = contexts[-1]
    if not isinstance(context, _OpenString) or len(context.quote) > 1:
        return False
    return not any(quote in source[context.start :] for quote in "\"'")


class _Argument(NamedTuple):
    """Place in a call or subscript where a value starts."""

    bracket: str  # `(` for a call, `[` for a subscript
    expr: str  # what is called or subscripted, e.g. `df.groupby`
    position: int  # number of arguments before this one
    keyword: str | None  # keyword argument name
    is_slice_stop: bool  # whether the value is the stop of a slice, e.g. `"b"` in `["a":"b"]`
    containers: list[_OpenBracket]  # list, tuple, dict, or set the value is in, innermost first


def _get_accessed_expression(source: str, bracket: _OpenBracket) -> str | None:
    """Return the expression that a bracket calls or subscripts.

    Returns None if the bracket starts a list, dict, set, or tuple, or groups an expression. If it
    follows something other than a dotted name, like in `f()["key"]`, the result can't be resolved.
    """
    if bracket.char == "{":
        return None
    line_start = source.rfind("\n", 0, bracket.start) + 1
    text = source[line_start : bracket.start].rstrip()
    match = _RE_DOTTED_IDENTIFIER.search(text)
    if match:
        return None if keyword.iskeyword(match.group(1)) else match.group(1)
    return "" if text.endswith((")", "]", "}", "'", '"')) else None


def _get_string_argument(contexts: list[_OpenContext], source: str) -> _Argument | None:
    """Return the call or subscript argument that the open string is in.

    The string can be the whole argument, or an item or key in a list, tuple, dict, or set. Returns
    None if it's anything else, like a dict value or an operand.
    """
    string = contexts[-1]
    if not isinstance(string, _OpenString):
        return None
    value_start = string.start - len(string.quote)
    containers: list[_OpenBracket] = []
    for bracket in reversed(contexts[:-1]):
        if not isinstance(bracket, _OpenBracket):
            return None
        expr = _get_accessed_expression(source, bracket)
        item_span = (bracket.item_starts[-1], value_start)
        match = _RE_ITEM_START.fullmatch(source, *item_span)
        is_slice_stop = (
            bracket.char == "["
            and expr is not None
            and not containers
            and _RE_SLICE_STOP_START.fullmatch(source, *item_span) is not None
        )
        if not match and not is_slice_stop:
            return None
        if expr is not None:
            return _Argument(
                bracket=bracket.char,
                expr=expr,
                position=len(bracket.item_starts) - 1,
                keyword=match["keyword"] if match else None,
                is_slice_stop=is_slice_stop,
                containers=containers,
            )
        containers.append(bracket)
        value_start = bracket.start
    return None


def _is_series_like(obj: Any) -> bool:
    """Check if object is a pandas/polars Series."""
    type_name = type(obj).__name__
    module = type(obj).__module__
    return type_name == "Series" and ("pandas" in module or "polars" in module)


def _get_attribute_completions(
    server: PositronLanguageServer, text_before_cursor: str
) -> list[types.CompletionItem]:
    """Get attribute completions for an object."""
    if server.shell is None:
        return []

    # Extract the expression before the last dot
    match = _RE_ATTRIBUTE_ACCESS.match(text_before_cursor)
    if not match:
        return []

    expr, attr_prefix = match.groups()

    # Safely resolve the expression
    obj = _safe_resolve_expression(server.shell.user_ns, expr)
    if obj is None:
        return []

    items = []

    # Special handling for DataFrame column access
    if _is_dataframe_like(obj):
        items.extend(_get_dataframe_column_completions(obj, attr_prefix))

    # Get regular attributes
    try:
        attrs = dir(obj)
    except Exception:
        attrs = []

    add_call_parens = _should_add_call_parens(server, text_before_cursor)

    for name in attrs:
        # Skip private/dunder unless typing underscore
        if name.startswith("_") and not attr_prefix.startswith("_"):
            continue
        if not name.startswith(attr_prefix):
            continue

        try:
            attr = getattr(obj, name)
            kind = _get_completion_kind(attr)
            detail = type(attr).__name__
        except Exception:
            attr = None
            kind = types.CompletionItemKind.Property
            detail = None

        item = types.CompletionItem(
            label=name,
            kind=kind,
            sort_text=f"a{name}",
            detail=detail,
        )
        if add_call_parens:
            _add_call_parens(server, item, attr)
        items.append(item)

    return items


def _is_dataframe_like(obj: Any) -> bool:
    """Check if object is a DataFrame (without importing pandas)."""
    type_name = type(obj).__name__
    module = type(obj).__module__
    return (type_name == "DataFrame" and "pandas" in module) or (
        type_name in ("DataFrame", "LazyFrame") and "polars" in module
    )


def _get_dataframe_column_completions(obj: Any, prefix: str) -> list[types.CompletionItem]:
    """Get column name completions for DataFrame objects."""
    items = []

    try:
        columns = list(obj.columns) if hasattr(obj, "columns") else []

        for col in columns:
            if col is None:
                continue
            col_str = str(col)
            if not col_str.startswith(prefix):
                continue
            items.append(
                types.CompletionItem(
                    label=col_str,
                    kind=types.CompletionItemKind.Field,
                    sort_text=f"0{col_str}",  # Sort columns first
                    detail="column",
                )
            )
    except Exception:
        pass

    return items


def _dataframe_library(obj: Any) -> str | None:
    """Return 'pandas' or 'polars' based on the object's module, or None."""
    module = type(obj).__module__
    if "pandas" in module:
        return "pandas"
    if "polars" in module:
        return "polars"
    return None


def _col_param_matches(param: _ColParam, argument: _Argument) -> bool:
    """Check if a string in a method call's argument is a column name for this parameter."""
    if argument.keyword is None:
        if param.pos not in (argument.position, _ANY_POSITIONAL):
            return False
    elif param.name not in (argument.keyword, _ANY_KEYWORD):
        return False

    if not argument.containers:
        return param.form in (_ColForm.NAME, _ColForm.NAMES)
    if len(argument.containers) > 1:
        return False
    container = argument.containers[0]
    if param.form is _ColForm.NAMES:
        return container.char in "[("
    if param.form is _ColForm.KEYS:
        return container.char == "{"
    if param.form is _ColForm.FIRST_IN_TUPLE:
        return container.char == "(" and len(container.item_starts) == 1
    return False


def _is_indexer_column(indexer: str, argument: _Argument) -> bool:
    """Check if a string in a pandas `.loc` or `.at` subscript is in the column position."""
    if indexer not in ("loc", "at") or argument.position != 1:
        return False
    containers = [container.char for container in argument.containers]
    if indexer == "at":
        # Only takes a single column
        return not containers and not argument.is_slice_stop
    return containers in ([], ["["])


def _make_column_completions(obj: Any, partial_key: _PartialKey) -> list[types.CompletionItem]:
    """Create column name completion items for a DataFrame."""
    items: list[types.CompletionItem] = []
    try:
        # Polars LazyFrame: use collect_schema().names() to avoid PerformanceWarning
        if hasattr(obj, "collect_schema"):
            columns = obj.collect_schema().names()
        else:
            columns = list(obj.columns)
    except Exception:
        return []

    for col in columns:
        # Other types of names, like integers, don't match a string
        if not isinstance(col, str) or not col.startswith(partial_key.text):
            continue
        items.append(
            types.CompletionItem(
                label=col,
                kind=types.CompletionItemKind.Field,
                sort_text=f"0{col}",
                detail="column",
                text_edit=partial_key.complete(col),
            )
        )
    return items


def _get_column_argument_dataframe(
    server: PositronLanguageServer, argument: _Argument
) -> Any | None:
    """Return the DataFrame whose column names go in this argument, if any.

    Handles method calls, like `df.groupby("col")`, and indexers, like `df.loc[:, "col"]`.
    """
    receiver_expr, _, name = argument.expr.rpartition(".")
    if server.shell is None or not receiver_expr:
        return None

    obj = _safe_resolve_expression(server.shell.user_ns, receiver_expr)
    if obj is None or not _is_dataframe_like(obj):
        return None

    is_pandas = _dataframe_library(obj) == "pandas"
    if argument.bracket == "[":
        return obj if is_pandas and _is_indexer_column(name, argument) else None

    methods = _PANDAS_COLUMN_METHODS if is_pandas else _POLARS_COLUMN_METHODS
    params = methods.get(name, [])
    return obj if any(_col_param_matches(param, argument) for param in params) else None


def _get_magic_completions(
    server: PositronLanguageServer, text_before_cursor: str
) -> list[types.CompletionItem]:
    """Get magic command completions."""
    if server.shell is None:
        return []

    items = []
    trimmed = text_before_cursor.lstrip()

    try:
        magic_commands = server.shell.magics_manager.lsmagic()
    except Exception:
        return []

    # Cell magics
    for name, func in magic_commands.get("cell", {}).items():
        item = _create_magic_completion_item(server, name, _MagicType.cell, trimmed, func)
        items.append(item)

    # Line magics (unless completing explicit cell magic)
    if not trimmed.startswith(_CELL_MAGIC_PREFIX):
        for name, func in magic_commands.get("line", {}).items():
            item = _create_magic_completion_item(server, name, _MagicType.line, trimmed, func)
            items.append(item)

    return items


def _create_magic_completion_item(
    server: PositronLanguageServer,
    name: str,
    magic_type: _MagicType,
    chars_before_cursor: str,
    func: Callable,
) -> types.CompletionItem:
    """Create a completion item for a magic command."""
    prefix = _CELL_MAGIC_PREFIX if magic_type == _MagicType.cell else _LINE_MAGIC_PREFIX

    # Determine insert_text - handle existing '%' characters
    match = _RE_TRAILING_TOKEN.search(chars_before_cursor)
    assert match is not None
    text = match.group(1)

    match2 = _RE_LEADING_PERCENT.match(text)
    assert match2 is not None
    count = len(match2.group(1))
    pad_count = max(0, len(prefix) - count)
    insert_text = prefix[0] * pad_count + name

    label = prefix + name

    # Cache for resolution
    server._magic_completions[label] = (f"{magic_type.value} magic {name}", func.__doc__)  # noqa: SLF001

    return types.CompletionItem(
        label=label,
        filter_text=name,
        kind=types.CompletionItemKind.Function,
        sort_text=f"z{name}",  # Sort after regular completions
        insert_text=insert_text,
        insert_text_format=types.InsertTextFormat.PlainText,
    )


def _get_completion_kind(obj: Any) -> types.CompletionItemKind:
    """Determine the completion kind for an object."""
    if callable(obj):
        if inspect.isclass(obj):
            return types.CompletionItemKind.Class
        else:
            return types.CompletionItemKind.Function
    elif inspect.ismodule(obj):
        return types.CompletionItemKind.Module
    else:
        return types.CompletionItemKind.Variable


def _handle_completion_resolve(
    server: PositronLanguageServer, params: types.CompletionItem
) -> types.CompletionItem:
    """Resolve additional details for a completion item."""
    # Check magic completions cache
    magic = server._magic_completions.get(params.label)  # noqa: SLF001
    if magic:
        params.detail, params.documentation = magic
        return params

    # Handle dict key completions
    if params.data and isinstance(params.data, dict) and params.data.get("type") == "dict_key":
        expr = params.data.get("expr")
        key = params.data.get("key")
        if expr and key and server.shell:
            obj = _safe_resolve_expression(server.shell.user_ns, expr)
            if obj is not None:
                params.detail, params.documentation = _get_dict_value_detail(obj, key)
        return params

    # Handle integer key completions
    if params.data and isinstance(params.data, dict) and params.data.get("type") == "int_key":
        expr = params.data.get("expr")
        key = params.data.get("key")
        # Use `key is not None` because integer 0 is falsy
        if expr and key is not None and server.shell:
            obj = _safe_resolve_expression(server.shell.user_ns, expr)
            if obj is not None:
                params.detail, params.documentation = _get_dict_value_detail(obj, key)
        return params

    # Try to get more info from namespace
    if server.shell and params.label in server.shell.user_ns:
        obj = server.shell.user_ns[params.label]

        if _is_dataframe_like(obj):
            params.detail = _get_dataframe_detail(obj)
            preview = _get_dataframe_preview(obj)
            if preview:
                params.documentation = types.MarkupContent(
                    kind=types.MarkupKind.Markdown,
                    value=f"```\n{preview}\n```",
                )
        elif _is_series_like(obj):
            params.detail = _get_series_detail(obj)
            preview = _get_series_repr_preview(obj)
            if preview:
                params.documentation = types.MarkupContent(
                    kind=types.MarkupKind.Markdown,
                    value=f"```\n{preview}\n```",
                )
        else:
            params.detail = type(obj).__name__
            # Get docstring
            doc = inspect.getdoc(obj)
            if doc:
                params.documentation = types.MarkupContent(
                    kind=types.MarkupKind.Markdown,
                    value=doc,
                )

    return params


# --- Hover Handler ---


def _handle_hover(
    server: PositronLanguageServer, params: types.TextDocumentPositionParams
) -> PositronHover | None:
    """Handle hover requests for Console documents."""
    if server.shell is None:
        return None

    _, line = _get_document_line(server, params)

    # Get the expression at cursor
    expr = _get_expression_at_position(line, params.position.character)
    if not expr:
        return None

    # Safely resolve the expression
    obj = _safe_resolve_expression(server.shell.user_ns, expr)
    if obj is None:
        return None

    # Build hover content
    parts = []

    # Type info
    type_name = type(obj).__name__
    parts.append(f"**{expr}**: `{type_name}`")

    # DataFrame/Series preview
    if _is_dataframe_like(obj):
        preview = _get_dataframe_preview(obj)
        if preview:
            parts.append(f"\n```\n{preview}\n```")
    elif _is_series_like(obj):
        preview = _get_series_repr_preview(obj)
        if preview:
            parts.append(f"\n```\n{preview}\n```")

    # Docstring for functions/classes
    doc = inspect.getdoc(obj)
    if doc:
        parts.append(f"\n---\n{doc}")

    content = "\n".join(parts)

    # High priority for hovers with unique positron-python data (DataFrame/Series previews);
    # low for basic type info so the static analysis provider's hover wins.
    priority = (
        _PRIORITY_HIGH if (_is_dataframe_like(obj) or _is_series_like(obj)) else _PRIORITY_LOW
    )
    return PositronHover(
        contents=types.MarkupContent(
            kind=types.MarkupKind.Markdown,
            value=content,
        ),
        data={"priority": priority},
    )


def _get_dataframe_preview(obj: Any, max_rows: int = 5) -> str | None:
    """Get a string preview of a DataFrame."""
    try:
        if hasattr(obj, "head"):
            return str(obj.head(max_rows))
        return str(obj)[:500]
    except Exception:
        return None


def _get_dataframe_detail(obj: Any) -> str:
    """Get detail string for DataFrame: 'DataFrame (rows x cols)'."""
    try:
        rows, cols = obj.shape
        return f"{type(obj).__name__} ({rows} x {cols})"
    except Exception:
        return type(obj).__name__


def _get_series_detail(obj: Any) -> str:
    """Get detail string for Series: 'dtype (length)'."""
    try:
        dtype = str(obj.dtype)
        length = len(obj)
        return f"{dtype} ({length})"
    except Exception:
        return type(obj).__name__


def _get_series_repr_preview(obj: Any, max_items: int = 10) -> str | None:
    """Get a string preview of a Series."""
    try:
        if hasattr(obj, "head"):
            return str(obj.head(max_items))
        return str(obj)[:500]
    except Exception:
        return None


# --- Signature Help Handler ---


def _handle_signature_help(
    server: PositronLanguageServer, params: types.TextDocumentPositionParams
) -> types.SignatureHelp | None:
    """Handle signature help requests for Console documents."""
    if server.shell is None:
        return None

    _, line = _get_document_line(server, params)
    text_before_cursor = line[: params.position.character]

    # Find function call context
    func_end = _find_enclosing_paren(text_before_cursor)
    if func_end < 0:
        return None

    # Extract function name/expression
    func_expr = text_before_cursor[:func_end].rstrip()
    match = _RE_DOTTED_IDENTIFIER.search(func_expr)
    if not match:
        return None

    func_name = match.group(1)

    # Safely resolve the callable
    obj = _safe_resolve_expression(server.shell.user_ns, func_name)
    if obj is None:
        return None

    if not callable(obj):
        return None

    # Get signature - handle builtins which may not have introspectable signatures
    sig_str = None
    doc = None
    params_list = []
    try:
        sig = inspect.signature(obj)
        sig_str = str(sig)
        params_list.extend(
            types.ParameterInformation(
                label=str(param),
                documentation=None,
            )
            for param in sig.parameters.values()
        )
    except (ValueError, TypeError):
        # For builtins, try to extract signature from docstring
        doc = inspect.getdoc(obj)
        if doc:
            # First line of docstring often contains the signature
            first_line = doc.split("\n")[0]
            # Dynamic pattern — depends on the function name, can't be pre-compiled
            match = re.match(rf"^{re.escape(func_name.split('.')[-1])}\s*\(([^)]*)\)", first_line)
            if match:
                sig_str = f"({match.group(1)})"
                # Simple parameter extraction
                param_strs = [p.strip() for p in match.group(1).split(",") if p.strip()]
                params_list.extend(
                    types.ParameterInformation(
                        label=p,
                        documentation=None,
                    )
                    for p in param_strs
                )

        if not sig_str:
            return None

    if doc is None:
        doc = inspect.getdoc(obj)
    signature_info = types.SignatureInformation(
        label=f"{func_name}{sig_str}",
        documentation=doc,
        parameters=params_list,
    )

    # Determine active parameter (count commas, ignoring those inside strings/nested parens)
    args_text = text_before_cursor[func_end + 1 :]
    active_param = _count_arg_commas(args_text)

    return types.SignatureHelp(
        signatures=[signature_info],
        active_signature=0,
        active_parameter=active_param,
    )


# --- Help Topic Handler ---


def _handle_help_topic(
    server: PositronLanguageServer, params: HelpTopicParams
) -> ShowHelpTopicParams | None:
    """Handle help topic requests."""
    if server.shell is None:
        return None

    _, line = _get_document_line(server, params)

    # Get the expression at cursor
    expr = _get_expression_at_position(line, params.position.character)
    if not expr:
        return None

    # Try to resolve the full name
    obj = _safe_resolve_expression(server.shell.user_ns, expr)
    if obj is not None:
        # Get the fully qualified name based on the type of object
        if isinstance(obj, type):
            # For classes/types, use the type's module and name
            module = getattr(obj, "__module__", None)
            name = getattr(obj, "__qualname__", getattr(obj, "__name__", expr))
        elif callable(obj):
            # For functions/methods, use their module and name
            module = getattr(obj, "__module__", None)
            name = getattr(obj, "__qualname__", getattr(obj, "__name__", expr))
        else:
            # For instances, use the type's module and name (e.g., int -> builtins.int)
            obj_type = type(obj)
            module = getattr(obj_type, "__module__", None)
            name = getattr(obj_type, "__qualname__", getattr(obj_type, "__name__", expr))

        topic = f"{module}.{name}" if module else name
    else:
        # Fall back to the expression itself
        topic = expr

    logger.info("Help topic found: %s", topic)
    return ShowHelpTopicParams(topic=topic)


# Create the server instance
POSITRON = create_server()
