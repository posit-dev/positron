#
# Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#

from __future__ import annotations

import contextlib
import logging
import ntpath
import os
import sys
import types
import warnings
from pathlib import Path, PureWindowsPath
from typing import TYPE_CHECKING, Any, cast
from unittest.mock import Mock, patch

import pytest
from ipykernel.compiler import get_tmp_directory
from IPython.core import release, ultratb
from IPython.utils.syspathcontext import prepended_to_syspath

from positron.access_keys import encode_access_key
from positron.help import help  # noqa: A004
from positron.session_mode import SessionMode
from positron.utils import alias_home

from .utils import (
    CapturedError,
    assert_register_table_called,
    capture_errors,
    patch_positron_execute_request,
)

if TYPE_CHECKING:
    from collections.abc import Iterable

    from .conftest import PositronShell

try:
    import lightning
except ImportError:
    lightning = None

_IPYTHON_AT_LEAST_9 = cast("tuple[int, int]", release.version_info[:2]) >= (9, 0)

# The idea for these tests is to mock out communications with Positron
# via our various comms, and only test IPython interactions. For
# example, in testing the %view magic, we assert that running a cell
# with `%view` calls the data_explorer service's `register_table`
# method with the expected arguments. The actual messages sent over
# the comm are tested in the respective service tests.

logger = logging.getLogger(__name__)


@pytest.fixture
def warning_kwargs():
    return {"message": "this is a warning", "category": UserWarning, "lineno": 3}


def test_override_help(shell: PositronShell) -> None:
    """Check that we override the shell's `help` function with our own."""
    assert shell.user_ns["help"] == help
    assert shell.user_ns_hidden["help"] == help


def test_view(shell: PositronShell, mock_dataexplorer_service: Mock) -> None:
    name = "x"
    shell.run_cell(f"{name} = object()\n%view {name}")
    assert_register_table_called(mock_dataexplorer_service, shell.user_ns[name], name)


def test_view_with_title(shell: PositronShell, mock_dataexplorer_service: Mock) -> None:
    name = "xt"
    title = "A custom title"
    path = [encode_access_key(name)]

    shell.run_cell(f'{name} = object()\n%view {name} "{title}"')
    assert_register_table_called(mock_dataexplorer_service, shell.user_ns[name], title, path)


def test_view_undefined(shell: PositronShell, mock_dataexplorer_service: Mock, capsys) -> None:
    name = "x"
    shell.run_cell(f"%view {name}")
    mock_dataexplorer_service.register_table.assert_not_called()
    assert "UsageError: Failed to evaluate expression" in capsys.readouterr().err


def test_view_title_unquoted(shell: PositronShell, mock_dataexplorer_service: Mock, capsys) -> None:
    shell.run_cell("%view x A custom title")
    mock_dataexplorer_service.register_table.assert_not_called()
    assert (
        capsys.readouterr().err
        == "UsageError: unrecognized arguments: custom title. Did you quote the title?\n"
    )


def test_view_unsupported_type(
    shell: PositronShell, mock_dataexplorer_service: Mock, capsys
) -> None:
    name = "x"
    mock_dataexplorer_service.register_table = Mock(side_effect=TypeError)

    shell.run_cell(f"{name} = object()\n%view {name}")

    assert_register_table_called(mock_dataexplorer_service, shell.user_ns[name], name)
    assert capsys.readouterr().err == "UsageError: cannot view object of type 'object'\n"


def test_view_simple_expression(shell: PositronShell, mock_dataexplorer_service: Mock) -> None:
    """Test that %view can evaluate a simple expression."""
    shell.run_cell("x = 5")
    expected_result = 6
    shell.run_cell('%view "x + 1"')
    mock_dataexplorer_service.register_table.assert_called_once()
    args, _kwargs = mock_dataexplorer_service.register_table.call_args
    assert args[0] is expected_result  # First arg is the object
    # Check that the title is either the quoted or unquoted expression (platform-dependent)
    assert args[1] in ('"x + 1"', "x + 1")


