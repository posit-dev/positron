#
# Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#

# Optional database drivers are imported in try blocks and guarded by HAS_* flags.
# pyright: reportPossiblyUnboundVariable=false
import os
import sqlite3
from unittest.mock import Mock

import pytest
import sqlalchemy

try:
    import duckdb

    HAS_DUCKDB = True
except ImportError:
    HAS_DUCKDB = False


try:
    if "SNOWFLAKE_ACCOUNT" in os.environ:
        import snowflake.connector

        HAS_SNOWFLAKE = True
    else:
        HAS_SNOWFLAKE = False
except ImportError:
    HAS_SNOWFLAKE = False


try:
    import databricks.sql

    if (
        "DATABRICKS_HOSTNAME" in os.environ
        and "DATABRICKS_HTTP_PATH" in os.environ
        and "DATABRICKS_ACCESS_TOKEN" in os.environ
    ):
        HAS_DATABRICKS = True
    else:
        HAS_DATABRICKS = False
except ImportError:
    HAS_DATABRICKS = False

try:
    import google.cloud.bigquery

    HAS_GOOGLE_BIGQUERY = "GOOGLE_APPLICATION_CREDENTIALS" in os.environ
except ImportError:
    HAS_GOOGLE_BIGQUERY = False


try:
    # We don't have the infrastructure to test redshift_connector in CI yet.
    import redshift_connector  # type: ignore

    HAS_REDSHIFT = "REDSHIFT_HOST" in os.environ
except ImportError:
    HAS_REDSHIFT = False

from positron.access_keys import encode_access_key
from positron.connections import ConnectionsService, SnowflakeConnection
from positron.connections_comm import ObjectSchema

from .conftest import DummyComm, PositronShell
from .utils import json_rpc_request, json_rpc_response

TARGET_NAME = "positron.connections"


SQLSERVER_ENDPOINT = os.environ.get("SQLSERVER_ENDPOINT")
SQLSERVER_PASSWORD = os.environ.get("SQLSERVER_PASSWORD")
SQLSERVER_USERNAME = os.environ.get("SQLSERVER_USERNAME")
SQLSERVER_DATABASE = os.environ.get("SQLSERVER_DATABASE")
SQLSERVER_ODBC_DRIVER = os.environ.get("SQLSERVER_ODBC_DRIVER", "ODBC Driver 18 for SQL Server")

try:
    import pyodbc

    HAS_SQLSERVER_PYODBC = SQLSERVER_ENDPOINT is not None and SQLSERVER_PASSWORD is not None
except ImportError:
    pyodbc = None  # type: ignore[assignment]
    HAS_SQLSERVER_PYODBC = False

try:
    import pymssql

    HAS_SQLSERVER_PYMSSQL = SQLSERVER_ENDPOINT is not None and SQLSERVER_PASSWORD is not None
except ImportError:
    pymssql = None  # type: ignore[assignment]
    HAS_SQLSERVER_PYMSSQL = False


def get_sqlserver_pyodbc_connection():
    if not HAS_SQLSERVER_PYODBC:
        pytest.skip("SQL Server pyodbc connection not available")

    assert pyodbc is not None
    if SQLSERVER_ENDPOINT is None or SQLSERVER_PASSWORD is None:
        pytest.skip("SQL Server endpoint/password not configured")
    conn_str = (
        f"DRIVER={{{SQLSERVER_ODBC_DRIVER}}};"
        f"SERVER={SQLSERVER_ENDPOINT};"
        f"DATABASE={SQLSERVER_DATABASE};"
        f"UID={SQLSERVER_USERNAME};"
        f"PWD={SQLSERVER_PASSWORD};"
        "Encrypt=yes;"
        "TrustServerCertificate=yes;"
    )
    return pyodbc.connect(conn_str)


def get_sqlserver_pymssql_connection():
    if not HAS_SQLSERVER_PYMSSQL:
        pytest.skip("SQL Server pymssql connection not available")

    assert pymssql is not None
    if SQLSERVER_ENDPOINT is None or SQLSERVER_PASSWORD is None:
        pytest.skip("SQL Server endpoint/password not configured")
    kwargs = {
        "server": SQLSERVER_ENDPOINT,
        "user": SQLSERVER_USERNAME,
        "password": SQLSERVER_PASSWORD,
        "database": SQLSERVER_DATABASE,
    }

    return pymssql.connect(**kwargs)


def add_default_data(execute):
    execute("CREATE TABLE movie(title TEXT, year INTEGER, score NUMERIC)")
    execute("INSERT INTO movie VALUES('The Shawshank Redemption', 1994, 9.3)")
    execute("INSERT INTO movie VALUES('The Godfather', 1972, 9.2)")
    execute("INSERT INTO movie VALUES('The Dark Knight', 2008, 9.0)")


def get_sqlalchemy_sqlite_connection():
    con = sqlalchemy.create_engine("sqlite://")
    add_default_data(lambda sql: con.connect().execute(sqlalchemy.text(sql)))
    return con


def get_sqlite3_sqlite_connection():
    con = sqlite3.connect(":memory:")
    add_default_data(lambda sql: con.cursor().execute(sql))
    return con


