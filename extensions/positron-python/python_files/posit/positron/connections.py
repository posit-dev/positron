#
# Copyright (C) 2024 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#
from __future__ import annotations

import contextlib
import importlib.util
import json
import logging
import re
import uuid
import warnings
from typing import TYPE_CHECKING, Any, TypedDict

import comm

from .access_keys import decode_access_key, encode_access_key
from .connections_comm import (
    ConnectionsBackendMessageContent,
    ConnectionsFrontendEvent,
    ContainsDataRequest,
    GetIconRequest,
    GetMetadataRequest,
    ListFieldsRequest,
    ListObjectsRequest,
    MetadataSchema,
    ObjectSchema,
    PreviewObjectRequest,
)
from .positron_comm import CommMessage, JsonRpcErrorCode, PositronComm
from .utils import JsonData, JsonRecord, safe_isinstance

if TYPE_CHECKING:
    import sqlite3

    import sqlalchemy
    from comm.base_comm import BaseComm
    from typing_extensions import NotRequired

    from .positron_ipkernel import PositronIPyKernel


logger = logging.getLogger(__name__)


def _is_pyodbc_sqlserver(conn: Any) -> bool:
    """Return True if `conn` is a pyodbc connection to SQL Server."""
    if not safe_isinstance(conn, "pyodbc", "Connection"):
        return False

    try:
        import pyodbc
    except ImportError:
        return False

    try:
        dbms_name = str(conn.getinfo(pyodbc.SQL_DBMS_NAME))
    except Exception:
        return False

    upper_name = dbms_name.upper()
    return "SQL SERVER" in upper_name or "AZURE SQL" in upper_name


class ConnectionWarning(UserWarning):
    """
    Warning raised when there are issues in the Connections Pane relevant to the user.

    This type of warning is shown once in the Console per session.
    """


class ConnectionObjectInfo(TypedDict):
    icon: str | None
    contains: dict[str, ConnectionObjectInfo] | str | None


class ConnectionObject(TypedDict):
    name: str
    kind: str
    has_children: NotRequired[bool]


class ConnectionObjectFields(TypedDict):
    name: str
    dtype: str


class UnsupportedConnectionError(Exception):
    pass


PathKey = tuple[str, ...]


class Connection:
    """
    Base class representing a connection to a data source.

    Attributes:
        type: The type of the connection as a free form string. It's used along with `host` to
            determine the uniqueness of a connection.
        host: The host of the connection as a free form string.
        display_name: The name of the connection to be displayed in the UI.
        icon: The path to an icon to be used by the UI.
        code: The code used to recreate the connection.
        conn: The connection object.
        actions: A list of actions to be displayed in the UI.
    """

    type: str
    host: str
    display_name: str | None = None
    icon: str | None = None
    code: str | None = None
    conn: Any = None
    actions: Any = None

    def disconnect(self) -> None:
        "Callback executed when the connection is closed in the UI."
        raise NotImplementedError

    def list_object_types(self) -> dict[str, ConnectionObjectInfo]:
        """
        Returns a dictionary of object types and their properties.

        We expect the `contains` to be the string `"data"` if the object
        contains data (eg is a table or a view). `contains` can also
        be a dictionary listing sub objects in the hirarchy in this same
        format, but this is currently not used.

        The `icon` property is the path to an icon to be used by the UI.
        """
        raise NotImplementedError

    def list_objects(self, path: list[ObjectSchema]) -> list[ConnectionObject]:
        """
        Returns the list of objects at the given path.

        The returned object is a list of dictionaries with the:
        - name: The name of the object.
        - kind: The kind of the object.

        Args:
            path: The path to the object.
        """
        raise NotImplementedError

    def list_fields(self, path: list[ObjectSchema]) -> list[ConnectionObjectFields]:
        """
        Returns the list of fields for the given object.

        The returned object is a list of dictionaries with the:
        - name: The name of the field.
        - dtype: The data type of the field.

        Args:
            path: The path to the object.
        """
        raise NotImplementedError

    def preview_object(
        self, path: list[ObjectSchema], var_name: str | None = None
    ) -> tuple[Any, str | None]:
        """
        Returns a small sample of the object's data for previewing.

        The returned object must be a pandas dataframe or other types of
        objects that can be previewed with Positron's Data Explorer.

        Args:
            path: The path to the object.

        Returns:
            A tuple containing:
            - The preview data (pandas dataframe or similar)
            - A strings representing the code to recreate the data
        """
        raise NotImplementedError

    def get_metadata(self) -> MetadataSchema:
        """
        Returns metadata about the connection.

        The metadata object must contain the following properties:
        - name: The name of the connection.
        - language_id: The language ID for the connection. Essentially just R or python.
        - host: The host of the connection.
        - type: The type of the connection.
        - code: The code used to recreate the connection.
        """
        return MetadataSchema(
            name=self.display_name or "Unnamed Connection",
            language_id="python",
            host=self.host,
            type=self.type,
            code=self.code,
        )


class ConnectionsService:
    """A service that manages connections to data sources."""

    def __init__(self, kernel: PositronIPyKernel, comm_target_name: str):
        self.comms: dict[str, PositronComm] = {}
        self.comm_id_to_connection: dict[str, Connection] = {}
        self._kernel = kernel
        self._comm_target_name = comm_target_name

        # Maps from variable path to set of comm_ids serving requests.
        # A variable can point to a single connection object in the pane.
        # But a comm_id can be shared by multiple variable paths.
        self.path_to_comm_ids: dict[PathKey, str] = {}

        # Mapping from comm_id to the corresponding variable path.
        # Multiple variables paths, might point to the same commm_id.
        self.comm_id_to_path: dict[str, set[PathKey]] = {}

    def register_connection(
        self,
        connection: Any,
        variable_path: list[str] | str | None = None,
        *,
        display_pane: bool = True,
    ) -> str:
        """
        Opens a connection to the given data source.

        Args:
            connection: A subclass of Connection implementing the
              necessary methods.
            variable_path: The variable path that points to the connection.
                If None, the connection is not associated with any variable.
            display_pane: Wether the Connection Pane view container should be
                displayed in the UI once the connection is registered.
        """
        if not isinstance(connection, Connection):
            connection = self._wrap_connection(connection)

        # check if there's already a connection registered with the same type and host
        # just like RStudio we use the `type` and `host` properties to identify the connection
        # and we don't allow multiple connections to the same data source.
        # https://github.com/rstudio/rstudio/blob/2344a0bf04657a13c36053eb04bcc47616a623dc/src/cpp/session/modules/SessionConnections.R#L52-L53
        for comm_id, conn in self.comm_id_to_connection.items():
            if conn.type == connection.type and conn.host == connection.host:
                logger.info(
                    "Connection to host '%s' of type '%s' already opened with comm_id '%s'",
                    conn.host,
                    conn.type,
                    comm_id,
                )
                self._register_variable_path(variable_path, comm_id)

                if display_pane:
                    self.comms[comm_id].send_event(ConnectionsFrontendEvent.Focus.value, {})

                return comm_id

        comm_id = str(uuid.uuid4())
        base_comm = comm.create_comm(
            target_name=self._comm_target_name,
            comm_id=comm_id,
            data={
                "name": connection.display_name,
                "language_id": "python",
                "host": connection.host,
                "type": connection.type,
                "code": connection.code,
            },
        )

        self._register_variable_path(variable_path, comm_id)
        self.comm_id_to_connection[comm_id] = connection
        self.on_comm_open(base_comm)

        if display_pane:
            self.comms[comm_id].send_event(ConnectionsFrontendEvent.Focus.value, {})

        return comm_id

    def _register_variable_path(self, variable_path: list[str] | str | None, comm_id: str) -> None:
        if variable_path is None:
            return

        if isinstance(variable_path, str):
            variable_path = [encode_access_key(variable_path)]

        if not isinstance(variable_path, list):
            raise ValueError(variable_path)

        key = tuple(variable_path)

        # a variable path can only point to a single connection, if it's already pointing
        # to a connection, we "close the connection" and replace it with the new one
        if key in self.path_to_comm_ids:
            # if the variable path already points to the same comm_id, we don't need to
            # perform any registration.
            if self.path_to_comm_ids[key] == comm_id:
                return
            self._unregister_variable_path(key)

        if comm_id in self.comm_id_to_path:
            self.comm_id_to_path[comm_id].add(key)
        else:
            self.comm_id_to_path[comm_id] = {key}

        self.path_to_comm_ids[key] = comm_id

    def _unregister_variable_path(self, variable_path: PathKey) -> None:
        comm_id = self.path_to_comm_ids.pop(variable_path)
        self.comm_id_to_path[comm_id].remove(variable_path)

        # if comm_id no longer points to any connection, we close the comm
        if not self.comm_id_to_path[comm_id]:
            del self.comm_id_to_path[comm_id]
            self._close_connection(comm_id)

    def on_comm_open(self, comm: BaseComm):
        comm_id = comm.comm_id
        comm.on_close(lambda _msg: self._on_comm_close(comm_id))
        connections_comm = PositronComm(comm)
        connections_comm.on_msg(self.handle_msg, ConnectionsBackendMessageContent)
        self.comms[comm_id] = connections_comm

    def _wrap_connection(self, obj: Any) -> Connection:
        # this check is redundant with the if branches below, but allows us to make
        # sure the `object_is_supported` method is always in sync with what we really
        # support in the connections pane.
        if not self.object_is_supported(obj):
            type_name = type(obj).__name__
            raise UnsupportedConnectionError(f"Unsupported connection type {type_name}")
        if safe_isinstance(obj, "sqlite3", "Connection"):
            return SQLite3Connection(obj)
        elif safe_isinstance(obj, "sqlalchemy", "Engine"):
            return SQLAlchemyConnection(obj)
        elif safe_isinstance(obj, "duckdb", "DuckDBPyConnection"):
            return DuckDBConnection(obj)
        elif safe_isinstance(obj, "google.cloud.bigquery.client", "Client"):
            return GoogleBigQueryConnection(obj)
        elif safe_isinstance(obj, "snowflake.connector", "SnowflakeConnection"):
            return SnowflakeConnection(obj)
        elif _is_pyodbc_sqlserver(obj) or safe_isinstance(obj, "pymssql", "Connection"):
            return SQLServerConnection(obj)
        elif safe_isinstance(obj, "databricks.sql.client", "Connection"):
            return DatabricksConnection(obj)
        elif safe_isinstance(obj, "redshift_connector", "Connection"):
            return RedshiftConnection(obj)
        else:
            type_name = type(obj).__name__
            raise UnsupportedConnectionError(f"Unsupported connection type {type(obj)}")

    def object_is_supported(self, obj: Any) -> bool:
        """Checks if an object is supported by the connections pane."""
        try:
            # This block might fail if for some reason 'Connection', 'Engine', or 'DuckDBPyConnection' are
            # not available in their modules.
            return (
                safe_isinstance(obj, "sqlite3", "Connection")
                or safe_isinstance(obj, "sqlalchemy", "Engine")
                or safe_isinstance(obj, "duckdb", "DuckDBPyConnection")
                or (
                    safe_isinstance(obj, "google.cloud.bigquery.client", "Client")
                    and getattr(obj, "project", None) is not None
                )
                or safe_isinstance(obj, "snowflake.connector", "SnowflakeConnection")
                or safe_isinstance(obj, "databricks.sql.client", "Connection")
                or _is_pyodbc_sqlserver(obj)
                or safe_isinstance(obj, "pymssql", "Connection")
                or safe_isinstance(obj, "redshift_connector", "Connection")
            )
        except Exception as err:
            logger.error(f"Error checking supported {err}")
            return False

    def variable_has_active_connection(self, variable_name: str) -> bool:
        """Checks if the given variable path has an active connection."""
        return any(decode_access_key(path[0]) == variable_name for path in self.path_to_comm_ids)

    def handle_variable_updated(self, variable_name: str, value: Any) -> None:
        """Handles a variable being updated in the kernel."""
        variable_path = [encode_access_key(variable_name)]
        comm_id = self.path_to_comm_ids.get(tuple(variable_path))

        # no comm for this variable path
        if comm_id is None:
            return

        try:
            # registering a new connection with the same variable path is going to close the
            # variable path if the connections are different.
            # when handling a variable update we don't want to go and display the pane in the IDE
            self.register_connection(value, variable_path=variable_path, display_pane=False)
        except UnsupportedConnectionError:
            # if an unsupported connection error, then it means the variable
            # is no longer a connection, thus we unregister that variable path,
            # wich might close the comm if it points only to that path.
            self._unregister_variable_path(tuple(variable_path))
            return
        except Exception:
            # Most likely the object refers to a closed connection. In this case
            # we also close the connection.
            self._unregister_variable_path(tuple(variable_path))
            return

    def handle_variable_deleted(self, variable_name: str) -> None:
        """Handles a variable being deleted in the kernel."""
        # copy the keys, as we might modify the dict in the loop
        paths = set(self.path_to_comm_ids.keys())
        for path in paths:
            key = decode_access_key(path[0])
            if key == variable_name:
                self._unregister_variable_path(path)

    def _on_comm_close(self, comm_id: str):
        """Handles front-end initiated close requests."""
        paths: set[PathKey] = set(self.comm_id_to_path.get(comm_id, set()))

        if not paths:
            # id the connection is not associated with any variable path, we close it
            # otherwise we need to check if other variables point to the same comm_id
            # before deleting.
            self._close_connection(comm_id)
            return

        for path in paths:
            self._unregister_variable_path(path)

        # this allows the variable pane to no longer display the 'view' action for a
        # connection that has been closed.
        self._kernel.variables_service.send_refresh_event()

    def _close_connection(self, comm_id: str):
        try:
            # calling disconnect can fail if the connection has already been closed or
            # if it's called from a different thread.
            # however, this shound't be fatal as we won't use it anymore in the connections
            # pane.
            self.comm_id_to_connection[comm_id].disconnect()
        except Exception as err:
            logger.warning(err, exc_info=True)

        try:
            self.comms[comm_id].close()
        except Exception as err:
            logger.warning(err, exc_info=True)

        del self.comms[comm_id]
        del self.comm_id_to_connection[comm_id]

    def shutdown(self):
        """Closes all comms and runs the `disconnect` callback."""
        for comm_id in list(self.comms.keys()):
            self._close_connection(comm_id)

        self.comms = {}  # implicitly deleting comms
        self.comm_id_to_connection = {}

    def handle_msg(
        self, msg: CommMessage[ConnectionsBackendMessageContent], raw_msg: JsonRecord
    ) -> None:
        """Handles messages from the frontend."""
        try:
            return self._handle_msg(msg, raw_msg)
        except Exception as err:
            # Any exception when handling messages is forwarded to the frontend which
            # will display an error message in the UI if fatal.

            try:
                comm_id = msg.content.comm_id
            except AttributeError:
                logger.error(
                    "Failed to process positron.connection request. No comm_id found in the message."
                )
                return None

            logger.warning(err, exc_info=True)
            self.comms[comm_id].send_error(
                JsonRpcErrorCode.INTERNAL_ERROR,
                f"Failed process positron.connection request: {err}",
            )

    def _handle_msg(
        self, msg: CommMessage[ConnectionsBackendMessageContent], _raw_msg: JsonRecord
    ) -> None:
        comm_id = msg.content.comm_id
        request = msg.content.data
        connection = self.comm_id_to_connection[comm_id]
        comm = self.comms[comm_id]

        result: JsonData = None
        if isinstance(request, ContainsDataRequest):
            result = self.handle_contains_data_request(connection, request)
        elif isinstance(request, ListObjectsRequest):
            # both list_objects_request and list_fields_request return list of
            # TypedDict objects that only contain strings. But pyright is not
            # able to infer that.
            result = self.handle_list_objects_request(connection, request)  # type: ignore
        elif isinstance(request, ListFieldsRequest):
            result = self.handle_list_fields_request(connection, request)  # type: ignore
        elif isinstance(request, GetIconRequest):
            result = self.handle_get_icon_request(connection, request)
        elif isinstance(request, PreviewObjectRequest):
            self.handle_preview_object_request(connection, request, comm_id)
            result = None
        elif isinstance(request, GetMetadataRequest):
            result = self.handle_get_metadata_request(connection, request)  # type: ignore
        else:
            raise NotImplementedError(f"Unhandled request: {request}")

        comm.send_result(result)

    def handle_contains_data_request(self, conn: Connection, request: ContainsDataRequest) -> bool:
        path = request.params.path
        if len(path) == 0:
            return False

        object_types: dict[str, Any] = conn.list_object_types()
        try:
            contains = object_types[path[-1].kind].get("contains", "not_data")
        except KeyError:
            contains = "not_data"
        return isinstance(contains, str) and contains == "data"

    def handle_get_icon_request(self, conn: Connection, request: GetIconRequest) -> str:
        path = request.params.path

        icon = None
        if len(path) == 0:
            icon = getattr(conn, "icon", None)
        else:
            object_types: dict[str, Any] = conn.list_object_types()
            with contextlib.suppress(KeyError):
                icon = object_types[path[-1].kind].get("icon", None)

        if icon is None:
            return ""
        return icon

    def handle_list_objects_request(
        self, conn: Connection, request: ListObjectsRequest
    ) -> list[ConnectionObject]:
        return conn.list_objects(request.params.path)

    def handle_list_fields_request(
        self, conn: Connection, request: ListFieldsRequest
    ) -> list[ConnectionObjectFields]:
        return conn.list_fields(request.params.path)

    def handle_preview_object_request(
        self, conn: Connection, request: PreviewObjectRequest, comm_id: str
    ) -> None:
        # Get variable name if available
        var_name = None
        if comm_id in self.comm_id_to_path:
            # Get the first path (variable name)
            path_key = next(iter(self.comm_id_to_path[comm_id]))
            if path_key and len(path_key) > 0:
                # Decode the variable name from the path
                var_name = decode_access_key(path_key[0])

        res, sql_string = conn.preview_object(request.params.path, var_name)
        try:
            preview = "" if len(res) < 1000 else " (preview)"
        except TypeError:  # res does not have len
            preview = ""
        title = request.params.path[-1].name + preview

        self._kernel.data_explorer_service.register_table(res, title, sql_string=sql_string)

    def handle_get_metadata_request(
        self, conn: Connection, _request: GetMetadataRequest
    ) -> MetadataSchema:
        return conn.get_metadata()