def test_view_complex_expression(shell: PositronShell, mock_dataexplorer_service: Mock) -> None:
    """Test that %view can evaluate a more complex expression with method calls."""
    shell.run_cell("my_list = [1, 2, 3]")
    expected_result = [1, 2, 6]
    shell.run_cell('%view "my_list[:2] + [sum(my_list)]"')
    mock_dataexplorer_service.register_table.assert_called_once()
    args, _kwargs = mock_dataexplorer_service.register_table.call_args
    assert args[0] == expected_result
    # Check that the title is either the quoted or unquoted expression (platform-dependent)
    assert args[1] in ('"my_list[:2] + [sum(my_list)]"', "my_list[:2] + [sum(my_list)]")


def test_view_expression_with_title(shell: PositronShell, mock_dataexplorer_service: Mock) -> None:
    """Test that %view can evaluate an expression and use a custom title."""
    shell.run_cell("x = 10")
    title = "Doubled Value"
    expected_result = 20
    shell.run_cell('%view "x * 2" "Doubled Value"')
    mock_dataexplorer_service.register_table.assert_called_once()
    args, _kwargs = mock_dataexplorer_service.register_table.call_args
    assert args[0] is expected_result
    assert args[1] == title


def test_view_expression_error(
    shell: PositronShell, mock_dataexplorer_service: Mock, capsys
) -> None:
    """Test that %view properly handles errors in expressions."""
    shell.run_cell('%view "undefined_var + 1"')
    mock_dataexplorer_service.register_table.assert_not_called()
    assert "Failed to evaluate expression" in capsys.readouterr().err


def assert_register_connection_called(mock_connections_service: Mock, obj: Any) -> None:
    call_args_list = mock_connections_service.register_connection.call_args_list
    assert len(call_args_list) == 1

    (passed_connection,) = call_args_list[0].args
    assert passed_connection is obj


def test_connection_show(shell: PositronShell, mock_connections_service: Mock) -> None:
    name = "x"
    shell.run_cell(f"{name} = object()\n%connection_show {name}")
    assert_register_connection_called(mock_connections_service, shell.user_ns[name])


def test_connection_show_undefined(
    shell: PositronShell, mock_connections_service: Mock, capsys
) -> None:
    name = "x"
    shell.run_cell(f"%connection_show {name}")
    mock_connections_service.register_connection.assert_not_called()
    assert capsys.readouterr().err == f"UsageError: name '{name}' is not defined\n"


def test_connection_show_unsupported_type(
    shell: PositronShell, mock_connections_service: Mock, capsys
) -> None:
    name = "x"
    mock_connections_service.register_connection = Mock(side_effect=TypeError)

    shell.run_cell(f"{name} = object()\n%connection_show {name}")

    assert_register_connection_called(mock_connections_service, shell.user_ns[name])
    assert capsys.readouterr().err == "UsageError: cannot show object of type 'object'\n"


code = """def f():
    raise Exception("This is an error!")

def g():
    f()
"""


@pytest.fixture
def traceback_result(
    request: pytest.FixtureRequest,
    shell: PositronShell,
    tmp_path: Path,
    monkeypatch,
) -> tuple[Path, CapturedError]:
    # Ensure that we're in console mode.
    monkeypatch.setattr(shell, "session_mode", SessionMode.CONSOLE)

    # We follow the approach of IPython's test_ultratb.py, which is to create a temporary module,
    # prepend its parent directory to sys.path, import it, then run a cell that calls a function
    # from it.

    # Create a temporary module.
    file = tmp_path / f"{request.function.__name__}.py"
    file.write_text(code)

    # Temporarily add the module to sys.path and call a function from it, which should error.
    with prepended_to_syspath(str(tmp_path)), capture_errors() as errors:
        shell.run_cell(f"import {request.function.__name__} as test_traceback; test_traceback.g()")

    # Check that a single error was sent to the frontend.
    assert len(errors) == 1
    error = errors[0]

    return (file, error)


