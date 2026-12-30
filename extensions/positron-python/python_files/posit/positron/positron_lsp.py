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

_RE_DICT_KEY_ACCESS = re.compile(r'(\w[\w\.]*)\s*\[\s*(["\'])([^"\']*)?$')
"""Dict/DataFrame subscript access: e.g. `obj["key` or `a.b['prefix`

Groups: (1) expression, (2) quote char, (3) optional key prefix"""

_RE_DOUBLE_BRACKET_KEY_ACCESS = re.compile(r'(\w[\w\.]*)\s*\[\s*\[\s*(?:.*,\s*)?(["\'])([^"\']*)?$')
"""DataFrame multi-column select: e.g. `df[["col` or `df[["a", "col`

Groups: (1) expression, (2) quote char, (3) optional key prefix"""

_RE_INT_KEY_ACCESS = re.compile(r"(\w[\w\.]*)\s*\[\s*(\d*)$")
"""Integer-key subscript access: e.g. `obj[` or `obj[12`

Groups: (1) expression, (2) optional digit prefix"""

_RE_DOTTED_IDENTIFIER = re.compile(r"([\w\.]+)$")
"""Trailing dotted identifier: e.g. `os.path.join`

Group: (1) dotted name"""

_RE_KWARG_VALUE = re.compile(r"\w+\s*=\s*[^\s,]*$")
"""Keyword argument with value started: e.g. `x=1` or `x=val` at end"""

_RE_KWARG_NAME = re.compile(r"(\w+)\s*=")
"""Keyword argument name before `=`: e.g. `key=`

Group: (1) parameter name"""

_RE_PARTIAL_PARAM = re.compile(r"(?:^|,\s*)(\w+)$")
"""Partial parameter name at start or after comma: e.g. `, par`

Group: (1) partial name"""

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

_RE_STRING_SCAN = re.compile(r"\\(?:\r\n|[^{}])|[\"'#()\[\]{}:\n]")
"""Characters that can change whether the text after them is code or string content

A backslash escapes the next character or CRLF line ending, except for braces: `rf"\\{x}"` has a
replacement field."""

_RE_FORMAT_STRING_PREFIX = re.compile(r"(?<!\w)(?:[ft]r?|r[ft])$", re.IGNORECASE)
"""Prefix before the opening quote of an f-string or t-string"""

_RE_KWARG_TRAILING = re.compile(r"(\w+)\s*=\s*$")
"""Keyword argument `name=` at end with no value started

Group: (1) keyword name"""

_RE_DOTTED_IDENTIFIER_WS = re.compile(r"([\w\.]+)\s*$")
"""Trailing dotted identifier with optional trailing whitespace

Group: (1) dotted name"""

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


class _ColParam(NamedTuple):
    """Parameter that accepts column names in a DataFrame method."""

    name: str
    pos: int | None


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


_PANDAS_COLUMN_METHODS: dict[str, list[_ColParam]] = {
    "groupby": [_ColParam("by", 0)],
    "sort_values": [_ColParam("by", 0)],
    "drop": [_ColParam("labels", 0), _ColParam("columns", None)],
    "set_index": [_ColParam("keys", 0)],
    "merge": [
        _ColParam("on", None),
        _ColParam("left_on", None),
        _ColParam("right_on", None),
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
        _ColParam("index", None),
        _ColParam("columns", None),
    ],
    "melt": [_ColParam("id_vars", 0), _ColParam("value_vars", 1)],
    "nlargest": [_ColParam("columns", 1)],
    "nsmallest": [_ColParam("columns", 1)],
    "explode": [_ColParam("column", 0)],
    "value_counts": [_ColParam("subset", 0)],
    "get": [_ColParam("key", 0)],
    "pop": [_ColParam("item", 0)],
    "join": [_ColParam("on", None)],
    "resample": [_ColParam("on", None)],
    "filter": [_ColParam("items", None)],
}
"""Pandas DataFrame methods whose string arguments are column names."""