class SQLite3Connection(Connection):
    """Support for sqlite3 connections to databases."""

    def __init__(self, conn: sqlite3.Connection):
        self.conn = conn
        self.display_name = "SQLite Connection"
        self.host = self._find_path(conn)
        self.type = "SQLite"
        self.code = (
            f"import sqlite3\nconn = sqlite3.connect({self.host!r})\n%connection_show conn\n"
        )

    def _find_path(self, conn: sqlite3.Connection):
        """
        Find the path to the database file or the in-memory database.

        The path is used as the `host` property and is important to indentify
        a unique sqlite3 connection.
        """
        cursor = conn.cursor()
        cursor.execute("PRAGMA database_list;")
        # this returns a tuple containing row_number, databasename and filepath
        row = cursor.fetchone()
        return row[2]

    def list_objects(self, path: list[ObjectSchema]):
        if len(path) == 0:
            # we are at the root of the database, thus we return the list of attached 'databases'
            # in general there's only `main` and `temp` but it seems users can attach other
            # dbs to the connection
            res = self.conn.cursor().execute("PRAGMA database_list;")
            schemas: list[ConnectionObject] = []
            for _, name, _ in res.fetchall():
                schemas.append(ConnectionObject({"name": name, "kind": "schema"}))
            return schemas

        if len(path) == 1:
            # we must have a schema on the path. and we return the list of tables and views
            # in that schema
            schema = path[0]
            if schema.kind != "schema":
                raise ValueError(
                    f"Invalid path. Expected it to include a schema, but got '{schema.kind}'. Path: {path}"
                )

            # https://www.sqlite.org/schematab.html
            res = self.conn.cursor().execute(
                f"""
                SELECT name, type FROM {schema.name}.sqlite_schema WHERE type IN ('table', 'view');
                """
            )

            tables: list[ConnectionObject] = []
            for name, kind in res.fetchall():
                # We drop the internal schema objects as defined in:
                # https://www.sqlite.org/fileformat.html#internal_schema_objects
                # ie, objects that start with `sqlite_`
                if name.startswith("sqlite_"):
                    continue
                tables.append(ConnectionObject({"name": name, "kind": kind}))

            return tables

        # there is no additional hierarchies in SQLite databases. If we get to this point
        # it means the path is invalid.
        raise ValueError(f"Path length must be at most 1, but got {len(path)}. Path: {path}")

    def list_fields(self, path: list[ObjectSchema]):
        if len(path) != 2:
            raise ValueError(f"Path length must be 2, but got {len(path)}. Path: {path}")

        schema, table = path
        if schema.kind != "schema" or table.kind not in ["table", "view"]:
            raise ValueError(
                f"Path must include a schema and a table/view in this order. Path: {path}"
            )

        # https://www.sqlite.org/pragma.html#pragma_table_info
        res = self.conn.cursor().execute(f"PRAGMA {schema.name}.table_info({table.name});")
        fields: list[ConnectionObjectFields] = []
        for _, name, dtype, _, _, _ in res.fetchall():
            fields.append(ConnectionObjectFields({"name": name, "dtype": dtype}))

        return fields

    def disconnect(self):
        self.conn.close()

    def preview_object(self, path: list[ObjectSchema], var_name: str | None = None):
        try:
            import pandas as pd
        except ImportError as e:
            raise ModuleNotFoundError("Pandas is required for previewing SQLite tables.") from e

        if len(path) != 2:
            raise ValueError(f"Path length must be 2, but got {len(path)}. Path: {path}")

        schema, table = path
        if schema.kind != "schema" or table.kind not in ["table", "view"]:
            raise ValueError(
                f"Path must include a schema and a table/view in this order. Path: {path}"
            )

        sql_string = f"SELECT * FROM {schema.name}.{table.name} LIMIT 1000;"
        var_name = var_name or "conn"
        return (
            pd.read_sql(
                sql_string,
                self.conn,
            ),
            f'# {table.name} = pd.read_sql("""{sql_string}""", {var_name}) # where {var_name} is your connection variable',
        )

    def list_object_types(self):
        return {
            "table": ConnectionObjectInfo({"contains": "data", "icon": None}),
            "view": ConnectionObjectInfo({"contains": "data", "icon": None}),
            "schema": ConnectionObjectInfo({"contains": None, "icon": None}),
            "database": ConnectionObjectInfo({"contains": None, "icon": None}),
        }


class SQLAlchemyConnection(Connection):
    """Support for SQLAlchemy connections to databases."""

    def __init__(self, conn: sqlalchemy.Engine):
        self.conn = conn
        self.display_name = f"SQLAlchemy ({conn.name})"
        self.host = conn.url.render_as_string(hide_password=False)
        self.type = "SQLAlchemy"
        self.code = (
            "import sqlalchemy\n"
            f"engine = sqlalchemy.create_engine({self.host!r})\n"
            "%connection_show engine\n"
        )

    def list_objects(self, path: list[ObjectSchema]):
        try:
            import sqlalchemy
        except ImportError as e:
            raise ModuleNotFoundError(
                "SQLAlchemy is required for listing objects in SQLAlchemy connections."
            ) from e

        if len(path) == 0:
            # we at the root of the database so we return the list of schemas
            schemas = sqlalchemy.inspect(self.conn).get_schema_names()
            return [ConnectionObject({"name": name, "kind": "schema"}) for name in schemas]

        if len(path) == 1:
            # we must have a schema on the path. and we return the list of tables and views
            # in that schema
            schema = path[0]
            if schema.kind != "schema":
                raise ValueError(
                    f"Invalid path. Expected it to include a schema, but got '{schema.kind}'. Path: {path}"
                )

            tables = sqlalchemy.inspect(self.conn).get_table_names(schema.name)
            views = sqlalchemy.inspect(self.conn).get_view_names(schema.name)
            return [ConnectionObject({"name": name, "kind": "table"}) for name in tables] + [
                ConnectionObject({"name": name, "kind": "view"}) for name in views
            ]

        raise ValueError(f"Path length must be at most 1, but got {len(path)}. Path: {path}")

    def list_fields(self, path: list[ObjectSchema]):
        try:
            import sqlalchemy
        except ImportError as e:
            raise ModuleNotFoundError(
                "SQLAlchemy is required for listing fields in SQLAlchemy connections."
            ) from e

        self._check_table_path(path)

        schema, table = path
        fields = sqlalchemy.inspect(self.conn).get_columns(
            schema_name=schema.name, table_name=table.name
        )
        return [
            ConnectionObjectFields({"name": field["name"], "dtype": str(field["type"])})
            for field in fields
        ]

    def list_object_types(self):
        return {
            "table": ConnectionObjectInfo({"contains": "data", "icon": None}),
            "view": ConnectionObjectInfo({"contains": "data", "icon": None}),
            "schema": ConnectionObjectInfo({"contains": None, "icon": None}),
            "database": ConnectionObjectInfo({"contains": None, "icon": None}),
        }

    def preview_object(self, path: list[ObjectSchema], var_name: str | None = None):
        try:
            import sqlalchemy
        except ImportError as e:
            raise ModuleNotFoundError(
                "SQLAlchemy is required for previewing objects in SQLAlchemy connections."
            ) from e

        try:
            import pandas as pd
        except ImportError as e:
            raise ModuleNotFoundError("Pandas is required for previewing SQLAlchemy tables.") from e

        self._check_table_path(path)
        schema, table = path

        table = sqlalchemy.Table(
            table.name, sqlalchemy.MetaData(), autoload_with=self.conn, schema=schema.name
        )
        stmt = sqlalchemy.sql.select(table).limit(1000)
        var_name = var_name or "conn"
        sql_string = f"""# table = sqlalchemy.Table(
        #    {table.name!r}, sqlalchemy.MetaData(), autoload_with={var_name}, schema={schema.name!r}
        # ) # where {var_name} is your connection variable
        # {table.name} = pd.read_sql(sqlalchemy.sql.select(table), {var_name}.connect())
        """
        # using conn.connect() is safer then using the conn directly and is also supported
        # with older pandas versions such as 1.5
        return pd.read_sql(stmt, self.conn.connect()), sql_string

    def disconnect(self):
        self.conn.dispose()

    def _check_table_path(self, path: list[ObjectSchema]):
        if len(path) != 2:
            raise ValueError(
                f"Invalid path. Length path ({len(path)}) expected to be 2. Path: {path}"
            )

        schema, table = path
        if schema.kind != "schema" or table.kind not in ["table", "view"]:
            raise ValueError(
                f"Invalid path. Expected path to contain a schema and a table/view. But got schema.kind={schema.kind} and table.kind={table.kind}",
            )