def get_duckdb_connection():
    if not HAS_DUCKDB:
        pytest.skip("DuckDB not available")
    con = duckdb.connect(":memory:")
    add_default_data(lambda sql: con.execute(sql))
    return con


class _FakeSnowflakeConnection:
    def __init__(self, **attrs):
        self.__dict__.update(attrs)


@pytest.mark.parametrize(
    "conn",
    [
        # snowflake-connector-python 5 exposes only public properties
        _FakeSnowflakeConnection(
            account="acct", host="acct.snowflakecomputing.com", user="me", port=443
        ),
        # snowflake-connector-python 3 stored private fields
        _FakeSnowflakeConnection(
            _account="acct", _host="acct.snowflakecomputing.com", _user="me", _port=443
        ),
    ],
    ids=["public-attrs", "private-attrs"],
)
def test_snowflake_make_code_across_connector_versions(conn):
    code = SnowflakeConnection(conn).code

    assert code == (
        "import snowflake.connector\ncon = snowflake.connector.connect(\n"
        "    account='acct',\n"
        "    host='acct.snowflakecomputing.com',\n"
        "    user='me',\n"
        "    port=443,\n"
        ")\n"
    )


def test_snowflake_preview_object_returns_sql_string():
    conn = Mock()
    path = [
        ObjectSchema(kind="database", name="DB"),
        ObjectSchema(kind="schema", name="PUBLIC"),
        ObjectSchema(kind="table", name="FLIGHTS"),
    ]

    preview, sql = SnowflakeConnection(conn).preview_object(path, "con")

    assert preview is conn.cursor().execute().fetch_pandas_all()
    assert sql == (
        "# FLIGHTS = con.cursor()"
        '.execute(\'SELECT * FROM "DB"."PUBLIC"."FLIGHTS" LIMIT 1000;\').fetch_pandas_all()'
        " # where con is your connection variable"
    )


def get_snowflake_connection():
    if not HAS_SNOWFLAKE:
        pytest.skip("Snowflake not available")

    return snowflake.connector.connect(
        account=os.getenv("SNOWFLAKE_ACCOUNT"),
        user=os.getenv("SNOWFLAKE_USER"),
        password=os.getenv("SNOWFLAKE_PASSWORD"),
        warehouse="DEFAULT_WH",
    )


def get_databricks_connection():
    if not HAS_DATABRICKS:
        pytest.skip("Databricks not available")

    return databricks.sql.connect(
        server_hostname=os.environ["DATABRICKS_HOSTNAME"],
        http_path=os.environ["DATABRICKS_HTTP_PATH"],
        access_token=os.environ["DATABRICKS_ACCESS_TOKEN"],
    )


def get_bigquery_connection(project: str = "bigquery-public-data"):
    if not HAS_GOOGLE_BIGQUERY:
        pytest.skip("Google BigQuery not available")

    return google.cloud.bigquery.Client(project=project)


def get_sqlite_connections():
    return [get_sqlalchemy_sqlite_connection(), get_sqlite3_sqlite_connection()]


def _make_msg(method, params, comm_id):
    return json_rpc_request(method=method, params=params, comm_id=comm_id)


@pytest.fixture(scope="function")
def connections_comm(
    connections_service: ConnectionsService, con
) -> tuple[ConnectionsService, DummyComm]:
    comm_id = connections_service.register_connection(con)

    dummy_comm = DummyComm(TARGET_NAME, comm_id=comm_id)
    connections_service.on_comm_open(dummy_comm)
    dummy_comm.messages.clear()

    return connections_service, dummy_comm


@pytest.mark.parametrize("con", get_sqlite_connections())
class TestSQLiteConnectionsService:
    def test_register_connection(self, connections_service: ConnectionsService, con):
        comm_id = connections_service.register_connection(con)
        assert comm_id in connections_service.comms

    @pytest.mark.parametrize("path", [[], [{"kind": "schema", "name": "main"}]])
    def test_contains_data(self, connections_comm: tuple[ConnectionsService, DummyComm], path):
        _, comm = connections_comm

        msg = _make_msg(params={"path": path}, method="contains_data", comm_id=comm.comm_id)
        comm.handle_msg(msg)

        result = comm.messages[0]["data"]["result"]
        assert result is False

    @pytest.mark.parametrize(
        ("path", "expected"),
        [
            ([], ""),
            ([{"kind": "schema", "name": "main"}], ""),
        ],
    )
    def test_get_icon(self, connections_comm: tuple[ConnectionsService, DummyComm], path, expected):
        _, comm = connections_comm

        msg = _make_msg(params={"path": path}, method="get_icon", comm_id=comm.comm_id)
        comm.handle_msg(msg)
        result = comm.messages[0]["data"]["result"]
        assert result == expected

    @pytest.mark.parametrize(
        ("path", "expected"),
        [
            ([], [{"kind": "schema", "name": "main"}]),
            ([{"kind": "schema", "name": "main"}], [{"kind": "table", "name": "movie"}]),
        ],
    )
    def test_list_objects(
        self, connections_comm: tuple[ConnectionsService, DummyComm], path, expected
    ):
        _, comm = connections_comm

        msg = _make_msg(params={"path": path}, method="list_objects", comm_id=comm.comm_id)

        comm.handle_msg(msg)
        result = comm.messages[0]["data"]["result"]
        assert len(result) == 1
        assert result == expected

    def test_list_fields(self, connections_comm: tuple[ConnectionsService, DummyComm]):
        _, comm = connections_comm

        msg = _make_msg(
            params={
                "path": [{"kind": "schema", "name": "main"}, {"kind": "table", "name": "movie"}]
            },
            method="list_fields",
            comm_id=comm.comm_id,
        )
        comm.handle_msg(msg)
        result = comm.messages[0]["data"]["result"]
        assert len(result) == 3
        assert result[0] == {"name": "title", "dtype": "TEXT"}
        assert result[1] == {"name": "year", "dtype": "INTEGER"}
        assert result[2] == {"name": "score", "dtype": "NUMERIC"}

    def test_preview_object(self, connections_comm: tuple[ConnectionsService, DummyComm]):
        service, comm = connections_comm

        msg = _make_msg(
            params={
                "path": [{"kind": "schema", "name": "main"}, {"kind": "table", "name": "movie"}]
            },
            method="preview_object",
            comm_id=comm.comm_id,
        )
        comm.handle_msg(msg)
        # cleanup the data_explorer state, so we don't break its own tests
        service._kernel.data_explorer_service.shutdown()  # noqa: SLF001
        result = comm.messages[0]["data"]["result"]
        assert result is None


