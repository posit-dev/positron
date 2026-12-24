#!/usr/bin/env bash
# Starts a new console session for a language and waits until its console is
# ready for input: its "started." line shown, and nothing running. The
# console's Quick Launch control opens a menu, not a quick pick, and its
# references change between snapshots, so this goes through the
# Command Palette instead: Interpreter: Start New Console Session, then the
# runtime picker row that names the language (and --name). When several rows
# match and no --name was given, the first in picker order starts (the
# Suggested one leads), and "picked" and "others" name it and the rest; with
# --name, several matches fail and "shown" lists them.
#
# A fresh window has often started a session already: Python when the
# workspace has a venv, R when it has .R files. When a session of the language
# (and --name) is open, this starts none and reports it ("started": false,
# "sessions"); pass --new to start another. panel.sh sessions lists them all.
# Interpreter discovery takes a while after launch; "no row matches" early on
# can mean it has not finished.
#
# Usage:
#   scripts/start-session.sh --session NAME --language r
#   scripts/start-session.sh --session NAME --language python --name 3.14.6
#   scripts/start-session.sh --session NAME --language r --new
#
# Flags:
#   --session NAME   the @playwright/cli session attached to the instance (or $PW_SESSION)
#   --language LANG  python or r
#   --name TEXT      words the picker row must also hold, each a whole word,
#                    such as a version or "uv", to start one that is not
#                    first. When no row holds them in its label and
#                    description, the path line under each row counts too
#                    (--name .venv, or the path as the row shows it, with
#                    ~ for the home folder). Only interpreters count, not
#                    the picker's action rows (Create Python Environment).
#                    It is typed into the picker's
#                    filter first, so a row below the ones on screen is
#                    found; the filter takes
#                    words in the order the row shows them, and when it
#                    leaves no match the unfiltered rows are tried. When
#                    --name matches no row, or several, the error's "shown"
#                    lists the interpreters of the language in the picker to
#                    choose --name from, and "paths" the path of each, in the
#                    same order; "more" is set when the list had rows it
#                    could not read
#   --timeout SECS   how long to wait for the console to be ready (default 60),
#                    and, first, for a session that is still starting; a
#                    value that is not a positive number is a usage error
#   --new            start a session even when one of the language (and
#                    --name) is open already
#   --answer BUTTON  answer a dialog that holds start-up with this button, such
#                    as "Not Now" for "Create a virtual environment for this
#                    workspace?", and keep waiting for the console. After a
#                    run that failed on such a dialog, run it again with
#                    --answer (without --new): it answers the dialog, waits
#                    for the session the dialog held, and reports it (when
#                    that session does not match --name, it goes on as usual)
#
# Before it opens the picker, it waits for any session still starting (up to
# --timeout), since a new one would queue behind it. Right after launch the
# picker lists interpreters as discovery finds them; while it lists none of the
# language, this reopens it every 2 s for up to 30 s, then fails saying so.
#
# Stdout: one JSON line, e.g.
#   {"ok":true,"started":true,"runtime":"R 4.5.1","sessionId":"r-1a2b3c4d","session":"R 4.5.1"}
#   {"ok":true,"started":false,"sessionId":"r-5e6f7a8b","session":"R 4.5.1","sessions":["R 4.5.1 (r-5e6f7a8b)"],"note":"..."}
# "path" is the path line under the picker row that started, when it has one.
# The sessionId is what console tabs and the MCP tools name the session by;
# with several open sessions matching, it is null and "sessions" lists them.
# Exit code: 0 when the console is ready, 1 when it is not, 2 on a usage error
# (a --name or --answer given with no value or an empty one is one).
#
# Required tools on PATH: node, jq.

# Implemented in dp-console.ts.
exec node "$(dirname "${BASH_SOURCE[0]}")/dp.ts" start-session "$@"