class DuckDBConnection(Connection):
    """Support for DuckDB connections to databases."""

    def __init__(self, conn: Any):
        self.conn = conn
        self.icon = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAABhGlDQ1BJQ0MgcHJvZmlsZQAAKJF9kT1Iw0AcxV9TpSoVETuIOGSoThZFRRy1CkWoEGqFVh1MLv0QmjQkKS6OgmvBwY/FqoOLs64OroIg+AHi5uak6CIl/i8ptIjx4Lgf7+497t4BQq3ENKttDNB020wl4mImuyKGXhFELzoRwqjMLGNWkpLwHV/3CPD1Lsaz/M/9ObrVnMWAgEg8wwzTJl4nntq0Dc77xBFWlFXic+IRky5I/Mh1xeM3zgWXBZ4ZMdOpOeIIsVhoYaWFWdHUiCeJo6qmU76Q8VjlvMVZK1VY4578heGcvrzEdZqDSGABi5AgQkEFGyjBRoxWnRQLKdqP+/gHXL9ELoVcG2DkmEcZGmTXD/4Hv7u18hPjXlI4DrS/OM7HEBDaBepVx/k+dpz6CRB8Bq70pr9cA6Y/Sa82tegR0LMNXFw3NWUPuNwB+p8M2ZRdKUhTyOeB9zP6pizQdwt0rXq9NfZx+gCkqavkDXBwCAwXKHvN590drb39e6bR3w873XKRRkNWkgAAAAZiS0dEAP8A/wD/oL2nkwAAAAlwSFlzAAALEwAACxMBAJqcGAAAAAd0SU1FB+UDEQkIMbOO2wYAAARWSURBVGje1drZb1RVHAfwT2cKNC2lBSlYlM1gwCLFyqIiRBYTE5QHjUQIQlwSDDEmLvEPMD4RCUFjjD64vBjjg+HNF9Mqq6AiCqFhi0ETrKRAWtqylfb4MGdwrO10WqZ2+k1+D3PvnZPf99zz22+RfyOJxdiA5ZgSr/+JA2hEFeZjGsrj/ctoQSs6MQbjUBLvX8V5nMExHMFxXESQJ4zHW2iKi/Ym3Vnu5So3cAEHsQ0rMzbilpT/DF15UHCg0o56bETlYJRPxJ0fDuUz5RoasBqjBkJgCc6mFxpfKUybOqxEWrAd1bkSeD/95/n3CpufG1blM22tAXW5EDiKMHas8MYrBaF8pjRGb5gVFxDuvkuYPavgCAScxop+CVSOK0jl03Is23E6WsCKZ0pDb4adxALcr/AxM7r8+mjkN2NAYz7D+RDjBTzWM4hVoWiEEKjA6zFzuElg/q2smExSWkp5OSVjKBr6rViGNekfxZg60BWKk9wzm0dXsHgBd1QzejRt7Zz+jd37+W4PTX8NCYFR2ISdaBNT3Jy9wczpwo6tQtNJofuSEDqE0B6lIyWdF4Vf9wmbnxfGlg2JR2rDqjSjnAksfUj4aVdUtk0IrVmkXbh2Qfj0A+H2SUNCYluaQGMuf1i8QDjxc1S+NUe5lCL6xSepJDHPBA5iYhLP4s5sh27SRD58j4ULY9I9EARqarhyJWUbeUQJvknEMjArNjzDI0tjLTWYgiPBSy9y37y8EqhEbTGuZ3vqtgmsX0siOYjdT6ObKVNY+xSHj6QuFRWx/mnqaunu/ufRjsupN7X/ANc7s3tw1BTHArxPzJtLzezM4D14rFxGRQWtrSkCa55g3boebzZwqYWtO3jnXTqzk5iRiNGtT9TMoawsD8lGN9OnUT0541pXVD5TuhhXwZuv8vAD/a5alchoffSKyVUxXucBZaVUVuZGtrKSJQ/2b8gJBYyuHGwuEZtOfeJcc37Of9pAW1py65Ocb2b3vn6fvJpAc7YnGo/T0ZGHfDXB73/QdK7H9iX/K+ebeXsrPxzqd9Xm4phK9F3xH6PxBIsGE8R64Ns9KQ8EIfDVTk6doiu+4SKphHDv9xw6nNMROgNbov33GbZfe1noah1ACtFT2oSzJ4W62rymEjewJREbrVlP5udfsmtvTL4H40G7+ehjfjmaVxtvibqbGBOjEZnMpdlsG8nptFgctI3EgibtHMtjibZqBJSUYmvlyXRJmcammJkOaDeSSaG0VCgvF0rGCEVFQ97guh5nCb0OOepHQIeuPrOt0hOPR/dUqMq3RB37Pt5xuFCoBLbnEo2qYyN1RDR3+0JdbGmPiPZ6X1gRhwsFP+DIhuW59o2Gc8SUy3FqyNOQe0iGfLmgOnqAFgU4Zh1IV3h13JlrCmjQPZiO2MYYEdsN86cGt1LplmNR3LFlmBV7TMn+mg2xnXkae/A1fuyZmP0fBDLXmIA5qMVczIjFxpB/bvM3btCMj2nDIuQAAAAASUVORK5CYII="

        db_list = conn.execute("PRAGMA database_list;").fetchall()
        databases = ", ".join([row[1] for row in db_list])

        self.host = db_list[0][2]  # pragma database_list returns (seq, name, file)
        if self.host == "" or self.host is None:
            self.host = ":memory:"

        self.display_name = f"DuckDB ({databases})"
        self.type = "DuckDB"

        # DuckDB allows attaching other databases, thus we can't really get to the exact same
        # state. But we can at least show how to connect to the initial database.
        self.code = (
            f"import duckdb\nconn = duckdb.connect(database={self.host!r})\n%connection_show conn\n"
        )

    def list_objects(self, path: list[ObjectSchema]):
        if len(path) == 0:
            # we are at the root of the connection. DuckDB allows a connection to attach to multiple
            # databases. so we return a list of 'catalogs'.
            res = self.conn.execute(
                "SELECT DISTINCT catalog_name FROM information_schema.schemata WHERE catalog_name NOT IN ('system', 'temp');"
            )

            return [
                ConnectionObject({"name": name, "kind": "catalog"}) for (name,) in res.fetchall()
            ]

        if len(path) == 1:
            # We must have a catalog on the path, and we return the list of schemas in that catalog.
            catalog = path[0]
            if catalog.kind != "catalog":
                raise ValueError(
                    f"Invalid path. Expected it to include a catalog, but got '{catalog.kind}'. Path: {path}"
                )

            res = self.conn.execute(
                """
                SELECT DISTINCT schema_name FROM information_schema.schemata
                WHERE catalog_name = ?;
                """,
                (catalog.name,),
            )

            return [
                ConnectionObject({"name": name, "kind": "schema"}) for (name,) in res.fetchall()
            ]

        if len(path) == 2:
            # Query for tables and views in the catalog/ schema
            catalog, schema = path
            if catalog.kind != "catalog" or schema.kind != "schema":
                raise ValueError(
                    f"Path must include a catalog and a schema in this order. Path: {path}"
                )

            res = self.conn.execute(
                """
                SELECT table_name, table_type
                FROM information_schema.tables
                WHERE table_schema = ? AND table_catalog = ?
                """,
                (schema.name, catalog.name),
            )

            tables: list[ConnectionObject] = []
            for name, table_type in res.fetchall():
                # Convert DuckDB table types to our standard types
                kind = "view" if table_type == "VIEW" else "table"
                tables.append(ConnectionObject({"name": name, "kind": kind}))

            return tables

        # DuckDB doesn't have deeper hierarchies. If we get to this point
        # it means the path is invalid.
        raise ValueError(f"Path length must be at most 2, but got {len(path)}. Path: {path}")

    def list_fields(self, path: list[ObjectSchema]):
        if len(path) != 3:
            raise ValueError(f"Path length must be 3, but got {len(path)}. Path: {path}")

        catalog, schema, table = path
        if (
            schema.kind != "schema"
            or table.kind not in ["table", "view"]
            or catalog.kind != "catalog"
        ):
            raise ValueError(
                f"Path must include a catalog, a schema and a table/view in this order. Path: {path}"
            )

        # Query for column information
        res = self.conn.execute(
            """
            SELECT column_name, data_type
            FROM information_schema.columns
            WHERE table_schema = ? AND table_name = ? AND table_catalog = ?
            ORDER BY ordinal_position;
            """,
            (schema.name, table.name, catalog.name),
        )

        return [
            ConnectionObjectFields({"name": name, "dtype": dtype}) for name, dtype in res.fetchall()
        ]

    def preview_object(self, path: list[ObjectSchema], var_name: str | None = None):
        if len(path) != 3:
            raise ValueError(f"Path length must be 3, but got {len(path)}. Path: {path}")

        catalog, schema, table = path
        if (
            schema.kind != "schema"
            or table.kind not in ["table", "view"]
            or catalog.kind != "catalog"
        ):
            raise ValueError(
                f"Path must include a catalog, a schema and a table/view in this order. Path: {path}"
            )

        # Use DuckDB's native pandas integration via .df() method
        query = f'SELECT * FROM "{catalog.name}"."{schema.name}"."{table.name}" LIMIT 1000'
        var_name = var_name or "conn"
        return (
            self.conn.execute(query).df(),
            f"# {table.name} = {var_name}.execute({query!r}).df() # where {var_name} is your connection variable",
        )

    def list_object_types(self):
        return {
            "table": ConnectionObjectInfo({"contains": "data", "icon": None}),
            "view": ConnectionObjectInfo({"contains": "data", "icon": None}),
            "schema": ConnectionObjectInfo({"contains": None, "icon": None}),
        }

    def disconnect(self):
        self.conn.close()  # type: ignore