@pytest.mark.xfail(
    _IPYTHON_AT_LEAST_9,
    reason="IPython >= 9.0.0 does not support the old traceback format",
)
def test_console_traceback(shell: PositronShell, traceback_result) -> None:
    file, error = traceback_result

    # NOTE(seem): This is not elegant, but I'm not sure how else to test this than other than to
    # compare the beginning of each frame of the traceback. The escape codes make it particularly
    # challenging.

    path = str(alias_home(file))
    uri = file.expanduser().as_uri()

    # Define a few OSC8 escape codes for convenience.
    esc = "\x1b"
    osc8 = esc + "]8"
    st = esc + "\\"

    # Convenient reference to colors from the active scheme.
    # Ignore types since the Colors attribute was removed in IPython 9
    colors = cast("Any", shell.InteractiveTB.Colors)  # type: ignore

    # This template matches the beginning of each traceback frame. We don't check each entire frame
    # because syntax highlighted code is full of escape codes. For example, after removing
    # escape codes a formatted version of below might look like:
    #
    # File /private/var/folders/.../test_traceback.py:11, in func()
    #
    traceback_frame_header = f"File {colors.filenameEm}{osc8};line={{line}};{uri}{st}{path}:{{line}}{osc8};;{st}{colors.Normal}, in {colors.vName}{{func}}{colors.valEm}(){colors.Normal}"

    # Check that two frames were included (the top frame is included in the exception value below).
    traceback = error.traceback
    assert len(traceback) == 2

    # Check the beginning of each frame.
    assert_ansi_string_startswith(traceback[0], traceback_frame_header.format(line=5, func="g"))
    assert_ansi_string_startswith(traceback[1], traceback_frame_header.format(line=2, func="f"))

    # Check the exception name.
    assert error.ename == "Exception"

    # The exception value should include the top of the stack trace.
    assert_ansi_string_startswith(error.evalue, "This is an error!\nCell " + colors.filenameEm)


@pytest.mark.xfail(
    not _IPYTHON_AT_LEAST_9,
    reason="IPython < 9.0.0 does not support the new traceback format",
)
def test_console_traceback_ipy9(shell: PositronShell, traceback_result) -> None:
    file, error = traceback_result

    # NOTE(seem): This is not elegant, but I'm not sure how else to test this than other than to
    # compare the beginning of each frame of the traceback. The escape codes make it particularly
    # challenging.
    path = str(alias_home(file))

    # NOTE (here and below): Ignoring types related to `theme_table` and `ultratb.Token`
    # as they will report undefined in IPython < 9.0.0.
    from IPython.utils.PyColorize import theme_table  # type: ignore

    colors = theme_table[shell.colors]  # type: ignore

    # This template matches the beginning of each traceback frame. We don't check each entire frame
    # because syntax highlighted code is full of escape codes. For example, after removing
    # escape codes a formatted version of below might look like:
    #
    # File /private/var/folders/.../test_traceback.py:11, in func()
    #
    traceback_frame_header = colors.format(
        [
            (ultratb.Token.NormalEm, "File "),  # type: ignore
            (ultratb.Token.FilenameEm, f"{path}:{{line}}"),  # type: ignore
            (ultratb.Token.Normal, ", in "),  # type: ignore
            (ultratb.Token.VName, "{func}"),  # type: ignore
            (ultratb.Token.ValEm, "()"),  # type: ignore
        ]
    )

    # Check that two frames were included (the top frame is included in the exception value below).
    traceback = error.traceback
    assert len(traceback) == 2

    # Check the beginning of each frame.
    assert_ansi_string_startswith(traceback[0], traceback_frame_header.format(line=5, func="g"))
    assert_ansi_string_startswith(traceback[1], traceback_frame_header.format(line=2, func="f"))

    # Check the exception name.
    assert error.ename == "Exception"

    # The exception value should include the top of the stack trace.
    assert_ansi_string_startswith(
        error.evalue,
        "This is an error!\n" + colors.format([(ultratb.Token.NormalEm, "Cell")]),  # type: ignore
    )


