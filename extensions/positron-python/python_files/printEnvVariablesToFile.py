# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License.

import os
import sys

# --- Start Positron ---
# The deactivate scripts only read these variables
SAVED_VARIABLES = ("PATH", "PS1", "PYTHONHOME")
# --- End Positron ---

# Prevent overwriting itself, since sys.argv[0] is the path to this file
if len(sys.argv) > 1:
    # Last argument is the target file into which we'll write the env variables line by line.
    output_file = sys.argv[-1]
else:
    raise ValueError("Missing output file argument")

# --- Start Positron ---
# with open(output_file, "w") as outfile:
#     for key, val in os.environ.items():
#         outfile.write(f"{key}={val}\n")
fd = os.open(output_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
# The mode above only applies to a new file, so restrict a file left by an older version too.
os.chmod(output_file, 0o600)  # noqa: PTH101
with os.fdopen(fd, "w") as outfile:
    for key in SAVED_VARIABLES:
        if key in os.environ:
            outfile.write(f"{key}={os.environ[key]}\n")
# --- End Positron ---