class GoogleBigQueryConnection(Connection):
    """Support for Google BigQuery client connections."""

    def __init__(self, conn: Any):
        self.conn = conn

        if importlib.util.find_spec("db_dtypes") is None:
            warnings.warn(
                "db_dtypes is not installed and it's required for previewing tables from Google BigQuery connections. ",
                category=ConnectionWarning,
                stacklevel=1,
            )

        if conn.project is None:
            raise UnsupportedConnectionError("BigQuery client must have a project set.")

        self.host = conn.project
        self.display_name = f"Google BigQuery ({conn.project})"
        self.type = "GoogleBigQuery"
        self.code = (
            "from google.cloud import bigquery\n"
            f"client = bigquery.Client(project={conn.project!r})\n"
            "%connection_show client\n"
        )

        self.icon = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNHB4IiBoZWlnaHQ9IjI0cHgiIHZpZXdCb3g9IjAgMCAyNCAyNCI+PGRlZnM+PHN0eWxlPi5jbHMtMXtmaWxsOiNhZWNiZmE7fS5jbHMtMSwuY2xzLTIsLmNscy0ze2ZpbGwtcnVsZTpldmVub2RkO30uY2xzLTJ7ZmlsbDojNjY5ZGY2O30uY2xzLTN7ZmlsbDojNDI4NWY0O308L3N0eWxlPjwvZGVmcz48dGl0bGU+SWNvbl8yNHB4X0JpZ1F1ZXJ5X0NvbG9yPC90aXRsZT48ZyBkYXRhLW5hbWU9IlByb2R1Y3QgSWNvbnMiPjxnID48cGF0aCBjbGFzcz0iY2xzLTEiIGQ9Ik02LjczLDEwLjgzdjIuNjNBNC45MSw0LjkxLDAsMCwwLDguNDQsMTUuMlYxMC44M1oiLz48cGF0aCBjbGFzcz0iY2xzLTIiIGQ9Ik05Ljg5LDguNDF2Ny41M0E3LjYyLDcuNjIsMCwwLDAsMTEsMTYsOCw4LDAsMCwwLDEyLDE2VjguNDFaIi8+PHBhdGggY2xhc3M9ImNscy0xIiBkPSJNMTMuNjQsMTEuODZ2My4yOWE1LDUsMCwwLDAsMS43LTEuODJWMTEuODZaIi8+PHBhdGggY2xhc3M9ImNscy0zIiBkPSJNMTcuNzQsMTYuMzJsLTEuNDIsMS40MmEuNDIuNDIsMCwwLDAsMCwuNmwzLjU0LDMuNTRhLjQyLjQyLDAsMCwwLC41OSwwbDEuNDMtMS40M2EuNDIuNDIsMCwwLDAsMC0uNTlsLTMuNTQtMy41NGEuNDIuNDIsMCwwLDAtLjYsMCIvPjxwYXRoIGNsYXNzPSJjbHMtMiIgZD0iTTExLDJhOSw5LDAsMSwwLDksOSw5LDksMCwwLDAtOS05bTAsMTUuNjlBNi42OCw2LjY4LDAsMSwxLDE3LjY5LDExLDYuNjgsNi42OCwwLDAsMSwxMSwxNy42OSIvPjwvZz48L2c+PC9zdmc+"

    def list_objects(self, path: list[ObjectSchema]):
        if len(path) == 0:
            datasets = self.conn.list_datasets(project=self.conn.project)
            return [
                ConnectionObject({"name": dataset.dataset_id, "kind": "dataset"})
                for dataset in datasets
            ]

        if len(path) == 1:
            dataset = path[0]
            if dataset.kind != "dataset":
                raise ValueError(
                    f"Invalid path. Expected it to include a dataset, but got '{dataset.kind}'. Path: {path}",
                )

            dataset_identifier = self._dataset_identifier(dataset.name)
            tables = self.conn.list_tables(dataset_identifier)

            objects: list[ConnectionObject] = []
            for table in tables:
                table_kind = (
                    "view" if table.table_type in {"VIEW", "MATERIALIZED_VIEW"} else "table"
                )
                objects.append(ConnectionObject({"name": table.table_id, "kind": table_kind}))

            return objects

        raise ValueError(f"Path length must be at most 1, but got {len(path)}. Path: {path}")

    def list_fields(self, path: list[ObjectSchema]):
        dataset, table = self._validate_table_path(path)
        table_obj = self._get_table(dataset.name, table.name)
        return [
            ConnectionObjectFields({"name": field.name, "dtype": field.field_type})
            for field in table_obj.schema
        ]

    def preview_object(self, path: list[ObjectSchema], var_name: str | None = None):
        dataset, table = self._validate_table_path(path)
        table_ref = self._table_identifier(dataset.name, table.name)
        var_name = var_name or "conn"
        table_obj = self._get_table(dataset.name, table.name)

        if self._is_view(table, table_obj):
            query = f"SELECT * FROM `{table_ref}` LIMIT 1000"
            result = self.conn.query(query).to_dataframe()
            sql_string = (
                f"# {table.name} = {var_name}.query({query!r}).to_dataframe()"
                f" # where {var_name} is your connection variable"
            )
        else:
            rows = self.conn.list_rows(table_ref, max_results=1000)
            result = rows.to_dataframe()
            sql_string = (
                f"# {table.name} = {var_name}.list_rows({table_ref!r}, max_results=1000).to_dataframe()"
                f" # where {var_name} is your connection variable"
            )

        return result, sql_string

    def list_object_types(self):
        return {
            "dataset": ConnectionObjectInfo({"contains": None, "icon": None}),
            "table": ConnectionObjectInfo({"contains": "data", "icon": None}),
            "view": ConnectionObjectInfo({"contains": "data", "icon": None}),
        }

    def disconnect(self):
        self.conn.close()

    def _dataset_identifier(self, dataset_name: str) -> str:
        if "." in dataset_name or ":" in dataset_name:
            return dataset_name
        return f"{self.conn.project}.{dataset_name}"

    def _table_identifier(self, dataset_name: str, table_name: str) -> str:
        dataset_identifier = self._dataset_identifier(dataset_name)
        return f"{dataset_identifier}.{table_name}"

    def _get_table(self, dataset_name: str, table_name: str):
        table_ref = self._table_identifier(dataset_name, table_name)
        return self.conn.get_table(table_ref)

    def _validate_table_path(self, path: list[ObjectSchema]) -> tuple[ObjectSchema, ObjectSchema]:
        if len(path) != 2:
            raise ValueError(
                f"Invalid path. Expected length 2 for dataset/table, but got {len(path)}. Path: {path}"
            )

        dataset, table = path
        if dataset.kind != "dataset" or table.kind not in ["table", "view"]:
            raise ValueError(
                f"Path must include a dataset and a table/view in this order. Path: {path}"
            )
        return dataset, table

    def _is_view(self, table: ObjectSchema, table_obj: Any) -> bool:
        if table.kind == "view":
            return True
        table_type = getattr(table_obj, "table_type", "")
        return table_type.upper() in {"VIEW", "MATERIALIZED_VIEW"}


class SnowflakeConnection(Connection):
    """Support for Snowflake Connection connections to databases."""

    def __init__(self, conn: Any):
        self.conn = conn
        self.icon = "data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjQiIGhlaWdodD0iNjQiIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHBhdGggZD0iTTYxLjA2MzIgMjguMjk2NEw1My43Mzg1IDMyLjQzOTVMNjEuMDYzMiAzNi41ODI1QzYyLjkyNTUgMzcuNjMwNSA2My41NDYyIDM5Ljk0NTggNjIuNDc4NSA0MS43NDkyQzYxLjQxMDkgNDMuNTUyNyA1OS4wNTIgNDQuMTYxOSA1Ny4xODk4IDQzLjEzODRMNDQuMDU0OCAzNS43Mjk2QzQzLjE4NTggMzUuMjQyMSA0Mi41NjUxIDM0LjQ2MjMgNDIuMjkxOSAzMy41ODQ5QzQyLjE2NzggMzMuMTcwNiA0Mi4wOTMzIDMyLjc1NjMgNDIuMTE4MSAzMi4zNjYzQzQyLjExODEgMzIuMDczOSA0Mi4xNjc4IDMxLjc4MTQgNDIuMjQyMyAzMS40NjQ2QzQyLjUxNTQgMzAuNTM4NSA0My4xMTEzIDI5LjcwOTkgNDQuMDMgMjkuMTk4MUw1Ny4xNjUgMjEuNzg5M0M1OS4wMDI0IDIwLjc0MTMgNjEuMzg2IDIxLjM3NSA2Mi40NTM3IDIzLjE3ODVDNjMuNTIxNCAyNC45ODE5IDYyLjkwMDYgMjcuMjk3MiA2MS4wMzg0IDI4LjM0NTFMNjEuMDYzMiAyOC4yOTY0Wk01NC4xMTA5IDQ4LjM3ODFMNDAuOTc2IDQwLjk2OTNDNDAuMjgwNyA0MC41Nzk0IDM5LjQ4NjIgNDAuNDA4OCAzOC43NDEzIDQwLjQ4MTlDMzYuNzMwMSA0MC42MjgxIDM1LjE2NTggNDIuMjYxIDM1LjE2NTggNDQuMjM1MVY1OS4wNTI3QzM1LjE2NTggNjEuMTQ4NiAzNi44NzkxIDYyLjgzMDIgMzkuMDM5MiA2Mi44MzAyQzQxLjE5OTQgNjIuODMwMiA0Mi45MTI3IDYxLjE0ODYgNDIuOTEyNyA1OS4wNTI3VjUwLjc2NjVMNTAuMjYyMyA1NC45MDk2QzUyLjA5OTcgNTUuOTU3NSA1NC40ODM0IDU1LjM0ODMgNTUuNTUxIDUzLjU0NDhDNTYuNjE4NyA1MS43NDEzIDU1Ljk5OCA0OS40MjYxIDU0LjEzNTcgNDguMzc4MUg1NC4xMTA5Wk0zOC45NjQ4IDMzLjkwMTdMMzMuNTAyMiAzOS4yMzlDMzMuMzUzMiAzOS4zODUyIDMzLjA1NTMgMzkuNTMxNCAzMi44MDcgMzkuNTMxNEgzMS4xOTNDMzAuOTY5NiAzOS41MzE0IDMwLjY3MTYgMzkuNDA5NiAzMC40OTc4IDM5LjIzOUwyNS4wMzUzIDMzLjkwMTdDMjQuODg2MyAzMy43NTU1IDI0Ljc2MjEgMzMuNDM4NyAyNC43NjIxIDMzLjI0MzdWMzEuNjg0QzI0Ljc2MjEgMzEuNDY0NiAyNC44ODYzIDMxLjE3MjIgMjUuMDM1MyAzMS4wMDE2TDMwLjQ5NzggMjUuNjY0M0MzMC42NDY4IDI1LjUxODEgMzAuOTY5NiAyNS4zOTYyIDMxLjE5MyAyNS4zOTYySDMyLjgwN0MzMy4wMzA0IDI1LjM5NjIgMzMuMzI4NCAyNS41MTgxIDMzLjUwMjIgMjUuNjY0M0wzOC45NjQ4IDMxLjAwMTZDMzkuMTEzNyAzMS4xNDc4IDM5LjIzNzkgMzEuNDY0NiAzOS4yMzc5IDMxLjY4NFYzMy4yNDM3QzM5LjIzNzkgMzMuNDYzMSAzOS4xMTM3IDMzLjc1NTUgMzguOTY0OCAzMy45MDE3Wk0zNC41OTQ3IDMyLjQxNTFDMzQuNTk0NyAzMi4xOTU4IDM0LjQ3MDYgMzEuOTAzMyAzNC4yOTY4IDMxLjczMjdMMzIuNzA3NiAzMC4xOTczQzMyLjU1ODcgMzAuMDUxMSAzMi4yMzU5IDI5LjkyOTIgMzIuMDEyNCAyOS45MjkySDMxLjkzNzlDMzEuNzE0NSAyOS45MjkyIDMxLjQxNjUgMzAuMDUxMSAzMS4yNjc1IDMwLjE5NzNMMjkuNjc4NCAzMS43MzI3QzI5LjUyOTQgMzEuOTAzMyAyOS40MDUzIDMyLjE5NTggMjkuNDA1MyAzMi40MTUxVjMyLjQ2MzhDMjkuNDA1MyAzMi42ODMyIDI5LjUyOTQgMzIuOTc1NiAyOS42Nzg0IDMzLjEyMTlMMzEuMjY3NSAzNC42NTcyQzMxLjQxNjUgMzQuODAzNSAzMS43MzkzIDM0LjkyNTMgMzEuOTM3OSAzNC45MjUzSDMyLjAxMjRDMzIuMjM1OSAzNC45MjUzIDMyLjUzMzggMzQuODAzNSAzMi43MDc2IDM0LjY1NzJMMzQuMjk2OCAzMy4xMjE5QzM0LjQ0NTcgMzIuOTc1NiAzNC41OTQ3IDMyLjY1ODggMzQuNTk0NyAzMi40NjM4VjMyLjQxNTFaTTkuODg5MDkgMTYuNDc2NEwyMy4wMjQgMjMuODg1MkMyMy43MTkzIDI0LjI3NTIgMjQuNTEzOCAyNC40NDU4IDI1LjI1ODcgMjQuMzcyNkMyNy4yNjk5IDI0LjIyNjQgMjguODM0MiAyMi41OTM2IDI4LjgzNDIgMjAuNTk1MVY1Ljc3NzUxQzI4LjgzNDIgMy43MDU5NyAyNy4wOTYxIDIgMjQuOTYwOCAyQzIyLjgyNTQgMiAyMS4wODczIDMuNjgxNiAyMS4wODczIDUuNzc3NTFWMTQuMDYzN0wxMy43Mzc3IDkuOTIwNkMxMS45MDAzIDguODcyNjQgOS41NDE0NyA5LjUwNjI5IDguNDQ4OTcgMTEuMzA5N0M3LjM4MTI4IDEzLjExMzIgOC4wMDIwMyAxNS40Mjg1IDkuODY0MjYgMTYuNDc2NEg5Ljg4OTA5Wk0zOC43NDEzIDI0LjM5N0MzOS40ODYyIDI0LjQ0NTggNDAuMjgwNyAyNC4yOTk1IDQwLjk3NiAyMy45MDk2TDU0LjExMDkgMTYuNTAwOEM1NS45NzMxIDE1LjQ1MjggNTYuNTkzOSAxMy4xMzc2IDU1LjUyNjIgMTEuMzM0MUM1NC40NTg1IDkuNTMwNjYgNTIuMDk5NyA4LjkyMTM4IDUwLjIzNzUgOS45NDQ5N0w0Mi44ODc5IDE0LjA4OFY1LjgwMTg5QzQyLjg4NzkgMy43MzAzNCA0MS4xNDk4IDIuMDI0MzcgMzkuMDE0NCAyLjAyNDM3QzM2Ljg3OTEgMi4wMjQzNyAzNS4xNDEgMy43MDU5NyAzNS4xNDEgNS44MDE4OVYyMC42MTk1QzM1LjE0MSAyMi42MTc5IDM2LjcwNTIgMjQuMjUwOCAzOC43MTY1IDI0LjM5N0gzOC43NDEzWk0yNS4yODM2IDQwLjQ4MTlDMjQuNTM4NyA0MC40MDg4IDIzLjc0NDEgNDAuNTc5NCAyMy4wNDg5IDQwLjk2OTNMOS45MTM5MiA0OC4zNzgxQzguMDc2NTIgNDkuNDI2MSA3LjQzMDk1IDUxLjc0MTMgOC40OTg2MyA1My41NDQ4QzkuNTY2MzEgNTUuMzQ4MyAxMS45MjUxIDU1Ljk1NzUgMTMuNzg3NCA1NC45MDk2TDIxLjEzNyA1MC43NjY1VjU5LjA1MjdDMjEuMTM3IDYxLjE0ODYgMjIuODc1MSA2Mi44MzAyIDI1LjAxMDQgNjIuODMwMkMyNy4xNDU4IDYyLjgzMDIgMjguODgzOSA2MS4xNDg2IDI4Ljg4MzkgNTkuMDUyN1Y0NC4yMzUxQzI4Ljg4MzkgNDIuMjM2NiAyNy4yOTQ4IDQwLjYwMzggMjUuMzA4NCA0MC40ODE5SDI1LjI4MzZaTTIxLjcwODEgMzMuNTYwNUMyMS44MzIyIDMzLjE0NjIgMjEuODgxOSAzMi43MzE5IDIxLjg4MTkgMzIuMzQyQzIxLjg4MTkgMzIuMDQ5NSAyMS44MzIyIDMxLjc1NzEgMjEuNzMyOSAzMS40NDAzQzIxLjQ4NDYgMzAuNTE0MSAyMC44NjM4IDI5LjY4NTUgMTkuOTQ1MSAyOS4xNzM3TDYuODEwMiAyMS43NjQ5QzQuOTQ3OTcgMjAuNzE3IDIuNTg5MTQgMjEuMzUwNiAxLjUyMTQ2IDIzLjE1NDFDMC40NTM3NzcgMjQuOTU3NSAxLjA3NDUzIDI3LjI3MjggMi45MzY3NiAyOC4zMjA4TDEwLjI2MTUgMzIuNDYzOEwyLjkzNjc2IDM2LjYwNjlDMS4wNzQ1MyAzNy42NTQ5IDAuNDUzNzc3IDM5Ljk3MDEgMS41MjE0NiA0MS43NzM2QzIuNTg5MTQgNDMuNTc3IDQuOTQ3OTcgNDQuMTg2MyA2LjgxMDIgNDMuMTYyN0wxOS45NDUxIDM1Ljc1MzlDMjAuODM5IDM1LjI2NjUgMjEuNDM0OSAzNC40ODY2IDIxLjcwODEgMzMuNjA5M1YzMy41NjA1WiIgZmlsbD0iIzI5QjVFOCIvPgo8L3N2Zz4K"

        try:
            cursor = conn.cursor()
            cursor.execute("SELECT CURRENT_ACCOUNT()")
            self.host = cursor.fetchone()[0]
        except Exception:
            self.host = "<unknown>"

        self.display_name = f"Snowflake ({self.host})"
        self.type = "Snowflake"
        self.code = self._make_code()

    def list_objects(self, path: list[ObjectSchema]):
        if len(path) == 0:
            res = self.conn.cursor().execute("SHOW DATABASES;")
            return [
                ConnectionObject({"name": row[1], "kind": "database"}) for row in res.fetchall()
            ]

        if len(path) == 1:
            database = path[0]
            res = self.conn.cursor().execute(f"SHOW SCHEMAS in DATABASE {database.name}")
            return [ConnectionObject({"name": row[1], "kind": "schema"}) for row in res.fetchall()]

        if len(path) == 2:
            database, schema = path
            tables = self.conn.cursor().execute(
                f"SHOW TABLES in SCHEMA {database.name}.{schema.name}"
            )
            views = self.conn.cursor().execute(
                f"SHOW VIEWS in SCHEMA {database.name}.{schema.name}"
            )
            return [
                ConnectionObject({"name": row[1], "kind": "table"}) for row in tables.fetchall()
            ] + [ConnectionObject({"name": row[1], "kind": "view"}) for row in views.fetchall()]

        raise ValueError(f"Path length must be at most 2, but got {len(path)}. Path: {path}")

    def list_fields(self, path):
        if len(path) != 3:
            raise ValueError(f"Path length must be 3, but got {len(path)}. Path: {path}")

        database, schema, table = path

        res = self.conn.cursor().execute(
            f"SHOW COLUMNS IN {database.name}.{schema.name}.{table.name}"
        )
        return [
            ConnectionObjectFields({"name": row[2], "dtype": json.loads(row[3])["type"]})
            for row in res.fetchall()
        ]

    def preview_object(self, path: list[ObjectSchema], var_name: str | None = None):
        if len(path) != 3:
            raise ValueError(f"Path length must be 3, but got {len(path)}. Path: {path}")

        database, schema, table = path

        query = f'SELECT * FROM "{database.name}"."{schema.name}"."{table.name}" LIMIT 1000;'
        var_name = var_name or "conn"
        preview = self.conn.cursor().execute(query).fetch_pandas_all()
        sql = (
            f"# {table.name} = {var_name}.cursor().execute({query!r}).fetch_pandas_all()"
            f" # where {var_name} is your connection variable"
        )
        return preview, sql

    def list_object_types(self):
        return {
            "database": ConnectionObjectInfo({"contains": None, "icon": None}),
            "table": ConnectionObjectInfo({"contains": "data", "icon": None}),
            "view": ConnectionObjectInfo({"contains": "data", "icon": None}),
            "schema": ConnectionObjectInfo({"contains": None, "icon": None}),
        }

    def disconnect(self):
        self.conn.close()  # type: ignore

    def _make_code(self):
        args = ["account", "authenticator", "host", "user", "password", "port"]
        code = "import snowflake.connector\ncon = snowflake.connector.connect(\n"
        for arg in args:
            # snowflake-connector-python 5 dropped the private fields, 3 lacks some public ones
            val = getattr(self.conn, arg, None)
            if val is None:
                val = getattr(self.conn, f"_{arg}", None)
            if val is not None:
                val = repr(val)
                code += f"    {arg}={val},\n"
        code += ")\n"
        return code