def test_notebook_traceback(shell: PositronShell, tmp_path: Path, monkeypatch) -> None:
    # Ensure that we're in notebook mode.
    monkeypatch.setattr(shell, "session_mode", SessionMode.NOTEBOOK)

    # We follow the approach of IPython's test_ultratb.py, which is to create a temporary module,
    # prepend its parent directory to sys.path, import it, then run a cell that calls a function
    # from it.

    # Create a temporary module.
    file = tmp_path / "test_traceback.py"
    file.write_text(code)

    # Temporarily add the module to sys.path and call a function from it, which should error.
    with prepended_to_syspath(str(tmp_path)), capture_errors() as errors:
        shell.run_cell("import test_traceback; test_traceback.g()")

    # Check that a single message was sent to the frontend.
    assert len(errors) == 1
    error = errors[0]

    # Check that we haven't removed any frames.
    # We don't check the traceback contents in this case since that's tested in IPython.
    assert len(error.traceback) == 6

    # Check that we haven't modified any other contents.
    assert error.ename == "Exception"
    assert error.evalue == "This is an error!"


def assert_ansi_string_startswith(actual: str, expected: str) -> None:
    """
    Assert that an ansi-formatted string starts with an expected string.

    In a way that gets pytest to print a helpful diff.
    """
    # We manually trim each string instead of using str.startswith else pytest doesn't highlight
    # where strings differ. We compare reprs so that pytest displays escape codes instead of
    # interpreting them - it's easier to debug.
    length = min(len(actual), len(expected))
    actual = repr(actual[:length])
    expected = repr(expected[:length])
    assert actual == expected


def test_pinfo(shell: PositronShell, mock_help_service: Mock) -> None:
    """Redirect `object?` to the Positron help service's `show_help` method."""
    shell.run_cell("object?")

    mock_help_service.show_help.assert_called_once_with(object)


def test_pinfo_2(shell: PositronShell, tmp_path: Path, mock_ui_service: Mock) -> None:
    """Redirect `object??` to the Positron UI service's `open_editor` method."""
    # Create a temporary module using a predefined code snippet, so that we know the expected
    # file and line number where the object is defined.
    file = tmp_path / "test_pinfo_2.py"
    file.write_text(code)

    # Temporarily add the module to sys.path and run the `??` magic.
    with prepended_to_syspath(str(tmp_path)):
        shell.run_cell("import test_pinfo_2")
        shell.run_cell("test_pinfo_2.g??")

    # IPython normalizes the case of the file path.
    expected_file = os.path.normcase(file)
    mock_ui_service.open_editor.assert_called_once_with(expected_file, 4, 0)


def test_pinfo_unimported_module(
    shell: PositronShell, tmp_path: Path, mock_help_service: Mock, capsys
) -> None:
    """`?name` should call show_help when name is an installed-but-not-imported module."""
    module_name = "test_pinfo_unimported_xyz"
    (tmp_path / f"{module_name}.py").write_text("# empty\n")

    with prepended_to_syspath(str(tmp_path)):
        assert module_name not in shell.user_ns
        shell.run_cell(f"{module_name}?")

    mock_help_service.show_help.assert_called_once_with(module_name)
    # Should not also print IPython's default "Object not found" message.
    assert "not found" not in capsys.readouterr().out


def test_pinfo_nonexistent_name(shell: PositronShell, mock_help_service: Mock) -> None:
    """`?name` for a name that's neither in scope nor on disk should not call show_help."""
    shell.run_cell("definitely_not_a_real_module_zzz_123?")

    mock_help_service.show_help.assert_not_called()