_POLARS_COLUMN_METHODS: dict[str, list[_ColParam]] = {
    "select": [_ColParam("exprs", _ANY_POSITIONAL)],
    "group_by": [_ColParam("by", _ANY_POSITIONAL)],
    "sort": [_ColParam("by", 0)],
    "drop": [_ColParam("columns", _ANY_POSITIONAL)],
    "join": [
        _ColParam("on", None),
        _ColParam("left_on", None),
        _ColParam("right_on", None),
    ],
    "unique": [_ColParam("subset", 0)],
    "explode": [_ColParam("columns", 0)],
    "unpivot": [_ColParam("on", 0), _ColParam("index", None)],
    "melt": [_ColParam("id_vars", 0), _ColParam("value_vars", 1)],
    "pivot": [
        _ColParam("on", 0),
        _ColParam("index", None),
        _ColParam("values", None),
    ],
    "partition_by": [_ColParam("by", _ANY_POSITIONAL)],
    "get_column": [_ColParam("name", 0)],
    "with_columns": [_ColParam("exprs", _ANY_POSITIONAL)],
    "filter": [_ColParam("predicates", _ANY_POSITIONAL)],
}
"""Polars DataFrame/LazyFrame methods whose string arguments are column names."""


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

    in_attribute_position = _RE_ATTRIBUTE_POSITION.search(text_before_cursor) is not None

    # Check for parameter completion first (e.g., inside a function call like "f(")
    if "(" in text_before_cursor and not in_string_content and not in_attribute_position:
        param_items, inside_function_call = _get_parameter_completions(server, text_before_cursor)
        if param_items:
            items.extend(param_items)
    else:
        inside_function_call = False

    # Check for dict key access pattern (e.g., x[" or x[')
    # This includes DataFrame column access and environment variables
    dict_key_match = _RE_DICT_KEY_ACCESS.search(text_before_cursor)
    is_double_bracket = False
    if not dict_key_match:
        dict_key_match = _RE_DOUBLE_BRACKET_KEY_ACCESS.search(text_before_cursor)
        is_double_bracket = dict_key_match is not None
    if dict_key_match:
        quote_char = dict_key_match.group(2)
        # Check if there's already a closing quote after cursor
        has_closing_quote = text_after_cursor.lstrip().startswith(quote_char)
        items.extend(
            _get_dict_key_completions(
                server,
                expr=dict_key_match.group(1),
                prefix=dict_key_match.group(3) or "",
                quote_char=quote_char,
                has_closing_quote=has_closing_quote,
                document=document,
                exclude_dicts=is_double_bracket,
            )
        )

    # Check for integer key access pattern (e.g., x[ or x[12)
    int_key_match = _RE_INT_KEY_ACCESS.search(text_before_cursor)
    if int_key_match and not dict_key_match and not in_string_content:
        items.extend(
            _get_int_key_completions(
                server,
                expr=int_key_match.group(1),
                prefix=int_key_match.group(2) or "",
            )
        )

    if in_string_content:
        # Check for os.getenv() completions (e.g., os.getenv(" or os.getenv(key=")
        getenv_items = _get_getenv_completions(
            server, text_before_cursor, text_after_cursor, document=document
        )
        items.extend(getenv_items)

        # Check for DataFrame column name completions in method calls
        col_name_items = _get_column_name_completions(server, text_before_cursor, text_after_cursor)
        items.extend(col_name_items)

        # Check for path completions in bare string literals (not subscript access, not getenv, not columns)
        if not dict_key_match and not getenv_items and not col_name_items:
            path_items = _get_path_completions(
                server, text_before_cursor, text_after_cursor, params.position
            )
            if path_items:
                _set_completion_priority(path_items)
                return types.CompletionList(is_incomplete=False, items=path_items)
    elif not dict_key_match and not int_key_match:
        if in_attribute_position:
            items.extend(_get_attribute_completions(server, text_before_cursor))
        elif not open_contexts and trimmed_line.startswith(
            (_LINE_MAGIC_PREFIX, _CELL_MAGIC_PREFIX)
        ):
            # Magic command completion only
            pass  # Will add magics below
        elif not open_contexts and (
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
                    filter_prefix=not inside_function_call,
                )
            )

    # Add magic completions if appropriate
    is_completing_attribute = "." in trimmed_line
    has_whitespace = " " in trimmed_line
    has_string = '"' in trimmed_line or "'" in trimmed_line
    if not (open_contexts or is_completing_attribute or has_whitespace or has_string):
        items.extend(_get_magic_completions(server, text_before_cursor))

    if items:
        _set_completion_priority(items)
    return types.CompletionList(is_incomplete=False, items=items) if items else None