class SQLServerConnection(Connection):
    """Support for SQL Server connections to databases."""

    def __init__(self, conn: Any):
        self.conn = conn

        try:
            self.host = self._fetch_one_value("SELECT @@SERVERNAME")
        except Exception:
            self.host = "<unknown>"

        self.database: str | None = None
        with contextlib.suppress(Exception):
            db_name = self._fetch_one_value("SELECT DB_NAME()")
            self.database = str(db_name) if db_name not in (None, "") else None

        self.type = "SQLServer" + (" (pyodbc)" if self._is_pyodbc() else " (pymssql)")
        self.display_name = f"{self.type} - {self.host}"

        self.code = self._make_code()
        self.icon = "data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNDgiIGhlaWdodD0iNDgiIHZpZXdCb3g9IjAgMCA0OCA0OCIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPGcgY2xpcC1wYXRoPSJ1cmwoI2NsaXAwXzg2NjZfNjYyNykiPgo8ZyBjbGlwLXBhdGg9InVybCgjY2xpcDFfODY2Nl82NjI3KSI+CjxtYXNrIGlkPSJtYXNrMF84NjY2XzY2MjciIHN0eWxlPSJtYXNrLXR5cGU6bHVtaW5hbmNlIiBtYXNrVW5pdHM9InVzZXJTcGFjZU9uVXNlIiB4PSIwIiB5PSIwIiB3aWR0aD0iNDgiIGhlaWdodD0iNDgiPgo8cGF0aCBkPSJNNDggMEgwVjQ4SDQ4VjBaIiBmaWxsPSJ3aGl0ZSIvPgo8L21hc2s+CjxnIG1hc2s9InVybCgjbWFzazBfODY2Nl82NjI3KSI+CjxwYXRoIGQ9Ik0yMy45OTgyIDMzLjZDMzQuNjAxOSAzMy42IDQzLjE5ODIgMzYuODIzNCA0My4xOTgyIDQwLjhWMjYuMzk5OEM0My4xOTgyIDIyLjQyMzQgMzQuNjAxOSAxOS4xOTk4IDIzLjk5ODIgMTkuMTk5OEgxOS4xOTgyVjMzLjZIMjMuOTk4MloiIGZpbGw9InVybCgjcGFpbnQwX2xpbmVhcl84NjY2XzY2MjcpIi8+CjxwYXRoIGQ9Ik00My4xOTg4IDI2LjM5OThDNDMuMTk4OCAzMC4zNzYzIDM0LjYwMjggMzMuNTk5NyAyMy45OTg4IDMzLjU5OTdDMTcuNTMxOCAzMy41OTk3IDExLjgxMTYgMzIuNDAwOCA4LjMzMjY3IDMwLjU2MzJDNi40NDg4MyAyOS43MjggNC43OTg4MyAzMC45OTM2IDQuNzk4ODMgMzIuNzA5MVY0MC43OTk3QzQuNzk4ODMgNDQuNzc2MyAxMy4zOTUgNDcuOTk5NyAyMy45OTg4IDQ3Ljk5OTdDMzQuNjAyOCA0Ny45OTk3IDQzLjE5ODggNDQuNzc2MyA0My4xOTg4IDQwLjc5OTdWMjYuMzk5OFoiIGZpbGw9InVybCgjcGFpbnQxX3JhZGlhbF84NjY2XzY2MjcpIi8+CjxwYXRoIGQ9Ik00My4xOTg4IDI2LjM5OThDNDMuMTk4OCAzMC4zNzYzIDM0LjYwMjggMzMuNTk5NyAyMy45OTg4IDMzLjU5OTdDMTcuNTMxOCAzMy41OTk3IDExLjgxMTYgMzIuNDAwOCA4LjMzMjY3IDMwLjU2MzJDNi40NDg4MyAyOS43MjggNC43OTg4MyAzMC45OTM2IDQuNzk4ODMgMzIuNzA5MVY0MC43OTk3QzQuNzk4ODMgNDQuNzc2MyAxMy4zOTUgNDcuOTk5NyAyMy45OTg4IDQ3Ljk5OTdDMzQuNjAyOCA0Ny45OTk3IDQzLjE5ODggNDQuNzc2MyA0My4xOTg4IDQwLjc5OTdWMjYuMzk5OFoiIGZpbGw9InVybCgjcGFpbnQyX3JhZGlhbF84NjY2XzY2MjcpIi8+CjxwYXRoIGQ9Ik0yMy45OTg4IDBDMzQuNjAyNiAwIDQzLjE5ODkgMy4yMjM1NSA0My4xOTg5IDcuMlYxNS4zNTYyQzQzLjE5ODkgMTYuNDcxOSA0Mi4wMzYyIDE4LjQzMTMgMzkuNjYyMSAxNy40MzQ5QzM2LjE4MjYgMTUuNTk4MyAzMC40NjM5IDE0LjQgMjMuOTk4OCAxNC40QzEzLjM5NSAxNC40IDQuNzk4ODMgMTcuNjIzNSA0Ljc5ODgzIDIxLjZWNy4yQzQuNzk4ODMgMy4yMjM1NSAxMy4zOTUgMCAyMy45OTg4IDBaIiBmaWxsPSJ1cmwoI3BhaW50M19saW5lYXJfODY2Nl82NjI3KSIvPgo8cGF0aCBkPSJNMjMuOTk4OCAxNC4zOTk4QzEzLjM5NSAxNC4zOTk4IDQuNzk4ODMgMTEuMTc2MyA0Ljc5ODgzIDcuMTk5ODNWMjEuNTk5OEM0Ljc5ODgzIDI1LjU3NjMgMTMuMzk1IDI4LjggMjMuOTk4OCAyOC44SDI1LjE5ODhDMjcuMTg3MSAyOC44IDI4Ljc5ODkgMjcuMTg4IDI4Ljc5ODkgMjUuMTk5OFYxNy45OTk4QzI4Ljc5ODkgMTYuMDExNiAyNy4xODcxIDE0LjM5OTggMjUuMTk4OCAxNC4zOTk4SDIzLjk5ODhaIiBmaWxsPSJ1cmwoI3BhaW50NF9yYWRpYWxfODY2Nl82NjI3KSIvPgo8cGF0aCBkPSJNMjMuOTk4OCAxNC4zOTk4QzEzLjM5NSAxNC4zOTk4IDQuNzk4ODMgMTEuMTc2MyA0Ljc5ODgzIDcuMTk5ODNWMjEuNTk5OEM0Ljc5ODgzIDI1LjU3NjMgMTMuMzk1IDI4LjggMjMuOTk4OCAyOC44SDI1LjE5ODhDMjcuMTg3MSAyOC44IDI4Ljc5ODkgMjcuMTg4IDI4Ljc5ODkgMjUuMTk5OFYxNy45OTk4QzI4Ljc5ODkgMTYuMDExNiAyNy4xODcxIDE0LjM5OTggMjUuMTk4OCAxNC4zOTk4SDIzLjk5ODhaIiBmaWxsPSJ1cmwoI3BhaW50NV9yYWRpYWxfODY2Nl82NjI3KSIvPgo8L2c+CjwvZz4KPC9nPgo8ZGVmcz4KPGxpbmVhckdyYWRpZW50IGlkPSJwYWludDBfbGluZWFyXzg2NjZfNjYyNyIgeDE9IjM1Ljk5ODIiIHkxPSIxOS4xOTk4IiB4Mj0iMTUuOTMzNCIgeTI9IjM1LjgxOTQiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIj4KPHN0b3Agc3RvcC1jb2xvcj0iIzAwOTRGMCIvPgo8c3RvcCBvZmZzZXQ9IjAuMjQzMDQ3IiBzdG9wLWNvbG9yPSIjMDA3OEQ0Ii8+CjxzdG9wIG9mZnNldD0iMC41ODQ0MDQiIHN0b3AtY29sb3I9IiMyMDUyQ0IiLz4KPHN0b3Agb2Zmc2V0PSIwLjgzMDYzOSIgc3RvcC1jb2xvcj0iIzMxMkE5QSIvPgo8L2xpbmVhckdyYWRpZW50Pgo8cmFkaWFsR3JhZGllbnQgaWQ9InBhaW50MV9yYWRpYWxfODY2Nl82NjI3IiBjeD0iMCIgY3k9IjAiIHI9IjEiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiBncmFkaWVudFRyYW5zZm9ybT0idHJhbnNsYXRlKDMzLjU5ODggMjkuNTQ5OSkgcm90YXRlKDE0My41OTEpIHNjYWxlKDI5LjgyMTEgNTMuMDE1MikiPgo8c3RvcCBzdG9wLWNvbG9yPSIjM0JENUZGIi8+CjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzAwNzhENCIvPgo8L3JhZGlhbEdyYWRpZW50Pgo8cmFkaWFsR3JhZGllbnQgaWQ9InBhaW50Ml9yYWRpYWxfODY2Nl82NjI3IiBjeD0iMCIgY3k9IjAiIHI9IjEiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiBncmFkaWVudFRyYW5zZm9ybT0idHJhbnNsYXRlKDM5LjU5ODggMjcuNTk5Nykgcm90YXRlKDE0Ni4zMSkgc2NhbGUoMjUuOTYgNDMuNzk2KSI+CjxzdG9wIHN0b3AtY29sb3I9IiNERUNCRkYiIHN0b3Atb3BhY2l0eT0iMC45Ii8+CjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI0RFQ0JGRiIgc3RvcC1vcGFjaXR5PSIwIi8+CjwvcmFkaWFsR3JhZGllbnQ+CjxsaW5lYXJHcmFkaWVudCBpZD0icGFpbnQzX2xpbmVhcl84NjY2XzY2MjciIHgxPSIzMi4zOTg5IiB5MT0iMS4yIiB4Mj0iOS42NjgzNSIgeTI9IjI1Ljk0ODkiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIj4KPHN0b3Agc3RvcC1jb2xvcj0iIzBGQUZGRiIvPgo8c3RvcCBvZmZzZXQ9IjAuMTYyNzE0IiBzdG9wLWNvbG9yPSIjMDA5NEYwIi8+CjxzdG9wIG9mZnNldD0iMC41NjM4NzEiIHN0b3AtY29sb3I9IiMyMDUyQ0IiLz4KPHN0b3Agb2Zmc2V0PSIwLjc2NDI4MyIgc3RvcC1jb2xvcj0iIzMxMkE5QSIvPgo8L2xpbmVhckdyYWRpZW50Pgo8cmFkaWFsR3JhZGllbnQgaWQ9InBhaW50NF9yYWRpYWxfODY2Nl82NjI3IiBjeD0iMCIgY3k9IjAiIHI9IjEiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiBncmFkaWVudFRyYW5zZm9ybT0idHJhbnNsYXRlKDIzLjY2NzggMTIuMTQ4OCkgcm90YXRlKDEzNy41Mykgc2NhbGUoMjQuNjYwNiAzOC40MTE3KSI+CjxzdG9wIHN0b3AtY29sb3I9IiMzQkQ1RkYiLz4KPHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMDA3OEQ0Ii8+CjwvcmFkaWFsR3JhZGllbnQ+CjxyYWRpYWxHcmFkaWVudCBpZD0icGFpbnQ1X3JhZGlhbF84NjY2XzY2MjciIGN4PSIwIiBjeT0iMCIgcj0iMSIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiIGdyYWRpZW50VHJhbnNmb3JtPSJ0cmFuc2xhdGUoMjcuNTk4OSAxMC43OTk4KSByb3RhdGUoMTQ5LjAzNikgc2NhbGUoMjAuOTkxNCAzMy42MDA1KSI+CjxzdG9wIHN0b3AtY29sb3I9IiNERUNCRkYiIHN0b3Atb3BhY2l0eT0iMC45Ii8+CjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI0QxRDFGRiIgc3RvcC1vcGFjaXR5PSIwIi8+CjwvcmFkaWFsR3JhZGllbnQ+CjxjbGlwUGF0aCBpZD0iY2xpcDBfODY2Nl82NjI3Ij4KPHBhdGggZD0iTTAgMTIuOEMwIDguMzE5NTggMCA2LjA3OTM3IDAuODcxOTQ4IDQuMzY4MDhDMS42Mzg5MyAyLjg2Mjc4IDIuODYyNzggMS42Mzg5MyA0LjM2ODA4IDAuODcxOTQ4QzYuMDc5MzcgMCA4LjMxOTU4IDAgMTIuOCAwSDM1LjJDMzkuNjgwNCAwIDQxLjkyMDYgMCA0My42MzE5IDAuODcxOTQ4QzQ1LjEzNzIgMS42Mzg5MyA0Ni4zNjExIDIuODYyNzggNDcuMTI4MSA0LjM2ODA4QzQ4IDYuMDc5MzcgNDggOC4zMTk1OCA0OCAxMi44VjM1LjJDNDggMzkuNjgwNCA0OCA0MS45MjA2IDQ3LjEyODEgNDMuNjMxOUM0Ni4zNjExIDQ1LjEzNzIgNDUuMTM3MiA0Ni4zNjExIDQzLjYzMTkgNDcuMTI4MUM0MS45MjA2IDQ4IDM5LjY4MDQgNDggMzUuMiA0OEgxMi44QzguMzE5NTggNDggNi4wNzkzNyA0OCA0LjM2ODA4IDQ3LjEyODFDMi44NjI3OCA0Ni4zNjExIDEuNjM4OTMgNDUuMTM3MiAwLjg3MTk0OCA0My42MzE5QzAgNDEuOTIwNiAwIDM5LjY4MDQgMCAzNS4yVjEyLjhaIiBmaWxsPSJ3aGl0ZSIvPgo8L2NsaXBQYXRoPgo8Y2xpcFBhdGggaWQ9ImNsaXAxXzg2NjZfNjYyNyI+CjxyZWN0IHdpZHRoPSI0OCIgaGVpZ2h0PSI0OCIgZmlsbD0id2hpdGUiLz4KPC9jbGlwUGF0aD4KPC9kZWZzPgo8L3N2Zz4K"

    def disconnect(self):
        with contextlib.suppress(Exception):
            self.conn.close()

    def list_object_types(self):
        return {
            "database": ConnectionObjectInfo({"contains": None, "icon": None}),
            "schema": ConnectionObjectInfo({"contains": None, "icon": None}),
            "table": ConnectionObjectInfo({"contains": "data", "icon": None}),
            "view": ConnectionObjectInfo({"contains": "data", "icon": None}),
        }

    def list_objects(self, path: list[ObjectSchema]):
        if len(path) == 0:
            rows = self._execute("SELECT name FROM sys.databases ORDER BY name;")
            return [ConnectionObject({"name": row[0], "kind": "database"}) for row in rows]

        if len(path) == 1:
            database = path[0]
            if database.kind != "database":
                raise ValueError(
                    f"Invalid path. Expected it to include a database, but got '{database.kind}'. Path: {path}"
                )

            rows = self._execute(
                f"SELECT name FROM {self._qualify(database.name, 'sys', 'schemas')} ORDER BY name;"
            )
            return [ConnectionObject({"name": row[0], "kind": "schema"}) for row in rows]

        if len(path) == 2:
            database, schema = path
            if database.kind != "database" or schema.kind != "schema":
                raise ValueError(
                    "Path must include a database and schema in this order. "
                    f"Got database.kind={database.kind}, schema.kind={schema.kind}. Path: {path}"
                )

            rows = self._execute(
                f"""
                SELECT TABLE_NAME, TABLE_TYPE
                FROM {self._qualify(database.name, "INFORMATION_SCHEMA", "TABLES")}
                WHERE TABLE_SCHEMA = {self._quote_literal(schema.name)}
                ORDER BY TABLE_NAME;
                """
            )

            objects: list[ConnectionObject] = []
            for table_name, table_type in rows:
                kind = "view" if "VIEW" in str(table_type).upper() else "table"
                objects.append(ConnectionObject({"name": table_name, "kind": kind}))
            return objects

        raise ValueError(f"Path length must be at most 2, but got {len(path)}. Path: {path}")

    def list_fields(self, path: list[ObjectSchema]):
        if len(path) != 3:
            raise ValueError(f"Path length must be 3, but got {len(path)}. Path: {path}")

        database, schema, table = path
        if (
            database.kind != "database"
            or schema.kind != "schema"
            or table.kind not in ["table", "view"]
        ):
            raise ValueError(
                "Path must include a database, schema and table/view in this order. "
                f"Got database.kind={database.kind}, schema.kind={schema.kind}, table.kind={table.kind}. "
                f"Path: {path}"
            )

        rows = self._execute(
            f"""
            SELECT COLUMN_NAME, DATA_TYPE
            FROM {self._qualify(database.name, "INFORMATION_SCHEMA", "COLUMNS")}
            WHERE TABLE_SCHEMA = {self._quote_literal(schema.name)} AND TABLE_NAME = {self._quote_literal(table.name)}
            ORDER BY ORDINAL_POSITION;
            """
        )

        return [ConnectionObjectFields({"name": name, "dtype": dtype}) for name, dtype in rows]

    def preview_object(self, path: list[ObjectSchema], var_name: str | None = None):
        try:
            import pandas as pd
        except ImportError as e:
            raise ModuleNotFoundError("Pandas is required for previewing SQL Server tables.") from e

        if len(path) != 3:
            raise ValueError(f"Path length must be 3, but got {len(path)}. Path: {path}")

        database, schema, table = path
        if (
            database.kind != "database"
            or schema.kind != "schema"
            or table.kind not in ["table", "view"]
        ):
            raise ValueError(
                "Path must include a database, schema and table/view in this order. "
                f"Got database.kind={database.kind}, schema.kind={schema.kind}, table.kind={table.kind}. "
                f"Path: {path}"
            )

        qualified_name = self._qualify(database.name, schema.name, table.name)
        query = f"SELECT TOP 1000 * FROM {qualified_name};"
        cursor = self.conn.cursor()
        try:
            cursor.execute(query)
            rows = cursor.fetchall()
            cols = [c[0] for c in cursor.description or []]
        finally:
            with contextlib.suppress(Exception):
                cursor.close()

        if self._is_pyodbc():
            # pyodbc returns rows as pyodbc.Row, which pandas cannot handle directly
            rows = [tuple(row) for row in rows]

        preview_df = pd.DataFrame(rows, columns=cols)  # pyright: ignore[reportArgumentType]  # pandas 2 inline types reject list columns

        var_name = var_name or "conn"
        sql_string = (
            f"# {table.name} = pd.read_sql({query!r}, {var_name}) "
            f"# where {var_name} is your connection variable"
        )
        return preview_df, sql_string

    def _execute(self, sql: str) -> list[tuple[Any, ...]]:
        cursor = self.conn.cursor()
        try:
            cursor.execute(sql)
            return cursor.fetchall()
        finally:
            with contextlib.suppress(Exception):
                cursor.close()

    def _fetch_one_value(self, sql: str) -> Any:
        rows = self._execute(sql)
        return rows[0][0] if rows else None

    def _qualify(self, *parts: str) -> str:
        return ".".join(self._quote_identifier(part) for part in parts)

    def _quote_identifier(self, identifier: str) -> str:
        return f"[{identifier.replace(']', ']]')}]"

    def _quote_literal(self, value: str) -> str:
        return "'" + value.replace("'", "''") + "'"

    def _is_pyodbc(self) -> bool:
        return safe_isinstance(self.conn, "pyodbc", "Connection")

    def _pyodbc_getinfo(self, attr: str) -> str | None:
        try:
            import pyodbc  # type: ignore
        except ImportError:
            return None

        constant = getattr(pyodbc, attr, None)
        if constant is None:
            return None

        if not safe_isinstance(self.conn, "pyodbc", "Connection"):
            return None

        try:
            value = self.conn.getinfo(constant)
            return str(value) if value is not None else None
        except Exception:
            return None

    def _pyodbc_connection_string(self) -> str | None:
        driver = self._pyodbc_getinfo("SQL_DRIVER_NAME")
        server = self._pyodbc_getinfo("SQL_SERVER_NAME")
        if server is None and self.host != "<unknown>":
            server = self.host
        database = self._pyodbc_getinfo("SQL_DATABASE_NAME") or self.database

        if driver is None and server is None and database is None:
            return None

        parts = []
        if driver:
            parts.append(f"DRIVER={{{driver}}}")
        if server:
            parts.append(f"SERVER={server}")
        if database:
            parts.append(f"DATABASE={database}")
        parts.append("Trusted_Connection=yes")
        return ";".join(parts) + ";"

    def _default_connection_string(self) -> str:
        server = self.host if self.host != "<unknown>" else "<server>"
        database = self.database or "<database>"
        return (
            "DRIVER={ODBC Driver 18 for SQL Server};"
            f"SERVER={server};"
            f"DATABASE={database};"
            "Trusted_Connection=yes;"
        )

    def _make_code(self):
        if self._is_pyodbc():
            conn_str = self._pyodbc_connection_string() or self._default_connection_string()
            return f"import pyodbc\nconn = pyodbc.connect({conn_str!r})\n%connection_show conn\n"

        server = self.host if self.host != "<unknown>" else "<server>"
        database = self.database or "<database>"
        return (
            "import pymssql\n"
            "conn = pymssql.connect(\n"
            f"    server={server!r},\n"
            f"    database={database!r},\n"
            "    user='<username>',  # TODO: Replace with your username\n"
            "    password='<password>',  # TODO: Replace with your password\n"
            ")\n"
            "%connection_show conn\n"
        )