@pytest.mark.skipif(not HAS_DUCKDB, reason="DuckDB not available")
class TestDuckDBConnectionsService:
    def test_register_connection(self, connections_service: ConnectionsService):
        con = get_duckdb_connection()
        comm_id = connections_service.register_connection(con)
        assert comm_id in connections_service.comms

    @pytest.mark.parametrize("path", [[], [{"kind": "schema", "name": "main"}]])
    def test_contains_data(self, connections_service: ConnectionsService, path):
        con = get_duckdb_connection()
        comm_id = connections_service.register_connection(con)

        dummy_comm = DummyComm(TARGET_NAME, comm_id=comm_id)
        connections_service.on_comm_open(dummy_comm)
        dummy_comm.messages.clear()

        msg = _make_msg(params={"path": path}, method="contains_data", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        assert result is False

    @pytest.mark.parametrize(
        ("path", "expected"),
        [
            ([], "data:image"),
            ([{"kind": "schema", "name": "main"}], ""),
        ],
    )
    def test_get_icon(self, connections_service: ConnectionsService, path, expected):
        con = get_duckdb_connection()
        comm_id = connections_service.register_connection(con)

        dummy_comm = DummyComm(TARGET_NAME, comm_id=comm_id)
        connections_service.on_comm_open(dummy_comm)
        dummy_comm.messages.clear()

        msg = _make_msg(params={"path": path}, method="get_icon", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        if expected == "":
            assert result == expected
        else:
            assert expected in result

    @pytest.mark.parametrize(
        ("path", "expected_contains"),
        [
            ([], "memory"),  # DuckDB has been connected to memory
            ([{"kind": "catalog", "name": "memory"}], "main"),
            (
                [{"kind": "catalog", "name": "memory"}, {"kind": "schema", "name": "main"}],
                "movie",
            ),  # Should contain our test table
        ],
    )
    def test_list_objects(self, connections_service: ConnectionsService, path, expected_contains):
        con = get_duckdb_connection()
        comm_id = connections_service.register_connection(con)

        dummy_comm = DummyComm(TARGET_NAME, comm_id=comm_id)
        connections_service.on_comm_open(dummy_comm)
        dummy_comm.messages.clear()

        msg = _make_msg(params={"path": path}, method="list_objects", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]

        # Check that expected item is in the results
        names = [item["name"] for item in result]
        assert expected_contains in names

    def test_list_fields(self, connections_service: ConnectionsService):
        con = get_duckdb_connection()
        comm_id = connections_service.register_connection(con)

        dummy_comm = DummyComm(TARGET_NAME, comm_id=comm_id)
        connections_service.on_comm_open(dummy_comm)
        dummy_comm.messages.clear()

        msg = _make_msg(
            params={
                "path": [
                    {"kind": "catalog", "name": "memory"},
                    {"kind": "schema", "name": "main"},
                    {"kind": "table", "name": "movie"},
                ]
            },
            method="list_fields",
            comm_id=comm_id,
        )
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        assert len(result) == 3
        # DuckDB uses different type names than SQLite
        assert result[0]["name"] == "title"
        assert result[1]["name"] == "year"
        assert result[2]["name"] == "score"

    def test_preview_object(self, connections_service: ConnectionsService):
        con = get_duckdb_connection()
        comm_id = connections_service.register_connection(con)

        dummy_comm = DummyComm(TARGET_NAME, comm_id=comm_id)
        connections_service.on_comm_open(dummy_comm)
        dummy_comm.messages.clear()

        msg = _make_msg(
            params={
                "path": [
                    {"kind": "catalog", "name": "memory"},
                    {"kind": "schema", "name": "main"},
                    {"kind": "table", "name": "movie"},
                ]
            },
            method="preview_object",
            comm_id=comm_id,
        )
        dummy_comm.handle_msg(msg)
        # cleanup the data_explorer state, so we don't break its own tests
        connections_service._kernel.data_explorer_service.shutdown()  # noqa: SLF001
        result = dummy_comm.messages[0]["data"]["result"]
        assert result is None


@pytest.mark.skipif(not HAS_GOOGLE_BIGQUERY, reason="Google BigQuery not available")
class TestGoogleBigQueryConnectionsService:
    PROJECT_NAME = "bigquery-public-data"
    DATASET_NAME = "usa_names"
    TABLE_NAME = "usa_1910_2013"

    def _dataset_path(self):
        return [{"kind": "dataset", "name": self.DATASET_NAME}]

    def _table_path(self):
        return [*self._dataset_path(), {"kind": "table", "name": self.TABLE_NAME}]

    def _resolve_path(self, kind: str):
        if kind == "root":
            return []
        if kind == "dataset":
            return self._dataset_path()
        if kind == "table":
            return self._table_path()
        raise ValueError(f"Unknown path kind: {kind}")

    def _open_comm(self, connections_service: ConnectionsService):
        con = get_bigquery_connection(self.PROJECT_NAME)
        comm_id = connections_service.register_connection(con)
        dummy_comm = DummyComm(TARGET_NAME, comm_id=comm_id)
        connections_service.on_comm_open(dummy_comm)
        dummy_comm.messages.clear()
        return dummy_comm, comm_id

    def test_register_connection(self, connections_service: ConnectionsService):
        con = get_bigquery_connection(self.PROJECT_NAME)
        comm_id = connections_service.register_connection(con)
        assert comm_id in connections_service.comms

    @pytest.mark.parametrize(
        ("path_kind"),
        [
            pytest.param("root", id="root"),
            pytest.param("dataset", id="dataset"),
            pytest.param("table", id="table"),
        ],
    )
    def test_contains_data(self, connections_service: ConnectionsService, path_kind: str):
        dummy_comm, comm_id = self._open_comm(connections_service)
        path = self._resolve_path(path_kind)

        msg = _make_msg(params={"path": path}, method="contains_data", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        assert result is (path_kind == "table")

    @pytest.mark.parametrize(
        ("path_kind", "expected"),
        [
            pytest.param("root", "data:image", id="root"),
            pytest.param("dataset", "", id="dataset"),
            pytest.param("table", "", id="table"),
        ],
    )
    def test_get_icon(self, connections_service: ConnectionsService, path_kind: str, expected: str):
        dummy_comm, comm_id = self._open_comm(connections_service)
        path = self._resolve_path(path_kind)

        msg = _make_msg(params={"path": path}, method="get_icon", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        if expected:
            assert expected in result
        else:
            assert result == ""

    @pytest.mark.parametrize("path_kind", ["root", "dataset"])
    def test_list_objects(self, connections_service: ConnectionsService, path_kind: str):
        dummy_comm, comm_id = self._open_comm(connections_service)
        path = self._resolve_path(path_kind)

        msg = _make_msg(params={"path": path}, method="list_objects", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        names = [item["name"] for item in result]
        expected_contains = self.DATASET_NAME if path_kind == "root" else self.TABLE_NAME
        assert expected_contains in names

    def test_list_fields(self, connections_service: ConnectionsService):
        dummy_comm, comm_id = self._open_comm(connections_service)
        path = self._table_path()

        msg = _make_msg(params={"path": path}, method="list_fields", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        assert len(result) > 0
        field_names = [field["name"] for field in result]
        for expected_field in ["name", "gender", "state", "year", "number"]:
            assert expected_field in field_names

    def test_preview_object(self, connections_service: ConnectionsService):
        pytest.importorskip("db_dtypes", reason="db-dtypes not installed")

        dummy_comm, comm_id = self._open_comm(connections_service)
        path = self._table_path()

        msg = _make_msg(params={"path": path}, method="preview_object", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        connections_service._kernel.data_explorer_service.shutdown()  # noqa: SLF001
        result = dummy_comm.messages[0]["data"]["result"]
        assert result is None


@pytest.mark.skipif(not HAS_DATABRICKS, reason="Databricks not available")
class TestDatabricksConnectionsService:
    CATALOG_NAME = "workshops"
    SCHEMA_NAME = "positron-samples"
    TABLE_NAME = "flights"

    def _catalog_path(self):
        return [{"kind": "catalog", "name": self.CATALOG_NAME}]

    def _schema_path(self):
        return [*self._catalog_path(), {"kind": "schema", "name": self.SCHEMA_NAME}]

    def _table_path(self):
        return [*self._schema_path(), {"kind": "table", "name": self.TABLE_NAME}]

    def _resolve_path(self, kind: str):
        if kind == "root":
            return []
        if kind == "catalog":
            return self._catalog_path()
        if kind == "schema":
            return self._schema_path()
        if kind == "table":
            return self._table_path()
        raise ValueError(f"Unknown path kind: {kind}")

    def _open_comm(self, connections_service: ConnectionsService):
        con = get_databricks_connection()
        comm_id = connections_service.register_connection(con)
        dummy_comm = DummyComm(TARGET_NAME, comm_id=comm_id)
        connections_service.on_comm_open(dummy_comm)
        dummy_comm.messages.clear()
        return dummy_comm, comm_id

    def test_register_connection(self, connections_service: ConnectionsService):
        con = get_databricks_connection()
        comm_id = connections_service.register_connection(con)
        assert comm_id in connections_service.comms

    @pytest.mark.parametrize(
        "path_kind",
        [
            pytest.param("root", id="root"),
            pytest.param("catalog", id="catalog"),
            pytest.param("schema", id="schema"),
            pytest.param("table", id="table"),
        ],
    )
    def test_contains_data(self, connections_service: ConnectionsService, path_kind: str):
        dummy_comm, comm_id = self._open_comm(connections_service)
        path = self._resolve_path(path_kind)

        msg = _make_msg(params={"path": path}, method="contains_data", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        assert result is (path_kind == "table")

    @pytest.mark.parametrize(
        ("path_kind", "expected"),
        [
            pytest.param("root", "data:image", id="root"),
            pytest.param("catalog", "", id="catalog"),
            pytest.param("schema", "", id="schema"),
            pytest.param("table", "", id="table"),
        ],
    )
    def test_get_icon(self, connections_service: ConnectionsService, path_kind: str, expected: str):
        dummy_comm, comm_id = self._open_comm(connections_service)
        path = self._resolve_path(path_kind)

        msg = _make_msg(params={"path": path}, method="get_icon", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        if expected:
            assert expected in result
        else:
            assert result == ""

    @pytest.mark.parametrize(
        ("path_kind", "expected_contains"),
        [
            pytest.param("root", "workshops", id="catalogs"),
            pytest.param("catalog", "positron-samples", id="schemas"),
            pytest.param("schema", "flights", id="tables"),
        ],
    )
    def test_list_objects(
        self, connections_service: ConnectionsService, path_kind: str, expected_contains: str
    ):
        dummy_comm, comm_id = self._open_comm(connections_service)
        path = self._resolve_path(path_kind)

        msg = _make_msg(params={"path": path}, method="list_objects", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        names = [item["name"] for item in result]
        assert expected_contains in names

    def test_list_fields(self, connections_service: ConnectionsService):
        dummy_comm, comm_id = self._open_comm(connections_service)
        path = self._table_path()

        msg = _make_msg(params={"path": path}, method="list_fields", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        assert len(result) > 0
        field_names = [field["name"] for field in result]
        assert "air_time" in field_names
        assert all("dtype" in field for field in result)

    def test_preview_object(self, connections_service: ConnectionsService):
        dummy_comm, comm_id = self._open_comm(connections_service)
        path = self._table_path()

        msg = _make_msg(params={"path": path}, method="preview_object", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        connections_service._kernel.data_explorer_service.shutdown()  # noqa: SLF001
        result = dummy_comm.messages[0]["data"]["result"]
        assert result is None


class _SQLServerConnectionsTestBase:
    schema_name = "dbo"
    table_name = "flights"

    def _get_connection(self):
        raise NotImplementedError

    def _get_database_name(self, conn):
        cursor = conn.cursor()
        cursor.execute("SELECT DB_NAME()")
        database_name = cursor.fetchone()[0]
        cursor.close()
        return database_name

    def _resolve_path(self, database_name: str, kind: str):
        if kind == "root":
            return []
        if kind == "database":
            return [{"kind": "database", "name": database_name}]
        if kind == "schema":
            return [
                {"kind": "database", "name": database_name},
                {"kind": "schema", "name": self.schema_name},
            ]
        if kind == "table":
            return [
                {"kind": "database", "name": database_name},
                {"kind": "schema", "name": self.schema_name},
                {"kind": "table", "name": self.table_name},
            ]
        raise ValueError(f"Unknown path kind: {kind}")

    def _open_comm(self, connections_service: ConnectionsService):
        con = self._get_connection()
        database_name = self._get_database_name(con)
        comm_id = connections_service.register_connection(con)
        dummy_comm = DummyComm(TARGET_NAME, comm_id=comm_id)
        connections_service.on_comm_open(dummy_comm)
        dummy_comm.messages.clear()
        return dummy_comm, comm_id, database_name

    def test_register_connection(self, connections_service: ConnectionsService):
        con = self._get_connection()
        comm_id = connections_service.register_connection(con)
        assert comm_id in connections_service.comms

    @pytest.mark.parametrize(
        "path_kind",
        ["root", "database", "schema", "table"],
    )
    def test_contains_data(self, connections_service: ConnectionsService, path_kind: str):
        dummy_comm, comm_id, database_name = self._open_comm(connections_service)
        path = self._resolve_path(database_name, path_kind)

        msg = _make_msg(params={"path": path}, method="contains_data", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        assert result is (path_kind == "table")

    @pytest.mark.parametrize(
        ("path_kind", "expected"),
        [
            ("database", ""),
            ("schema", ""),
            ("table", ""),
        ],
    )
    def test_get_icon(self, connections_service: ConnectionsService, path_kind: str, expected: str):
        dummy_comm, comm_id, database_name = self._open_comm(connections_service)
        path = self._resolve_path(database_name, path_kind)

        msg = _make_msg(params={"path": path}, method="get_icon", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        assert result == expected

    @pytest.mark.parametrize("path_kind", ["root", "database", "schema"])
    def test_list_objects(self, connections_service: ConnectionsService, path_kind: str):
        dummy_comm, comm_id, database_name = self._open_comm(connections_service)
        path = self._resolve_path(database_name, path_kind)

        msg = _make_msg(params={"path": path}, method="list_objects", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        names = [item["name"] for item in result]
        if path_kind == "root":
            assert database_name in names
        elif path_kind == "database":
            assert self.schema_name in names
        else:
            assert self.table_name in names

    def test_list_fields(self, connections_service: ConnectionsService):
        dummy_comm, comm_id, database_name = self._open_comm(connections_service)
        path = self._resolve_path(database_name, "table")

        msg = _make_msg(params={"path": path}, method="list_fields", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        assert len(result) > 0
        field_names = [field["name"] for field in result]
        assert "air_time" in field_names
        assert "carrier" in field_names
        assert "distance" in field_names

    def test_preview_object(self, connections_service: ConnectionsService):
        pytest.importorskip("pandas", reason="pandas required for SQL Server preview")
        dummy_comm, comm_id, database_name = self._open_comm(connections_service)
        path = self._resolve_path(database_name, "table")

        msg = _make_msg(params={"path": path}, method="preview_object", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        connections_service._kernel.data_explorer_service.shutdown()  # noqa: SLF001
        result = dummy_comm.messages[0]["data"]["result"]
        assert result is None


@pytest.mark.skipif(not HAS_SQLSERVER_PYODBC, reason="SQL Server pyodbc connection not available")
class TestSQLServerPyodbcConnectionsService(_SQLServerConnectionsTestBase):
    def _get_connection(self):
        return get_sqlserver_pyodbc_connection()


@pytest.mark.skipif(not HAS_SQLSERVER_PYMSSQL, reason="SQL Server pymssql connection not available")
class TestSQLServerPymssqlConnectionsService(_SQLServerConnectionsTestBase):
    def _get_connection(self):
        return get_sqlserver_pymssql_connection()


@pytest.mark.skipif(not HAS_SNOWFLAKE, reason="Snowflake not available")
class TestSnowflakeConnectionsService:
    DATABASE_NAME = "POSITRON_CONNECTIONS_PANE_TESTS"
    SCHEMA_NAME = "PUBLIC"
    TABLE_NAME = "FLIGHTS"

    def test_register_connection(self, connections_service: ConnectionsService):
        con = get_snowflake_connection()
        comm_id = connections_service.register_connection(con)
        assert comm_id in connections_service.comms

    @pytest.mark.parametrize(
        "path",
        [
            [],
            [{"kind": "database", "name": DATABASE_NAME}],
            [
                {"kind": "database", "name": DATABASE_NAME},
                {"kind": "schema", "name": SCHEMA_NAME},
            ],
        ],
    )
    def test_contains_data(self, connections_service: ConnectionsService, path):
        con = get_snowflake_connection()
        comm_id = connections_service.register_connection(con)

        dummy_comm = DummyComm(TARGET_NAME, comm_id=comm_id)
        connections_service.on_comm_open(dummy_comm)
        dummy_comm.messages.clear()

        msg = _make_msg(params={"path": path}, method="contains_data", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        assert result is False

    @pytest.mark.parametrize(
        ("path", "expected"),
        [
            ([], "data:image"),
            ([{"kind": "database", "name": DATABASE_NAME}], ""),
            (
                [
                    {"kind": "database", "name": DATABASE_NAME},
                    {"kind": "schema", "name": SCHEMA_NAME},
                ],
                "",
            ),
        ],
    )
    def test_get_icon(self, connections_service: ConnectionsService, path, expected):
        con = get_snowflake_connection()
        comm_id = connections_service.register_connection(con)

        dummy_comm = DummyComm(TARGET_NAME, comm_id=comm_id)
        connections_service.on_comm_open(dummy_comm)
        dummy_comm.messages.clear()

        msg = _make_msg(params={"path": path}, method="get_icon", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        if expected == "":
            assert result == expected
        else:
            assert expected in result

    @pytest.mark.parametrize(
        ("path", "expected_contains"),
        [
            ([], DATABASE_NAME),
            ([{"kind": "database", "name": DATABASE_NAME}], SCHEMA_NAME),
            (
                [
                    {"kind": "database", "name": DATABASE_NAME},
                    {"kind": "schema", "name": SCHEMA_NAME},
                ],
                TABLE_NAME,
            ),
        ],
    )
    def test_list_objects(self, connections_service: ConnectionsService, path, expected_contains):
        con = get_snowflake_connection()
        comm_id = connections_service.register_connection(con)

        dummy_comm = DummyComm(TARGET_NAME, comm_id=comm_id)
        connections_service.on_comm_open(dummy_comm)
        dummy_comm.messages.clear()

        msg = _make_msg(params={"path": path}, method="list_objects", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]

        # Check that expected item is in the results
        names = [item["name"] for item in result]
        assert expected_contains in names

    def test_list_fields(self, connections_service: ConnectionsService):
        con = get_snowflake_connection()
        comm_id = connections_service.register_connection(con)

        dummy_comm = DummyComm(TARGET_NAME, comm_id=comm_id)
        connections_service.on_comm_open(dummy_comm)
        dummy_comm.messages.clear()

        msg = _make_msg(
            params={
                "path": [
                    {"kind": "database", "name": self.DATABASE_NAME},
                    {"kind": "schema", "name": self.SCHEMA_NAME},
                    {"kind": "table", "name": self.TABLE_NAME},
                ]
            },
            method="list_fields",
            comm_id=comm_id,
        )
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        assert len(result) == 19
        nms = [field["name"] for field in result]
        assert "AIR_TIME" in nms

    def test_preview_object(self, connections_service: ConnectionsService):
        con = get_snowflake_connection()
        comm_id = connections_service.register_connection(con)

        dummy_comm = DummyComm(TARGET_NAME, comm_id=comm_id)
        connections_service.on_comm_open(dummy_comm)
        dummy_comm.messages.clear()

        msg = _make_msg(
            params={
                "path": [
                    {"kind": "database", "name": self.DATABASE_NAME},
                    {"kind": "schema", "name": self.SCHEMA_NAME},
                    {"kind": "table", "name": self.TABLE_NAME},
                ]
            },
            method="preview_object",
            comm_id=comm_id,
        )
        dummy_comm.handle_msg(msg)
        # cleanup the data_explorer state, so we don't break its own tests
        connections_service._kernel.data_explorer_service.shutdown()  # noqa: SLF001
        result = dummy_comm.messages[0]["data"]["result"]
        assert result is None


class TestVariablePaneIntegration:
    @pytest.mark.parametrize("con", get_sqlite_connections())
    def test_open_then_delete(
        self,
        shell: PositronShell,
        connections_service: ConnectionsService,
        variables_comm: DummyComm,
        con,
    ):
        self._assign_variables(shell, variables_comm, x=con)
        path = self._view_in_connections_pane(variables_comm, ["x"])

        assert connections_service.path_to_comm_ids[path] is not None

        self._delete_variables(shell, variables_comm, ["x"])
        assert connections_service.path_to_comm_ids.get(path) is None

    @pytest.mark.parametrize("con", get_sqlite_connections())
    def test_open_update_variable(
        self,
        shell: PositronShell,
        connections_service: ConnectionsService,
        variables_comm: DummyComm,
        con,
    ):
        self._assign_variables(shell, variables_comm, x=con)
        path = self._view_in_connections_pane(variables_comm, ["x"])

        assert connections_service.path_to_comm_ids[path] is not None

        self._assign_variables(shell, variables_comm, x=1)
        assert connections_service.path_to_comm_ids.get(path) is None

    @pytest.mark.parametrize("con", get_sqlite_connections())
    def test_nested_variable(
        self,
        shell: PositronShell,
        connections_service: ConnectionsService,
        variables_comm: DummyComm,
        con,
    ):
        obj = {"y": con}
        self._assign_variables(shell, variables_comm, x=obj)
        path = self._view_in_connections_pane(variables_comm, ["x", "y"])

        assert connections_service.path_to_comm_ids[path] is not None
        assert connections_service.variable_has_active_connection("x")

    @pytest.mark.parametrize("con", get_sqlite_connections())
    def test_frontend_comm_closed(
        self,
        shell: PositronShell,
        connections_service: ConnectionsService,
        variables_comm: DummyComm,
        con,
    ):
        self._assign_variables(shell, variables_comm, x=con)
        path = self._view_in_connections_pane(variables_comm, ["x"])

        comm_id = connections_service.path_to_comm_ids[path]
        assert comm_id is not None

        connections_service.comms[comm_id].comm.handle_close({})

        assert connections_service.comms.get(comm_id) is None
        assert connections_service.path_to_comm_ids.get(path) is None

    @pytest.mark.skipif(not HAS_DUCKDB, reason="DuckDB not available")
    def test_duckdb_integration(
        self,
        shell: PositronShell,
        connections_service: ConnectionsService,
        variables_comm: DummyComm,
    ):
        con = get_duckdb_connection()
        self._assign_variables(shell, variables_comm, duck_con=con)
        path = self._view_in_connections_pane(variables_comm, ["duck_con"])

        assert connections_service.path_to_comm_ids[path] is not None
        assert connections_service.variable_has_active_connection("duck_con")

        # Test deleting DuckDB connection
        self._delete_variables(shell, variables_comm, ["duck_con"])
        assert connections_service.path_to_comm_ids.get(path) is None

    # TODO: reuse code from test_data_explorer.py
    def _assign_variables(self, shell: PositronShell, variables_comm: DummyComm, **variables):
        # A hack to make sure that change events are fired when we
        # manipulate user_ns
        shell.kernel.variables_service.snapshot_user_ns()
        shell.user_ns.update(**variables)
        shell.kernel.variables_service.poll_variables()
        variables_comm.messages.clear()

    def _delete_variables(self, shell: PositronShell, variables_comm: DummyComm, names):
        for nm in names:
            shell.run_cell(f"del {nm}")

        shell.kernel.variables_service.poll_variables()
        variables_comm.messages.clear()

    def _view_in_connections_pane(self, variables_comm: DummyComm, path):
        encoded_paths = [encode_access_key(p) for p in path]
        msg = _make_msg("view", {"path": encoded_paths}, comm_id="dummy_comm_id")
        variables_comm.handle_msg(msg)
        assert variables_comm.messages == [json_rpc_response({})]
        variables_comm.messages.clear()
        return tuple(encoded_paths)


@pytest.mark.skipif(not HAS_REDSHIFT, reason="Redshift not available")
class TestRedshiftConnectionsService:
    REDSHIFT_HOST = os.environ.get("REDSHIFT_HOST")
    REDSHIFT_PROFILE = os.environ.get("REDSHIFT_PROFILE", "default")
    REDSHIFT_DATABASE = "dev"
    REDSHIFT_SCHEMA = "public"
    REDSHIFT_TABLE = "airlines"

    def _connect(self):
        return redshift_connector.connect(
            iam=True,
            host=self.REDSHIFT_HOST,
            database=self.REDSHIFT_DATABASE,
            profile=self.REDSHIFT_PROFILE,
        )

    def _open_comm(self, connections_service: ConnectionsService):
        con = self._connect()
        comm_id = connections_service.register_connection(con)
        dummy_comm = DummyComm(TARGET_NAME, comm_id=comm_id)
        connections_service.on_comm_open(dummy_comm)
        dummy_comm.messages.clear()
        return dummy_comm, comm_id

    def _database_path(self):
        return [{"kind": "database", "name": self.REDSHIFT_DATABASE}]

    def _schema_path(self):
        return [*self._database_path(), {"kind": "schema", "name": self.REDSHIFT_SCHEMA}]

    def _table_path(self):
        return [*self._schema_path(), {"kind": "table", "name": self.REDSHIFT_TABLE}]

    def _resolve_path(self, kind: str):
        if kind == "root":
            return []
        if kind == "database":
            return self._database_path()
        if kind == "schema":
            return self._schema_path()
        if kind == "table":
            return self._table_path()
        raise ValueError(f"Unknown path kind: {kind}")

    def test_register_connection(self, connections_service: ConnectionsService):
        con = self._connect()
        comm_id = connections_service.register_connection(con)
        assert comm_id in connections_service.comms

    @pytest.mark.parametrize(
        "path_kind",
        [
            pytest.param("root", id="root"),
            pytest.param("database", id="database"),
            pytest.param("schema", id="schema"),
            pytest.param("table", id="table"),
        ],
    )
    def test_contains_data(self, connections_service: ConnectionsService, path_kind: str):
        dummy_comm, comm_id = self._open_comm(connections_service)
        path = self._resolve_path(path_kind)

        msg = _make_msg(params={"path": path}, method="contains_data", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        assert result is (path_kind == "table")

    @pytest.mark.parametrize(
        ("path_kind", "expected"),
        [
            pytest.param("root", "data:image", id="root"),
            pytest.param("database", "", id="database"),
            pytest.param("schema", "", id="schema"),
            pytest.param("table", "", id="table"),
        ],
    )
    def test_get_icon(self, connections_service: ConnectionsService, path_kind: str, expected: str):
        dummy_comm, comm_id = self._open_comm(connections_service)
        path = self._resolve_path(path_kind)

        msg = _make_msg(params={"path": path}, method="get_icon", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        if expected:
            assert expected in result
        else:
            assert result == ""

    @pytest.mark.parametrize(
        "path_kind",
        [
            pytest.param("root", id="databases"),
            pytest.param("database", id="schemas"),
            pytest.param("schema", id="tables"),
        ],
    )
    def test_list_objects(self, connections_service: ConnectionsService, path_kind: str):
        dummy_comm, comm_id = self._open_comm(connections_service)
        path = self._resolve_path(path_kind)
        expected = {
            "root": self.REDSHIFT_DATABASE,
            "database": self.REDSHIFT_SCHEMA,
            "schema": self.REDSHIFT_TABLE,
        }[path_kind]

        msg = _make_msg(params={"path": path}, method="list_objects", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        names = [item["name"] for item in result]
        assert expected in names

    def test_list_fields(self, connections_service: ConnectionsService):
        dummy_comm, comm_id = self._open_comm(connections_service)
        path = self._table_path()

        msg = _make_msg(params={"path": path}, method="list_fields", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        result = dummy_comm.messages[0]["data"]["result"]
        field_names = {field["name"].lower() for field in result}
        assert {"carrier", "name"}.issubset(field_names)

    def test_preview_object(self, connections_service: ConnectionsService):
        dummy_comm, comm_id = self._open_comm(connections_service)
        path = self._table_path()

        msg = _make_msg(params={"path": path}, method="preview_object", comm_id=comm_id)
        dummy_comm.handle_msg(msg)
        connections_service._kernel.data_explorer_service.shutdown()  # noqa: SLF001
        result = dummy_comm.messages[0]["data"]["result"]
        assert result is None