def test_pinfo_distribution_name(
    shell: PositronShell,
    mock_help_service: Mock,
    monkeypatch: pytest.MonkeyPatch,
    capsys,
) -> None:
    """`?name` should call show_help when name is a PyPI distribution (e.g. `scikit-learn`)."""
    import importlib.metadata

    # Pretend numpy is shipped as the distribution `fake-dist-xyz`. The import
    # name (`numpy`) differs from the distribution name, mirroring the real
    # `scikit-learn` / `sklearn` case.
    monkeypatch.setattr(
        importlib.metadata, "packages_distributions", lambda: {"numpy": ["fake-dist-xyz"]}
    )

    shell.run_cell("?fake-dist-xyz")

    mock_help_service.show_help.assert_called_once_with("fake-dist-xyz")
    # Should not also print IPython's default "Object not found" message.
    assert "not found" not in capsys.readouterr().out


def test_clear(shell: PositronShell, mock_ui_service: Mock) -> None:
    """Redirect `%clear` to the Positron UI service's `clear_console` method."""
    shell.run_cell("%clear")

    mock_ui_service.clear_console.assert_called_once_with()


def test_question_mark_help(shell: PositronShell, mock_help_service: Mock) -> None:
    """Redirect `?` to the Positron Help service."""
    shell.run_cell("?")

    mock_help_service.show_help.assert_called_once_with("positron.utils.positron_ipykernel_usage")


def test_console_warning(shell: PositronShell, warning_kwargs):
    """Check message for warnings."""
    filename = get_tmp_directory() + os.sep + "12345678.py"

    with pytest.warns() as record:
        shell.kernel._showwarning(filename=filename, **warning_kwargs)  # noqa: SLF001

        assert len(record) == 1
        assert record[0].filename == "<positron-console-cell-1>"
        assert record[0].message == "this is a warning"


def test_console_warning_logger(shell: PositronShell, caplog, warning_kwargs):
    """Check that Positron files are sent to logs."""
    with caplog.at_level(logging.WARNING):
        shell.kernel._showwarning(filename=Path(__file__), **warning_kwargs)  # noqa: SLF001
        assert "this is a warning" in caplog.text


@pytest.mark.skipif(lightning is None, reason="lightning is not installed")
def test_import_lightning_and_torch_dynamo(shell: PositronShell) -> None:
    # See: https://github.com/posit-dev/positron/issues/5879
    shell.run_cell("import lightning").raise_error()
    # Earlier versions of torch will not have the dynamo module.
    with contextlib.suppress(ModuleNotFoundError):
        shell.run_cell("import torch._dynamo").raise_error()


def test_kernel_info(kernel):
    # 'supported_features' is only added in ipykernel 7.0.0, but we backport it to older versions
    # since it's used by Positron to detect debugger support.
    assert "supported_features" in kernel.kernel_info
    assert "debugger" in kernel.kernel_info["supported_features"]