class DatabricksConnection(Connection):
    """Support for Databricks connections to databases."""

    HOST_SUFFIX_RE = re.compile(r"\.(?:cloud\.)?databricks\.com$", re.IGNORECASE)

    def __init__(self, conn: Any):
        self.conn = conn

        # try conn.host
        host = getattr(conn, "host", None)
        if host is None:
            # fallback to conn.session.host
            host = getattr(getattr(conn, "session", None), "host", None)
        if host is None:
            host = "<unknown>"
        self.host = str(host)

        self.display_name = f"Databricks ({self.HOST_SUFFIX_RE.sub('', self.host, count=1)})"
        self.type = "Databricks"
        self.code = self._make_code()

        self.icon = "data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMzAwIiBoZWlnaHQ9IjMzMSIgdmlld0JveD0iMCAwIDMwMCAzMzEiIGZpbGw9Im5vbmUiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+CjxwYXRoIGQ9Ik0yODMuOTIzIDEzNi40NDlMMTUwLjE0NCAyMTMuNjI0TDYuODg5OTUgMTMxLjE2OEwwIDEzNC45ODJWMTk0Ljg0NEwxNTAuMTQ0IDI4MS4xMTVMMjgzLjkyMyAyMDQuMjM0VjIzNS45MjZMMTUwLjE0NCAzMTMuMUw2Ljg4OTk1IDIzMC42NDRMMCAyMzQuNDU4VjI0NC43MjlMMTUwLjE0NCAzMzFMMzAwIDI0NC43MjlWMTg0Ljg2N0wyOTMuMTEgMTgxLjA1MkwxNTAuMTQ0IDI2My4yMTVMMTYuMDc2NiAxODYuMzM0VjE1NC42NDNMMTUwLjE0NCAyMzEuNTI0TDMwMCAxNDUuMjUzVjg2LjI3MTNMMjkyLjUzNiA4MS44Njk3TDE1MC4xNDQgMTYzLjczOUwyMi45NjY1IDkwLjk2NjNMMTUwLjE0NCAxNy44OTk4TDI1NC42NDEgNzguMDU1TDI2My44MjggNzIuNzczVjY1LjQzNzFMMTUwLjE0NCAwTDAgODYuMjcxM1Y5NS42NjEzTDE1MC4xNDQgMTgxLjkzM0wyODMuOTIzIDEwNC43NThWMTM2LjQ0OVoiIGZpbGw9IiNGRjM2MjEiLz4KPC9zdmc+Cg=="

    def disconnect(self):
        with contextlib.suppress(Exception):
            self.conn.close()

    def list_object_types(self):
        return {
            "catalog": ConnectionObjectInfo({"contains": None, "icon": None}),
            "schema": ConnectionObjectInfo({"contains": None, "icon": None}),
            "table": ConnectionObjectInfo({"contains": "data", "icon": None}),
            "view": ConnectionObjectInfo({"contains": "data", "icon": None}),
            "volume": ConnectionObjectInfo({"contains": None, "icon": None}),
        }

    def list_objects(self, path: list[ObjectSchema]):
        if len(path) == 0:
            rows = self._query("SHOW CATALOGS;")
            return [ConnectionObject({"name": row["catalog"], "kind": "catalog"}) for row in rows]

        if len(path) == 1:
            catalog = path[0]
            if catalog.kind != "catalog":
                raise ValueError(f"Expected catalog on path position 0.  Path: {path}")
            catalog_ident = self._qualify(catalog.name)
            rows = self._query(f"SHOW SCHEMAS IN {catalog_ident};")
            return [
                ConnectionObject(
                    {
                        "name": row["databaseName"],
                        "kind": "schema",
                    }
                )
                for row in rows
            ]

        if len(path) == 2:
            catalog, schema = path
            if catalog.kind != "catalog" or schema.kind != "schema":
                raise ValueError(
                    f"Expected catalog and schema objects at positions 0 and 1. Path: {path}"
                )
            location = f"{self._qualify(catalog.name)}.{self._qualify(schema.name)}"

            tables = self._query(f"SHOW TABLES IN {location};")
            tables = [
                ConnectionObject(
                    {
                        "name": row["tableName"],
                        "kind": "table",
                    }
                )
                for row in tables
            ]

            try:
                volumes = self._query(f"SHOW VOLUMES IN {location};")
                volumes = [
                    ConnectionObject(
                        {
                            "name": row["volume_name"],
                            "kind": "volume",
                            "has_children": False,
                        }
                    )
                    for row in volumes
                ]
            except Exception:
                volumes = []

            return tables + volumes

        raise ValueError(f"Path length must be at most 2, but got {len(path)}. Path: {path}")

    def list_fields(self, path: list[ObjectSchema]):
        if len(path) != 3:
            raise ValueError(f"Path length must be 3, but got {len(path)}. Path: {path}")

        catalog, schema, table = path
        if (
            catalog.kind != "catalog"
            or schema.kind != "schema"
            or table.kind not in ("table", "view")
        ):
            raise ValueError(
                f"Expected catalog, schema, and table/view kinds in the path. Path: {path}",
            )

        identifier = ".".join(
            [self._qualify(catalog.name), self._qualify(schema.name), self._qualify(table.name)]
        )
        rows = self._query(f"DESCRIBE TABLE {identifier};")
        return [
            ConnectionObjectFields(
                {
                    "name": row["col_name"],
                    "dtype": row["data_type"],
                }
            )
            for row in rows
        ]

    def preview_object(self, path: list[ObjectSchema], var_name: str | None = None):
        if len(path) != 3:
            raise ValueError(f"Path length must be 3, but got {len(path)}. Path: {path}")

        catalog, schema, table = path
        if (
            catalog.kind != "catalog"
            or schema.kind != "schema"
            or table.kind not in ("table", "view")
        ):
            raise ValueError(
                f"Expected catalog, schema, and table/view kinds in the path. Path: {path}",
            )

        identifier = ".".join(
            [self._qualify(catalog.name), self._qualify(schema.name), self._qualify(table.name)]
        )
        sql = f"SELECT * FROM {identifier} LIMIT 1000;"

        with self.conn.cursor() as cursor:
            cursor.execute(sql)
            frame = cursor.fetchall_arrow().to_pandas()
        var_name = var_name or "conn"
        return frame, (
            f"with {var_name}.cursor() as cursor:\n"
            f"    cursor.execute({sql!r})\n"
            f"    {table.name} = cursor.fetchall_arrow().to_pandas()"
        )

    def _query(self, sql: str) -> list[dict[str, Any]]:
        with self.conn.cursor() as cursor:
            cursor.execute(sql)
            rows = cursor.fetchall()
            description = cursor.description or []
        columns = [col[0] for col in description]
        return [dict(zip(columns, row, strict=False)) for row in rows]

    def _qualify(self, identifier: str) -> str:
        escaped = identifier.replace("`", "``")
        return f"`{escaped}`"

    def _make_code(self) -> str:
        try:
            hostname = str(self.conn.session.http_client.config.hostname)
        except AttributeError:
            hostname = "<hostname>"

        try:
            http_path = str(self.conn.session.http_path)
        except AttributeError:
            http_path = "<http_path>"

        return (
            "from databricks import sql\n"
            "con = sql.connect(\n"
            f"    server_hostname = '{hostname}',\n"
            f"    http_path       = '{http_path}'\n"
            ")\n"
            "%connection_show con\n"
        )


