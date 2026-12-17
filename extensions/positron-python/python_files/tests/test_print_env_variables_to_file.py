#
# Copyright (C) 2026 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#

import os
import pathlib
import stat
import subprocess
import sys

import pytest

SCRIPT_PATH = pathlib.Path(__file__).parent.parent / "printEnvVariablesToFile.py"


def run_script(output_file: pathlib.Path, env: dict) -> None:
    subprocess.run([sys.executable, str(SCRIPT_PATH), str(output_file)], env=env, check=True)


def test_saves_only_deactivate_variables(tmp_path: pathlib.Path):
    output_file = tmp_path / "envVars.txt"
    env = {
        "PATH": os.environ["PATH"],
        "PS1": "$ ",
        "PYTHONHOME": sys.base_prefix,
        "SOMETHING": "else",
    }
    if sys.platform == "win32":
        env["SYSTEMROOT"] = os.environ["SYSTEMROOT"]

    run_script(output_file, env)

    assert output_file.read_text().splitlines() == [
        f"PATH={env['PATH']}",
        "PS1=$ ",
        f"PYTHONHOME={sys.base_prefix}",
    ]


def test_skips_unset_variables(tmp_path: pathlib.Path):
    output_file = tmp_path / "envVars.txt"
    env = {"PATH": os.environ["PATH"]}
    if sys.platform == "win32":
        env["SYSTEMROOT"] = os.environ["SYSTEMROOT"]

    run_script(output_file, env)

    assert output_file.read_text().splitlines() == [f"PATH={env['PATH']}"]


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no POSIX file modes")
def test_overwrites_old_file_and_restricts_it_to_the_owner(tmp_path: pathlib.Path):
    output_file = tmp_path / "envVars.txt"
    output_file.write_text("SOMETHING=else\n")
    output_file.chmod(0o644)

    run_script(output_file, {"PATH": os.environ["PATH"]})

    assert output_file.read_text() == f"PATH={os.environ['PATH']}\n"
    assert stat.S_IMODE(output_file.stat().st_mode) == 0o600


def test_missing_output_file_argument_fails():
    result = subprocess.run([sys.executable, str(SCRIPT_PATH)], capture_output=True, text=True)

    assert result.returncode != 0
    assert "Missing output file argument" in result.stderr