class TestEditorSysPath:
    """Tests for temporary sys.path modification for editor directory."""

    def test_adds_and_removes_editor_dir(self, shell: PositronShell, tmp_path: Path) -> None:
        """Test that editor directory is added before and removed after cell execution."""
        import sys

        # Create a test file in a different directory
        editor_dir = tmp_path / "editor_dir"
        editor_dir.mkdir()
        test_file = editor_dir / "test_module.py"
        test_file.write_text("x = 42")
        editor_uri = test_file.as_uri()

        # Ensure we're in a different directory
        original_cwd = Path.cwd()
        assert str(editor_dir) != str(original_cwd)

        # Remove editor_dir from sys.path if present
        while str(editor_dir) in sys.path:
            sys.path.remove(str(editor_dir))

        # Add the path (simulates pre_run_cell)
        # with code_location pointing to the test file
        with patch_positron_execute_request({"code_location": {"uri": editor_uri}}):
            added_path = shell._add_editor_dir_to_sys_path()  # noqa: SLF001

        # Check that editor_dir was added to sys.path
        assert added_path == str(editor_dir)
        assert str(editor_dir) in sys.path

        # Store the added path like _handle_pre_run_cell does
        shell._editor_path_added = added_path  # noqa: SLF001

        # Remove the path (simulates post_run_cell)
        shell._remove_editor_dir_from_sys_path()  # noqa: SLF001

        # Check that editor_dir was removed from sys.path
        assert str(editor_dir) not in sys.path

    def test_does_not_add_cwd_to_sys_path(self, shell: PositronShell) -> None:
        """Test that editor directory is NOT added if it matches cwd."""
        import sys

        # Create a test file in cwd
        cwd = Path.cwd()
        test_file = cwd / "test_file_in_cwd.py"
        editor_uri = test_file.as_uri()

        # Count how many times cwd appears in sys.path before
        cwd_str = str(cwd)
        count_before = sys.path.count(cwd_str)

        # Try to add the path, with code_location pointing to a file in cwd
        with patch_positron_execute_request({"code_location": {"uri": editor_uri}}):
            added_path = shell._add_editor_dir_to_sys_path()  # noqa: SLF001

        # Should not have added anything since it's the cwd
        assert added_path is None

        # Check that cwd was not added again
        count_after = sys.path.count(cwd_str)
        assert count_after == count_before

    def test_no_code_location(self, shell: PositronShell) -> None:
        """Test that nothing happens when no code_location is in the execute request."""
        import sys

        sys_path_before = sys.path.copy()

        # Try to add the path, without positron metadata (e.g. console input)
        with patch_positron_execute_request():
            added_path = shell._add_editor_dir_to_sys_path()  # noqa: SLF001

        # Should not have added anything
        assert added_path is None

        # sys.path should be unchanged
        assert sys.path == sys_path_before

    def test_non_file_uri(self, shell: PositronShell) -> None:
        """Test that non-file URIs are ignored."""
        import sys

        sys_path_before = sys.path.copy()

        # Try to add the path - code_location with a non-file URI
        with patch_positron_execute_request({"code_location": {"uri": "untitled:Untitled-1"}}):
            added_path = shell._add_editor_dir_to_sys_path()  # noqa: SLF001

        # Should not have added anything
        assert added_path is None

        # sys.path should be unchanged
        assert sys.path == sys_path_before

    def test_remove_without_add(self, shell: PositronShell) -> None:
        """Test that remove handles the case where no path was added."""
        import sys

        # Ensure _editor_path_added is not set
        shell._editor_path_added = None  # noqa: SLF001

        sys_path_before = sys.path.copy()

        # Remove should be a no-op
        shell._remove_editor_dir_from_sys_path()  # noqa: SLF001

        # sys.path should be unchanged
        assert sys.path == sys_path_before

    def test_path_available_during_cell_execution(
        self, shell: PositronShell, tmp_path: Path
    ) -> None:
        """Test that the editor directory is in sys.path during cell execution."""
        import sys

        # Create a test module in a different directory
        editor_dir = tmp_path / "module_dir"
        editor_dir.mkdir()
        test_module = editor_dir / "my_test_module.py"
        test_module.write_text("TEST_VALUE = 'hello from module'")
        editor_uri = test_module.as_uri()

        # Remove editor_dir from sys.path if present
        while str(editor_dir) in sys.path:
            sys.path.remove(str(editor_dir))

        # Verify the module is not importable before
        assert str(editor_dir) not in sys.path

        # Run a cell that imports the module - this should work because
        # _handle_pre_run_cell adds the editor directory via code_location
        with patch_positron_execute_request({"code_location": {"uri": editor_uri}}):
            result = shell.run_cell("import my_test_module; value = my_test_module.TEST_VALUE")
        result.raise_error()

        # Check that the import worked
        assert shell.user_ns["value"] == "hello from module"

        # After cell execution, the path should be removed
        # (Note: run_cell triggers both pre and post handlers)
        assert str(editor_dir) not in sys.path

        # Clean up the imported module
        shell.user_ns.pop("my_test_module", None)
        shell.user_ns.pop("value", None)
        if "my_test_module" in sys.modules:
            del sys.modules["my_test_module"]

    def test_does_not_add_path_without_code_location(
        self, shell: PositronShell, tmp_path: Path
    ) -> None:
        """Test that sys.path is NOT modified when there is no code_location."""
        import sys

        # Create a test file in a different directory
        editor_dir = tmp_path / "editor_dir_no_exec"
        editor_dir.mkdir()
        test_file = editor_dir / "test_module.py"
        test_file.write_text("x = 42")

        # Ensure we're in a different directory
        original_cwd = Path.cwd()
        assert str(editor_dir) != str(original_cwd)

        # Remove editor_dir from sys.path if present
        while str(editor_dir) in sys.path:
            sys.path.remove(str(editor_dir))

        sys_path_before = sys.path.copy()

        # Try to add the path - with no code_location (e.g. code typed in console)
        with patch_positron_execute_request():
            added_path = shell._add_editor_dir_to_sys_path()  # noqa: SLF001

        # Should not have added anything since there is no code_location
        assert added_path is None

        # sys.path should be unchanged
        assert sys.path == sys_path_before