class RedshiftConnection(Connection):
    """Support for Redshift connections to databases."""

    def __init__(self, conn: Any):
        self.conn = conn

        try:
            # Unfortunately there's no public API to get the host, so we access the protected member.
            # to at least provide some info in the connection display name.
            host, _ = conn._usock.getpeername()  # noqa: SLF001
        except AttributeError:
            host = "<unknown>"

        self.host = str(host)

        self.display_name = f"Redshift ({self.host})"
        self.type = "Redshift"
        self.code = self._make_code()

        self.icon = "data:image/svg+xml;base64,PD94bWwgdmVyc2lvbj0iMS4wIiBlbmNvZGluZz0iVVRGLTgiPz4KPHN2ZyB3aWR0aD0iODBweCIgaGVpZ2h0PSI4MHB4IiB2aWV3Qm94PSIwIDAgODAgODAiIHZlcnNpb249IjEuMSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIiB4bWxuczp4bGluaz0iaHR0cDovL3d3dy53My5vcmcvMTk5OS94bGluayI+CiAgICA8IS0tIEdlbmVyYXRvcjogU2tldGNoIDY0ICg5MzUzNykgLSBodHRwczovL3NrZXRjaC5jb20gLS0+CiAgICA8dGl0bGU+SWNvbi1BcmNoaXRlY3R1cmUvNjQvQXJjaF9BbWF6b24tUmVkc2hpZnRjdF82NDwvdGl0bGU+CiAgICA8ZGVzYz5DcmVhdGVkIHdpdGggU2tldGNoLjwvZGVzYz4KICAgIDxkZWZzPgogICAgICAgIDxsaW5lYXJHcmFkaWVudCB4MT0iMCUiIHkxPSIxMDAlIiB4Mj0iMTAwJSIgeTI9IjAlIiBpZD0ibGluZWFyR3JhZGllbnQtMSI+CiAgICAgICAgICAgIDxzdG9wIHN0b3AtY29sb3I9IiM0RDI3QTgiIG9mZnNldD0iMCUiPjwvc3RvcD4KICAgICAgICAgICAgPHN0b3Agc3RvcC1jb2xvcj0iI0ExNjZGRiIgb2Zmc2V0PSIxMDAlIj48L3N0b3A+CiAgICAgICAgPC9saW5lYXJHcmFkaWVudD4KICAgIDwvZGVmcz4KICAgIDxnIGlkPSJJY29uLUFyY2hpdGVjdHVyZS82NC9BcmNoX0FtYXpvbi1SZWRzaGlmdGN0XzY0IiBzdHJva2U9Im5vbmUiIHN0cm9rZS13aWR0aD0iMSIgZmlsbD0ibm9uZSIgZmlsbC1ydWxlPSJldmVub2RkIj4KICAgICAgICA8ZyBpZD0iSWNvbi1BcmNoaXRlY3R1cmUtQkcvNjQvQW5hbHl0aWNzIiBmaWxsPSJ1cmwoI2xpbmVhckdyYWRpZW50LTEpIj4KICAgICAgICAgICAgPHJlY3QgaWQ9IlJlY3RhbmdsZSIgeD0iMCIgeT0iMCIgd2lkdGg9IjgwIiBoZWlnaHQ9IjgwIj48L3JlY3Q+CiAgICAgICAgPC9nPgogICAgICAgIDxwYXRoIGQ9Ik01MC44MjUwMzU1LDM1LjE3MDQ4ODUgQzQ5Ljc2NTIwNjksMzUuMTcwNDg4NSA0OC45MDQxNTg2LDM0LjMxMTA2NjggNDguOTA0MTU4NiwzMy4yNTQyMzczIEM0OC45MDQxNTg2LDMyLjE5NzQwNzggNDkuNzY1MjA2OSwzMS4zMzY5ODkgNTAuODI1MDM1NSwzMS4zMzY5ODkgQzUxLjg4Mzg2NTIsMzEuMzM2OTg5IDUyLjc0NDkxMzUsMzIuMTk3NDA3OCA1Mi43NDQ5MTM1LDMzLjI1NDIzNzMgQzUyLjc0NDkxMzUsMzQuMzExMDY2OCA1MS44ODM4NjUyLDM1LjE3MDQ4ODUgNTAuODI1MDM1NSwzNS4xNzA0ODg1IE00NS45NTk0MTMzLDQ2LjgyNDUyNjQgQzQ0LjkwMDU4MzYsNDYuODI0NTI2NCA0NC4wMzk1MzUzLDQ1Ljk2NTEwNDcgNDQuMDM5NTM1Myw0NC45MDgyNzUyIEM0NC4wMzk1MzUzLDQzLjg1MTQ0NTcgNDQuOTAwNTgzNiw0Mi45OTIwMjM5IDQ1Ljk1OTQxMzMsNDIuOTkyMDIzOSBDNDcuMDE4MjQzLDQyLjk5MjAyMzkgNDcuODgwMjkwMiw0My44NTE0NDU3IDQ3Ljg4MDI5MDIsNDQuOTA4Mjc1MiBDNDcuODgwMjkwMiw0NS45NjUxMDQ3IDQ3LjAxODI0Myw0Ni44MjQ1MjY0IDQ1Ljk1OTQxMzMsNDYuODI0NTI2NCBNMzQuMjgyMzE5NSw0NC44ODIzNTI5IEMzMy4yMjQ0ODg3LDQ0Ljg4MjM1MjkgMzIuMzYzNDQwNCw0NC4wMjI5MzEyIDMyLjM2MzQ0MDQsNDIuOTY2MTAxNyBDMzIuMzYzNDQwNCw0MS45MDkyNzIyIDMzLjIyNDQ4ODcsNDEuMDQ4ODUzNCAzNC4yODIzMTk1LDQxLjA0ODg1MzQgQzM1LjM0MjE0ODIsNDEuMDQ4ODUzNCAzNi4yMDMxOTY1LDQxLjkwOTI3MjIgMzYuMjAzMTk2NSw0Mi45NjYxMDE3IEMzNi4yMDMxOTY1LDQ0LjAyMjkzMTIgMzUuMzQyMTQ4Miw0NC44ODIzNTI5IDM0LjI4MjMxOTUsNDQuODgyMzUyOSBNMjkuNDE3Njk2Miw1NS41NjUzMDQxIEMyOC4zNTk4NjU0LDU1LjU2NTMwNDEgMjcuNDk3ODE4Miw1NC43MDU4ODI0IDI3LjQ5NzgxODIsNTMuNjQ5MDUyOCBDMjcuNDk3ODE4Miw1Mi41OTIyMjMzIDI4LjM1OTg2NTQsNTEuNzMyODAxNiAyOS40MTc2OTYyLDUxLjczMjgwMTYgQzMwLjQ3NzUyNDgsNTEuNzMyODAxNiAzMS4zMzg1NzMyLDUyLjU5MjIyMzMgMzEuMzM4NTczMiw1My42NDkwNTI4IEMzMS4zMzg1NzMyLDU0LjcwNTg4MjQgMzAuNDc3NTI0OCw1NS41NjUzMDQxIDI5LjQxNzY5NjIsNTUuNTY1MzA0MSBNNTAuODI1MDM1NSwyOS4zNDI5NzExIEM0OC42NjQ0MjM1LDI5LjM0Mjk3MTEgNDYuOTA2MzY2NiwzMS4wOTc3MDY5IDQ2LjkwNjM2NjYsMzMuMjU0MjM3MyBDNDYuOTA2MzY2NiwzNC41NzYyNzEyIDQ3LjU3MDYzMjUsMzUuNzQxNzc0NyA0OC41ODA1MTYzLDM2LjQ1MDY0ODEgTDQ2Ljc1MjUzNjcsNDEuMDc4NzYzNyBDNDYuNDk1ODIwNCw0MS4wMjU5MjIyIDQ2LjIzMDExNDEsNDAuOTk4MDA2IDQ1Ljk1OTQxMzMsNDAuOTk4MDA2IEM0NC4yNDEzMTIyLDQwLjk5ODAwNiA0Mi43OTM5MTIsNDIuMTE0NjU2IDQyLjI2NzQ5MzgsNDMuNjU1MDM0OSBMMzguMTc3MDE0OSw0Mi43MjY4MTk1IEMzOC4wNTAxNTUxLDQwLjY4Mzk0ODIgMzYuMzYyMDIwOSwzOS4wNTQ4MzU1IDM0LjI4MjMxOTUsMzkuMDU0ODM1NSBDMzIuMTIyNzA2NSwzOS4wNTQ4MzU1IDMwLjM2NTY0ODUsNDAuODA5NTcxMyAzMC4zNjU2NDg1LDQyLjk2NjEwMTcgQzMwLjM2NTY0ODUsNDMuOTc0MDc3OCAzMC43NTkyMTM1LDQ0Ljg4NTM0NCAzMS4zODk1MTY4LDQ1LjU3OTI2MjIgTDI5LjYwNDQ4OTgsNDkuNzU3NzI2OCBDMjkuNTQwNTYwNCw0OS43NTM3Mzg4IDI5LjQ4MTYyNTYsNDkuNzM4NzgzNiAyOS40MTc2OTYyLDQ5LjczODc4MzYgQzI3LjI1ODA4MzIsNDkuNzM4NzgzNiAyNS41MDAwMjYzLDUxLjQ5MjUyMjQgMjUuNTAwMDI2Myw1My42NDkwNTI4IEMyNS41MDAwMjYzLDU1LjgwNDU4NjIgMjcuMjU4MDgzMiw1Ny41NTkzMjIgMjkuNDE3Njk2Miw1Ny41NTkzMjIgQzMxLjU3ODMwODIsNTcuNTU5MzIyIDMzLjMzNjM2NTEsNTUuODA0NTg2MiAzMy4zMzYzNjUxLDUzLjY0OTA1MjggQzMzLjMzNjM2NTEsNTIuMjY1MjA0NCAzMi42MDkxNjg4LDUxLjA1NDgzNTUgMzEuNTE5MzczMyw1MC4zNTg5MjMyIEwzMy4wOTQ2MzIyLDQ2LjY3Mjk4MTEgQzMzLjQ3MjIxNDksNDYuNzkzNjE5MSAzMy44NjU3Nzk5LDQ2Ljg3NjM3MDkgMzQuMjgyMzE5NSw0Ni44NzYzNzA5IEMzNS44MjM2MTYsNDYuODc2MzcwOSAzNy4xNDcxNTMxLDQ1Ljk3NjA3MTggMzcuNzg1NDQ3Nyw0NC42ODI5NTExIEw0Mi4xMTg2NTgzLDQ1LjY2NjAwMiBDNDIuNDczMjY2NCw0Ny40NjA2MTgxIDQ0LjA1OTUxMzIsNDguODE4NTQ0NCA0NS45NTk0MTMzLDQ4LjgxODU0NDQgQzQ4LjEyMDAyNTIsNDguODE4NTQ0NCA0OS44NzgwODIxLDQ3LjA2NDgwNTYgNDkuODc4MDgyMSw0NC45MDgyNzUyIEM0OS44NzgwODIxLDQzLjc0Mjc3MTcgNDkuMzUzNjYxNyw0Mi43MDY4Nzk0IDQ4LjU0MDU2MDQsNDEuOTg5MDMyOSBMNTAuNDYxNDM3NCwzNy4xMjc2MTcxIEM1MC41ODMzMDI3LDM3LjEzOTU4MTMgNTAuNzAwMTczNSwzNy4xNjQ1MDY1IDUwLjgyNTAzNTUsMzcuMTY0NTA2NSBDNTIuOTg0NjQ4NSwzNy4xNjQ1MDY1IDU0Ljc0MjcwNTQsMzUuNDA5NzcwNyA1NC43NDI3MDU0LDMzLjI1NDIzNzMgQzU0Ljc0MjcwNTQsMzEuMDk3NzA2OSA1Mi45ODQ2NDg1LDI5LjM0Mjk3MTEgNTAuODI1MDM1NSwyOS4zNDI5NzExIE00MCw2Ni4wMDU5ODIxIEMzMC4yNjg3NTU2LDY2LjAwNTk4MjEgMjIuOTk3NzkxOSw2My4wODQ3NDU4IDIyLjk5Nzc5MTksNjAuNDcyNTgyMyBMMjIuOTk3NzkxOSwyMy4xNTE1NDU0IEMyNi4zMDgxMzMxLDI1Ljg0MTQ3NTYgMzMuMzE1Mzg4MywyNy4yNjMyMTA0IDQwLjAyMDk3NjgsMjcuMjYzMjEwNCBDNDYuNjk2NTk4NSwyNy4yNjMyMTA0IDUzLjY3Mzg4NjgsMjUuODUzNDM5NyA1Ny4wMDIyMDgxLDIzLjE4NjQ0MDcgTDU3LjAwMjIwODEsNjAuNDcyNTgyMyBDNTcuMDAyMjA4MSw2My4wODQ3NDU4IDQ5LjczMDI0NTUsNjYuMDA1OTgyMSA0MCw2Ni4wMDU5ODIxIE00MC4wMjA5NzY4LDEzLjk5NDAxNzkgQzUwLjAyNzkxNjUsMTMuOTk0MDE3OSA1Ny4wMDIyMDgxLDE2Ljk2NTEwNDcgNTcuMDAyMjA4MSwxOS42MzIxMDM3IEM1Ny4wMDIyMDgxLDIyLjI5ODEwNTcgNTAuMDI3OTE2NSwyNS4yNjkxOTI0IDQwLjAyMDk3NjgsMjUuMjY5MTkyNCBDMzAuMDEzMDM4MiwyNS4yNjkxOTI0IDIzLjAzOTc0NTUsMjIuMjk4MTA1NyAyMy4wMzk3NDU1LDE5LjYzMjEwMzcgQzIzLjAzOTc0NTUsMTYuOTY1MTA0NyAzMC4wMTMwMzgyLDEzLjk5NDAxNzkgNDAuMDIwOTc2OCwxMy45OTQwMTc5IE01OSwxOS42MzIxMDM3IEM1OSwxNC42NzQ5NzUxIDQ5LjIyMTgwNzUsMTIgNDAuMDIwOTc2OCwxMiBDMzAuODIwMTQ2MiwxMiAyMS4wNDE5NTM2LDE0LjY3NDk3NTEgMjEuMDQxOTUzNiwxOS42MzIxMDM3IEMyMS4wNDE5NTM2LDE5LjY0MDA3OTggMjEuMDQzOTUxNCwxOS42NDkwNTI4IDIxLjA0Mzk1MTQsMTkuNjU3MDI4OSBMMjEsMTkuNjU3MDI4OSBMMjEsNjAuNDcyNTgyMyBDMjEsNjUuMzYxOTE0MyAzMC43ODkxODA0LDY4IDQwLDY4IEM0OS4yMTA4MTk2LDY4IDU5LDY1LjM2MTkxNDMgNTksNjAuNDcyNTgyMyBMNTksMTkuNjU3MDI4OSBMNTguOTk4MDAyMiwxOS42NTcwMjg5IEM1OC45OTgwMDIyLDE5LjY0OTA1MjggNTksMTkuNjQwMDc5OCA1OSwxOS42MzIxMDM3IiBpZD0iQW1hem9uLVJlZHNoaWZ0X0ljb25fNjRfU3F1aWQiIGZpbGw9IiNGRkZGRkYiPjwvcGF0aD4KICAgIDwvZz4KPC9zdmc+"

    def disconnect(self):
        with contextlib.suppress(Exception):
            self.conn.close()

    def list_object_types(self):
        return {
            "database": ConnectionObjectInfo({"contains": None, "icon": None}),
            "schema": ConnectionObjectInfo({"contains": None, "icon": None}),
            "table": ConnectionObjectInfo({"contains": "data", "icon": None}),
            "view": ConnectionObjectInfo({"contains": "data", "icon": None}),
        }

    def list_objects(self, path: list[ObjectSchema]):
        if len(path) == 0:
            rows = self._query("SHOW DATABASES;")
            return [
                ConnectionObject({"name": row["database_name"], "kind": "database"}) for row in rows
            ]

        if len(path) == 1:
            database = path[0]
            if database.kind != "database":
                raise ValueError("Expected database on path position 0.", f"Path: {path}")
            database_ident = self._qualify(database.name)
            rows = self._query(f"SHOW SCHEMAS FROM DATABASE {database_ident};")
            return [
                ConnectionObject(
                    {
                        "name": row["schema_name"],
                        "kind": "schema",
                    }
                )
                for row in rows
            ]

        if len(path) == 2:
            database, schema = path
            if database.kind != "database" or schema.kind != "schema":
                raise ValueError(
                    "Expected database and schema objects at positions 0 and 1.", f"Path: {path}"
                )
            location = f"{self._qualify(database.name)}.{self._qualify(schema.name)}"
            tables = self._query(f"SHOW TABLES FROM SCHEMA {location};")
            return [
                ConnectionObject(
                    {
                        "name": row["table_name"],
                        "kind": row["table_type"].lower(),
                    }
                )
                for row in tables
            ]

        raise ValueError(f"Path length must be at most 2, but got {len(path)}. Path: {path}")

    def list_fields(self, path: list[ObjectSchema]):
        if len(path) != 3:
            raise ValueError(f"Path length must be 3, but got {len(path)}. Path: {path}")

        database, schema, table = path
        if (
            database.kind != "database"
            or schema.kind != "schema"
            or table.kind not in ("table", "view")
        ):
            raise ValueError(
                "Expected database, schema, and table/view kinds in the path.",
                f"Path: {path}",
            )

        identifier = ".".join(
            [self._qualify(database.name), self._qualify(schema.name), self._qualify(table.name)]
        )
        rows = self._query(f"SHOW COLUMNS FROM TABLE {identifier};")
        return [
            ConnectionObjectFields(
                {
                    "name": row["column_name"],
                    "dtype": row["data_type"],
                }
            )
            for row in rows
        ]

    def preview_object(self, path: list[ObjectSchema], var_name: str | None = None):
        if len(path) != 3:
            raise ValueError(f"Path length must be 3, but got {len(path)}. Path: {path}")

        database, schema, table = path
        if (
            database.kind != "database"
            or schema.kind != "schema"
            or table.kind not in ("table", "view")
        ):
            raise ValueError(
                "Expected database, schema, and table/view kinds in the path.",
                f"Path: {path}",
            )

        identifier = ".".join(
            [self._qualify(database.name), self._qualify(schema.name), self._qualify(table.name)]
        )
        sql = f"SELECT * FROM {identifier} LIMIT 1000;"

        with self.conn.cursor() as cursor:
            try:
                cursor.execute(sql)
                frame = cursor.fetch_dataframe()
            except Exception:
                # Rollback on error to avoid transaction issues
                # for subsequent queries
                self.conn.rollback()
                raise

        var_name = var_name or "conn"
        return frame, (
            f"with {var_name}.cursor() as cursor:\n"
            f"    cursor.execute({sql!r})\n"
            f"    {table.name} = cursor.fetch_dataframe()"
        )

    def _query(self, sql: str) -> list[dict[str, Any]]:
        cursor = self.conn.cursor()
        try:
            cursor.execute(sql)
            rows = cursor.fetchall()
            description = cursor.description or []
            columns = [col[0] for col in description]
            return [dict(zip(columns, row, strict=False)) for row in rows]
        except Exception:
            # Rollback on error to avoid transaction issues
            # for subsequent queries
            self.conn.rollback()
            raise
        finally:
            cursor.close()

    def _qualify(self, identifier: str) -> str:
        escaped = identifier.replace('"', '""')
        return f'"{escaped}"'

    def _make_code(self) -> str:
        return (
            "# Requires redshift-connector package\n"
            "# Authentication steps may be incomplete, adjust as needed.\n"
            "import redshift_connector\n"
            "con = redshift_connector.connect(\n"
            "    iam = True,\n"
            f"    host = '{self.host}',\n"
            ")\n"
            "%connection_show con\n"
        )