def _get_parameter_completions(
    server: PositronLanguageServer, text_before_cursor: str
) -> tuple[list[types.CompletionItem], bool]:
    """Get parameter completions when inside a function call.

    Returns (items, inside_function_call) where inside_function_call
    indicates whether the cursor is inside an enclosing parenthesis.
    """
    if server.shell is None:
        return [], False

    # Find if we're inside a function call
    func_end = _find_enclosing_paren(text_before_cursor)
    if func_end < 0:
        return [], False

    # Extract function name/expression
    func_expr = text_before_cursor[:func_end].rstrip()
    match = _RE_DOTTED_IDENTIFIER.search(func_expr)
    if not match:
        return [], True

    func_name = match.group(1)

    # Safely resolve the callable
    obj = _safe_resolve_expression(server.shell.user_ns, func_name)
    if obj is None or not callable(obj):
        return [], True

    # Parse arguments section to understand context
    args_text = text_before_cursor[func_end + 1 :]

    # Skip parameter completions if we're inside a string literal
    if _is_inside_string(args_text):
        return [], True

    # Check if cursor is right after an "=" sign (meaning we're typing a value, not a parameter name)
    # Pattern: look for "word=" at the end, possibly with a value started
    if _RE_KWARG_VALUE.search(args_text) and not args_text.rstrip().endswith(","):
        # Cursor is positioned after "=" where a value should go, don't suggest parameters
        return [], True

    # Find all keyword arguments already provided (param=value)
    already_provided = set()
    # Match keyword arguments: word followed by = (but not at the very end being typed)
    for match in _RE_KWARG_NAME.finditer(args_text):
        param_name = match.group(1)
        # Only add to already_provided if it's followed by something (value or comma)
        # and not being currently typed
        end_pos = match.end()
        if end_pos < len(args_text):
            already_provided.add(param_name)

    # Check if we're currently typing a partial parameter name
    # Look for a partial word at the end that doesn't have "=" after it
    partial_match = _RE_PARTIAL_PARAM.search(args_text)
    partial_prefix = partial_match.group(1) if partial_match else ""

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

    return items, True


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
    prefix: str,
    quote_char: str,
    has_closing_quote: bool,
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
                return _make_env_var_completions(
                    prefix, quote_char, has_closing_quote=has_closing_quote
                )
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
            return _make_env_var_completions(
                prefix, quote_char, has_closing_quote=has_closing_quote
            )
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
        if not key.startswith(prefix):
            continue
        # Include closing quote only if it doesn't already exist
        completion_text = key if has_closing_quote else f"{key}{quote_char}"
        # Defer detail computation to completionItem/resolve for performance
        items.append(
            types.CompletionItem(
                label=completion_text,
                kind=types.CompletionItemKind.Field,
                sort_text=f"a{key}",
                insert_text=completion_text,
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


def _make_env_var_completions(
    prefix: str,
    quote_char: str,
    *,
    has_closing_quote: bool,
) -> list[types.CompletionItem]:
    """Create completion items for environment variables matching prefix."""
    items = []
    for key in os.environ:
        if not key.startswith(prefix):
            continue
        completion_text = key if has_closing_quote else f"{key}{quote_char}"
        items.append(
            types.CompletionItem(
                label=completion_text,
                kind=types.CompletionItemKind.Field,
                sort_text=f"a{key}",
                insert_text=completion_text,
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


def _get_getenv_completions(
    server: PositronLanguageServer,
    text_before_cursor: str,
    text_after_cursor: str,
    document: TextDocument | None = None,
) -> list[types.CompletionItem]:
    """Get environment variable completions for os.getenv() calls.

    Provides completions for the 'key' parameter (first positional or key=)
    but not for the 'default' parameter.
    """
    # Quick early exit: skip expensive parsing if "getenv" isn't in the text
    if server.shell is None or "getenv" not in text_before_cursor:
        return []

    # Check if cursor is inside a string literal
    sc = _parse_string_context(text_before_cursor)
    if sc is None:
        return []

    # Check for keyword argument (e.g., "key=") - only complete for 'key', not 'default'
    keyword_match = _RE_KWARG_TRAILING.search(sc.before_string)
    if keyword_match and keyword_match.group(1) != "key":
        return []

    # Find the enclosing function call's opening parenthesis
    func_paren_pos = _find_enclosing_paren(sc.before_string)
    if func_paren_pos < 0:
        return []

    # Extract and validate the function name
    func_match = _RE_DOTTED_IDENTIFIER_WS.search(sc.before_string[:func_paren_pos])
    if not func_match or not func_match.group(1).endswith("getenv"):
        return []

    # Verify it's actually os.getenv (from namespace or static import analysis)
    func_name = func_match.group(1)
    resolved = _safe_resolve_expression(server.shell.user_ns, func_name)
    if resolved is not os.getenv:
        # Try static analysis fallback
        if document is not None:
            os_imports = _parse_os_imports(document.source)
            # Check if func_name is "<alias>.getenv" where alias maps to "os"
            match = _RE_ALIAS_GETENV.match(func_name)
            if not (match and os_imports.get(match.group(1)) == "os"):
                return []
        else:
            return []

    # For positional args, only complete the first argument (not 'default')
    if not keyword_match:
        args_text = sc.before_string[func_paren_pos + 1 :]
        if _count_arg_commas(args_text) > 0:
            return []

    has_closing_quote = text_after_cursor.lstrip().startswith(sc.quote_char)
    return _make_env_var_completions(sc.prefix, sc.quote_char, has_closing_quote=has_closing_quote)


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


class _Nesting(enum.Enum):
    """Part of an f-string replacement field that is still open at some point in the source."""

    FIELD = enum.auto()  # expression in a replacement field, e.g. after `f"{`
    FORMAT_SPEC = enum.auto()  # text after the field's colon, e.g. after `f"{x:`
    BRACE = enum.auto()  # `{` inside the expression, e.g. a dict
    BRACKET = enum.auto()  # `(` or `[` inside the expression


_OpenContext = _OpenString | _Nesting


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
    if stack:
        _update_field_nesting(char, stack)
    elif char == "#":
        line_end = text.find("\n", pos)
        return len(text) if line_end < 0 else line_end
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


def _update_field_nesting(char: str, stack: list[_OpenContext]) -> None:
    """Update the stack for a bracket or colon in a replacement field's expression."""
    if char == "{":
        stack.append(_Nesting.BRACE)
    elif char in "([":
        stack.append(_Nesting.BRACKET)
    elif char in ")]" and stack[-1] is _Nesting.BRACKET:
        stack.pop()
    elif char == "}":
        # Also drop unclosed brackets, like in `f"{f(}"`
        while stack.pop() is _Nesting.BRACKET:
            pass
    elif char == ":" and stack[-1] is _Nesting.FIELD:
        stack[-1] = _Nesting.FORMAT_SPEC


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
    """Return the strings, and nesting in their replacement fields, still open at the end of `text`.

    They're ordered outermost first. The stack is empty in code that isn't in an f-string.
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


def _is_inside_string(text: str) -> bool:
    """Check if cursor is anywhere inside an unclosed string literal."""
    return bool(_open_contexts(text))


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


def _col_param_matches(
    params: list[_ColParam],
    kwarg_name: str | None,
    positional_index: int,
) -> bool:
    """Check if any _ColParam matches the current argument position."""
    for param in params:
        if kwarg_name is not None:
            if param.name == kwarg_name:
                return True
        elif param.pos == positional_index or param.pos == _ANY_POSITIONAL:
            return True
    return False


def _make_column_completions(
    obj: Any,
    prefix: str,
    quote_char: str,
    *,
    has_closing_quote: bool,
) -> list[types.CompletionItem]:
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
        if col is None:
            continue
        col_str = str(col)
        if not col_str.startswith(prefix):
            continue
        insert_text = col_str if has_closing_quote else f"{col_str}{quote_char}"
        items.append(
            types.CompletionItem(
                label=col_str,
                kind=types.CompletionItemKind.Field,
                sort_text=f"0{col_str}",
                detail="column",
                insert_text=insert_text,
            )
        )
    return items


def _get_column_name_completions(
    server: PositronLanguageServer,
    text_before_cursor: str,
    text_after_cursor: str,
) -> list[types.CompletionItem]:
    """Get column name completions for DataFrame method calls.

    Detects patterns like `df.groupby("col")` or `df.sort_values(by="col")`
    and provides column name completions from the DataFrame.
    """
    if server.shell is None or "(" not in text_before_cursor or "." not in text_before_cursor:
        return []

    # Check if cursor is inside a string literal
    sc = _parse_string_context(text_before_cursor)
    if sc is None:
        return []

    # Check for keyword argument (e.g., "by=")
    keyword_match = _RE_KWARG_TRAILING.search(sc.before_string)
    kwarg_name = keyword_match.group(1) if keyword_match else None

    # Find the enclosing function call's opening parenthesis
    func_paren_pos = _find_enclosing_paren(sc.before_string)
    if func_paren_pos < 0:
        return []

    # Extract receiver.method before the opening paren
    func_match = _RE_DOTTED_IDENTIFIER_WS.search(sc.before_string[:func_paren_pos])
    if not func_match:
        return []

    dotted_name = func_match.group(1)
    last_dot = dotted_name.rfind(".")
    if last_dot < 0:
        return []

    receiver_expr = dotted_name[:last_dot]
    method_name = dotted_name[last_dot + 1 :]

    # Resolve the receiver object
    obj = _safe_resolve_expression(server.shell.user_ns, receiver_expr)
    if obj is None:
        return []

    # Check if it's a DataFrame and get the library
    library = _dataframe_library(obj)
    if library is None or not _is_dataframe_like(obj):
        return []

    # Look up the method in the library-specific dict
    method_dict = _PANDAS_COLUMN_METHODS if library == "pandas" else _POLARS_COLUMN_METHODS
    col_params = method_dict.get(method_name)
    if col_params is None:
        return []

    # Determine positional index and check parameter match
    args_text = sc.before_string[func_paren_pos + 1 :]
    positional_index = _count_arg_commas(args_text)
    if not _col_param_matches(col_params, kwarg_name, positional_index):
        return []

    has_closing_quote = text_after_cursor.lstrip().startswith(sc.quote_char)
    return _make_column_completions(
        obj, sc.prefix, sc.quote_char, has_closing_quote=has_closing_quote
    )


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