class TestEditorDunderFile:
    """Tests for setting `__file__` to the file that code was executed from."""

    @pytest.fixture(autouse=True)
    def _clean_dunder_file(self, shell: PositronShell) -> Iterable[None]:
        shell.user_ns.pop("__file__", None)
        shell.user_ns_hidden.pop("__file__", None)
        yield
        shell.user_ns.pop("__file__", None)
        shell.user_ns_hidden.pop("__file__", None)

    def test_sets_dunder_file_from_editor(self, shell: PositronShell, tmp_path: Path) -> None:
        """`__file__` is the executed file, and stays set for later console input."""
        test_file = tmp_path / "script.py"

        with patch_positron_execute_request({"code_location": {"uri": test_file.as_uri()}}):
            shell.run_cell("from_editor = __file__").raise_error()

        # Code typed in the console (no code_location) still sees the last file
        with patch_positron_execute_request():
            shell.run_cell("from_console = __file__").raise_error()

        assert shell.user_ns["from_editor"] == str(test_file)
        assert shell.user_ns["from_console"] == str(test_file)
        assert shell.kernel.variables_service._is_hidden("__file__", shell.user_ns["__file__"])  # noqa: SLF001

    def test_updates_dunder_file_when_file_changes(
        self, shell: PositronShell, tmp_path: Path
    ) -> None:
        """`__file__` follows the most recently executed file."""
        for name in ["a.py", "b.py"]:
            with patch_positron_execute_request(
                {"code_location": {"uri": (tmp_path / name).as_uri()}}
            ):
                shell.run_cell("pass").raise_error()

        assert shell.user_ns["__file__"] == str(tmp_path / "b.py")

    @pytest.mark.parametrize("positron", [None, {"code_location": {"uri": "untitled:Untitled-1"}}])
    def test_keeps_user_dunder_file(self, shell: PositronShell, positron: dict | None) -> None:
        """Console input and non-file editors do not overwrite an existing `__file__`."""
        shell.user_ns["__file__"] = "user_value"

        with patch_positron_execute_request(positron):
            shell.run_cell("pass").raise_error()

        assert shell.user_ns["__file__"] == "user_value"


# Editor URIs as sent on Windows, with the path that each one must convert to.
# VS Code's `URI.toString()` encodes the drive colon as `%3A`.
WINDOWS_EDITOR_URIS = [
    ("file:///c%3A/Users/x/a.py", r"C:\Users\x\a.py"),
    ("file:///C%3a/Users/x/a.py", r"C:\Users\x\a.py"),
    ("file:///c:/Users/x/a.py", r"C:\Users\x\a.py"),
    ("file:///c%3A/Users/x/my%20file%2525.py", r"C:\Users\x\my file%25.py"),
    ("file://server/share/x/a.py", r"\\server\share\x\a.py"),
]


class _WindowsPath(PureWindowsPath):
    cwd = staticmethod(Path.cwd)


class TestWindowsEditorPath:
    """Tests for converting Windows editor URIs to paths, on any platform."""

    @pytest.fixture(autouse=True)
    def _windows_url2pathname(self, monkeypatch: pytest.MonkeyPatch) -> None:
        # On Windows, test the real url2pathname. From Python 3.14 it no longer
        # calls nturl2path. Elsewhere, use nturl2path, the Windows version.
        if os.name == "nt":
            return
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", DeprecationWarning)
            nturl2path = pytest.importorskip("nturl2path")

        monkeypatch.setattr("positron.positron_ipkernel.url2pathname", nturl2path.url2pathname)

    @pytest.fixture(autouse=True)
    def _clean_dunder_file(self, shell: PositronShell) -> Iterable[None]:
        yield
        shell.user_ns.pop("__file__", None)
        shell.user_ns_hidden.pop("__file__", None)

    @pytest.mark.parametrize(("uri", "expected"), WINDOWS_EDITOR_URIS)
    def test_sets_dunder_file(self, shell: PositronShell, uri: str, expected: str) -> None:
        with patch_positron_execute_request({"code_location": {"uri": uri}}):
            shell._set_editor_file()  # noqa: SLF001

        assert ntpath.normcase(shell.user_ns["__file__"]) == ntpath.normcase(expected)

    @pytest.mark.parametrize(("uri", "expected"), WINDOWS_EDITOR_URIS)
    def test_adds_editor_dir_to_sys_path(
        self, shell: PositronShell, uri: str, expected: str
    ) -> None:
        sys_path_before = sys.path.copy()
        # On POSIX, Path treats a Windows path as one name. Parse it as a
        # Windows path so that the parent directory is correct.
        try:
            with (
                patch_positron_execute_request({"code_location": {"uri": uri}}),
                patch("positron.positron_ipkernel.Path", _WindowsPath),
            ):
                added_path = shell._add_editor_dir_to_sys_path()  # noqa: SLF001
        finally:
            sys.path[:] = sys_path_before

        assert added_path is not None
        assert ntpath.normcase(added_path) == ntpath.normcase(ntpath.dirname(expected))

    @pytest.mark.parametrize("working_dir", [r"c:\Users\x", r"C:\USERS\X"])
    def test_does_not_add_working_dir_in_other_case(
        self, shell: PositronShell, monkeypatch: pytest.MonkeyPatch, working_dir: str
    ) -> None:
        """The drive letter's case depends on the Python version, so compare paths ignoring case."""
        monkeypatch.setattr(shell.kernel.ui_service, "working_directory", _WindowsPath(working_dir))
        sys_path_before = sys.path.copy()
        try:
            with (
                patch_positron_execute_request(
                    {"code_location": {"uri": "file:///C%3A/Users/x/a.py"}}
                ),
                patch("positron.positron_ipkernel.Path", _WindowsPath),
            ):
                added_path = shell._add_editor_dir_to_sys_path()  # noqa: SLF001
        finally:
            sys.path[:] = sys_path_before

        assert added_path is None


@pytest.mark.parametrize(
    ("tkinter_imported", "active_eventloop", "already_shown", "expected"),
    [
        (True, None, False, True),
        (False, None, False, False),
        (True, "qt", False, False),
        (True, None, True, False),
    ],
)
def test_show_tk_hint(
    shell: PositronShell,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    *,
    tkinter_imported: bool,
    active_eventloop: str | None,
    already_shown: bool,
    expected: bool,
) -> None:
    """The `%gui tk` hint is shown once tkinter is imported, unless a gui loop is active."""
    if tkinter_imported:
        monkeypatch.setitem(sys.modules, "tkinter", types.ModuleType("tkinter"))
    else:
        monkeypatch.delitem(sys.modules, "tkinter", raising=False)
    monkeypatch.setenv("DISPLAY", ":0")
    monkeypatch.setattr(shell, "active_eventloop", active_eventloop)
    monkeypatch.setattr(shell, "_tk_hint_shown", already_shown)

    shell.run_cell("pass").raise_error()

    assert ("%gui tk" in capsys.readouterr().out) == expected
