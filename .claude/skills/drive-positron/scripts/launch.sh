#!/usr/bin/env bash
# Launches Positron from source in an isolated profile for UI automation.
#
# This is a maintained fork of .agents/skills/launch/scripts/launch.sh. Compare
# it with the upstream script when that file changes; fixes are not inherited
# automatically.
#
# Positron-specific behavior:
#   1. Uses a short run directory to keep macOS IPC socket paths below 104 bytes.
#   2. Seeds the profile from $POSITRON_DEV_USER_DATA_DIR or ~/.positron-dev.
#   3. Provides an isolated shared-data directory and unique debug ports.
#   4. Rechecks process liveness after CDP starts, catching late startup crashes.
#   5. Runs on Windows (Git Bash) as well as macOS and Linux: falls back to tar
#      where rsync is absent, and converts paths for the native Electron binary.
#
# Usage:
#   launch.sh [--agents] [--source-user-data-dir <path>] [--repo <vscode-repo-root>]
#             [--app <packaged Positron binary>] [--web [--browser <chromium>] [--server <positron-server>]]
#             [--reuse-profile <run dir>]
#             [--clone-extensions] [--full] [--no-default-app-args]
#             [--keep-first-run-prompts] [--keep-dev-reload-key] [--no-pyrefly]
#             [--workspace-trust] [--show-window]
#             [--pass-env <NAME>]...
#             [-- <extra code.sh args>]
#   launch.sh -- --folder-uri file:///private/tmp/ws --log debug
#
# Everything before the `--` configures the launcher; everything after it goes
# to the app. A launcher flag after the `--` is not reported: the app ignores
# it and the launcher keeps its default, so a misplaced --source-user-data-dir
# copies the real ~/.positron-dev.
#
# Secret env vars: the app starts without any variable that
# looks like a secret (see test/e2e/infra/appEnv.ts). --pass-env NAME (repeatable) lets NAME through.
#
# App arguments worth passing (after the `--`):
#   --folder-uri file:///private/tmp/ws
#                       Open a workspace; a bare positional folder may be
#                       discarded. Use /private/tmp, not /tmp, on macOS. On
#                       Windows build it with cygpath -m:
#                       --folder-uri "file:///$(cygpath -m /tmp/ws)"
#                       It reaches the app as --folder-uri=URL (--file-uri
#                       too): Electron on Windows exits silently when any
#                       argument follows a separate URL-like one.
#   --log debug         Without it the "[Runtime startup] Phase changed" lines
#                       are missing, and code.log has no logsPath: line.
#   --force-device-scale-factor=2
#                       A HiDPI window: devicePixelRatio 2 on any display, such
#                       as CI's, which is at 1. Read window.devicePixelRatio to
#                       confirm it. The window opens maximized, since at a
#                       forced scale its default size can shrink to the
#                       app's minimum; where the display is at 1 it is still
#                       half as wide and tall in CSS pixels. Screenshots
#                       stay in CSS pixels. A later launch on the same
#                       profile without the flag gets its old size back.
#
# App arguments the launcher supplies (repeat one after `--` to override it):
#   --disable-workspace-trust  without it a fresh profile starts in restricted
#                       mode with extensions off, and an empty interpreter
#                       picker looks like a product bug; --workspace-trust
#                       leaves out this one alone
#   --use-mock-keychain keeps the OS keychain out (a GitHubLoginFailed log line
#                       is expected)
#   --password-store=basic  (Linux) keeps the "An OS keyring couldn't be
#                       identified" dialog from blocking the window where no
#                       keyring runs, as in CI
#   --skip-welcome      keeps the Welcome editor from taking focus
#   --disable-backgrounding-occluded-windows, --disable-renderer-backgrounding
#                       keep a covered window painting; otherwise every click
#                       and element screenshot times out on Playwright's
#                       stability check while keys and eval still work
#   --shared-data-dir, --logsPath (<runDir>/logs), and the CDP and inspect ports
# --no-default-app-args drops all but the last line, only for testing what they suppress
# (the workspace trust prompt, say).
#
# It reads the source profile one way (no --delete) and writes only to the
# copy. In the copy, it also sets files.simpleDialog.enable and
# window.dialogStyle "custom" (in-app dialogs CDP can see and click, in place of
# native ones), and, unless --keep-first-run-prompts, turns off the two
# first-run prompts, and, unless --keep-dev-reload-key, removes the source
# build's Reload Window key in keybindings.json. It excludes locks, caches, logs
# and workspace storage, so it can run beside a normal development instance.
#
# Stdout: one JSON line: pid, cdpPort, runDir, logFile, userDataDir and the
# other ports. Diagnostics go to stderr. Each start adds a line to
# instances.log beside the run directories (/tmp/positron-dev-launch/).
#
# Before starting the app it runs build/lib/preLaunch.ts against the checkout
# (see SKILL.md, "Know what this changes in your checkout"). --help prints this
# header.
#
# Flags:
#   --agents            Open the Agents window instead of the workbench: the
#                       app's own --agents, put first among its arguments. The
#                       JSON line then says "agents": true. Drive its chat
#                       input with monaco-paste.sh.
#   --app <binary>      Start a packaged Positron build (a daily or a release)
#                       instead of the checkout: the executable inside it, such as
#                       Positron.app/Contents/MacOS/Positron. It gets the same
#                       profile copy, ports and logs; no checkout is needed and
#                       pre-launch does not run.
#   --web               Start Positron Web instead of the desktop app: the
#                       checkout's server (scripts/code-server.sh) on the
#                       profile copy, and a Chromium on its URL whose CDP port
#                       is the cdpPort printed, so attach, stop.sh and the
#                       helpers work as for the desktop app. stop.sh stops the
#                       server too. The JSON line adds "web": true, url,
#                       serverPid, serverPort and serverLog; logs/ holds the
#                       server's logs (the window's own logs stay in the
#                       browser). Needs a license: the issuer at
#                       <repo parent>/positron-license/pdol/target/debug/pdol,
#                       or POSITRON_LICENSE_KEY or POSITRON_LICENSE_KEY_FILE in
#                       the environment. A key is issued for one connection
#                       token: $DRIVE_POSITRON_WEB_TOKEN names the token, so a
#                       key issued ahead (as CI does, with no issuer left for
#                       the run) serves every launch; with a key and no issuer
#                       it is required. After `--`, --folder-uri opens that
#                       folder (in the URL, ?folder=), --log LEVEL goes to the
#                       server, and anything else goes to the browser
#                       (--no-sandbox, GL switches).
#                       macOS and Linux only; not with --app, --agents,
#                       --reuse-profile or --file-uri.
#   --server <path>     The server --web starts: a packaged build's
#                       bin/positron-server, such as main's daily from
#                       cdn.posit.co/positron/dailies/server, in place of the
#                       checkout's scripts/code-server.sh. A packaged server
#                       runs no issuer, so with only the issuer at hand
#                       launch.sh issues the key itself, signed with the dev
#                       key, which only a dev build trusts. A release build,
#                       such as main's daily, needs a license.lic beside its
#                       license-manager, which serves any token. Linux only,
#                       as the builds are.
#   --browser <path>    The Chromium --web starts. Default:
#                       $DRIVE_POSITRON_BROWSER, else Playwright's Chromium,
#                       else an installed Google Chrome or Chromium.
#   --source-user-data-dir <path>
#                       The profile to copy, such as a minimal seed made with
#                       mkdir -p /tmp/seed/User and a settings.json, or one
#                       reseed.sh wrote.
#   --clone-extensions  Copy the source extensions/ into the new profile (~10s).
#                       Default: start with an EMPTY extensions/ dir - fastest
#                       and conflict-free, but no third-party extensions.
#   --full              Copy the entire profile (incl. extensions). Use if the
#                       slim copy is missing something you need.
#   --keep-first-run-prompts
#                       Show the prompts a fresh profile raises on startup (import
#                       settings from VS Code; let a coding agent on PATH run code).
#                       Default: suppress them in the disposable profile, since
#                       every run would otherwise dismiss them by hand.
#   --keep-dev-reload-key
#                       Keep the key only a source build binds to Reload Window:
#                       Ctrl+R (Cmd+R on macOS). On Linux and Windows it takes
#                       Ctrl+R from the console's Reverse History Search, which
#                       a release build opens. Default: remove the binding in
#                       the disposable profile, so the key does what it does for
#                       users; not with --app, which has no such key. With the
#                       flag, a profile an earlier launch removed it from
#                       (--reuse-profile, a reseed.sh seed) gets it back. The
#                       palette's Reload Window and window.sh reload work
#                       either way.
#   --workspace-trust   Leave workspace trust on, to test Restricted Mode: the
#                       folder opens untrusted, with no session and most
#                       extensions off. To trust it, run palette-run.sh
#                       'Workspaces: Manage Workspace Trust', then ui.sh click
#                       button Trust --in dialog (the editor opens as a modal).
#                       A window with no folder is trusted, and so is a folder
#                       the source profile trusted before: use a seed profile
#                       and check the status bar for Restricted Mode. Default:
#                       trust is off, so every folder is trusted.
#   --no-pyrefly        Disable the Pyrefly extension (meta.pyrefly), which gives
#                       Python files hover, completions, outline and diagnostics,
#                       through the same `extensions.allowed` entry the e2e tests
#                       use. Default: leave it on, as users have it.
#   --show-window       Show the window. On macOS, launch.sh hides it by default so
#                       that it does not take focus from whoever is using the
#                       machine: a source build gets --hidden-window, and
#                       --web's browser gets --headless=new. An --app build
#                       always shows its window. Windows and Linux show it
#                       unless you pass that argument after the `--`.
#   --reuse-profile <run dir>
#                       Start on a stopped run's own profile, everything it
#                       wrote kept (workspace storage, extensions installed,
#                       recent files), copied into this run's directory, for
#                       a relaunch of the same instance. Stop that run first
#                       without deleting it: palette-run.sh 'Close Window' (it
#                       saves the window's state; macOS has no Quit in the
#                       palette, and Cmd+Q cannot be sent through CDP), then
#                       stop.sh --cdp-port PORT with no --run-dir. Then
#                       launch.sh --reuse-profile <its runDir> -- --folder-uri
#                       ... (the same folder, or a file to open). Refused while
#                       that run's CDP port (from instances.log) answers.
#                       reseed.sh is the lighter way: a seed of the global state
#                       only, for a warm start rather than the same profile.
#
# Defaults:
#   --source-user-data-dir  $POSITRON_DEV_USER_DATA_DIR (else ~/.positron-dev)
#   --repo                  $PWD if it looks like a Positron checkout

set -euo pipefail
umask 077
DIR="$(dirname "${BASH_SOURCE[0]}")"
# A usage error: the error on stderr, a FAILED line in the action log, exit 2.
ARGV=("$@")
usage_error() { exec node "$DIR/dp.ts" usage-error --text "${0##*/}" "$1" ${ARGV[@]+"${ARGV[@]}"}; }

# Platform and tool detection. Git Bash on Windows (MSYS) ships neither rsync
# nor pgrep, and Electron there cannot read MSYS-style paths such as /tmp/x.
case "$(uname -s)" in
	MINGW*|MSYS*|CYGWIN*) IS_WINDOWS=1 ;;
	*) IS_WINDOWS=0 ;;
esac
if command -v rsync >/dev/null 2>&1; then
	HAVE_RSYNC=1
else
	HAVE_RSYNC=0
fi

# Convert a path for the Electron binary. On Windows the app is a native
# executable that cannot read MSYS paths, and MSYS argument translation does not
# reliably rewrite them inside --flag=value pairs. Elsewhere this is a no-op.
to_native_path() {
	if [[ "$IS_WINDOWS" == "1" ]]; then
		cygpath -m "$1"
	else
		printf '%s\n' "$1"
	fi
}

# Whether a process is still running. On Windows the launch PID is a native
# Windows PID (see the launch block below), which MSYS `kill` does not
# reliably address, so ask Windows instead. Elsewhere this is `kill -0`.
#
# CSV output is matched on the quoted PID field so the digits cannot also match
# the memory column: plain output for PID 268 would match "4,268 K".
is_process_alive() {
	if [[ "$IS_WINDOWS" == "1" ]]; then
		tasklist //FI "PID eq $1" //FO CSV //NH 2>/dev/null | grep -q "\"$1\""
	else
		kill -0 "$1" 2>/dev/null
	fi
}

# Escape a value for literal use inside a generated batch file. cmd.exe expands
# `%` when it runs the wrapper, and `%1`-`%9` are positional parameters, so a
# percent-encoded path silently loses characters: `file:///c%3A/my%20dir` would
# reach the app as `file:///cA/my0dir`. Doubling `%` makes cmd emit one.
#
# This assumes exactly one expansion pass, which holds only because the wrapper
# invokes code.bat without `call`. See the note at the write site.
cmd_escape() {
	printf '%s' "${1//%/%%}"
}

# Sets EXTRA_ARGS to the app arguments given, each URI flag joined to its value.
#
# Electron on Windows exits with -1, before it logs anything, when an argument
# that looks like a URL (a scheme and a colon, as file:///C:/ws is) has any
# other argument after it, short of a `--`: its guard against a URL protocol
# handler smuggling in switches (CVE-2018-1000006). So `--folder-uri URL --log
# debug` never opens a window. Pass --folder-uri and --file-uri with their
# values as one argument, --folder-uri=URL, which the app reads the same way,
# and on Windows refuse any other URL that has arguments after it. A flag in
# the value's place (--folder-uri --log) is no value: it is left for the app to
# report. Nothing after a `--` is touched; the app reads it all as file names.
# test/launch-args.test.ts runs this function alone.
join_uri_args() {
	local args=("$@") arg i
	EXTRA_ARGS=()
	for (( i = 0; i < ${#args[@]}; i++ )); do
		arg="${args[i]}"
		if [[ "$arg" == --folder-uri || "$arg" == --file-uri ]] && (( i + 1 < ${#args[@]} )) && [[ "${args[i + 1]}" != -* ]]; then
			EXTRA_ARGS+=("$arg=${args[i + 1]}")
			i=$(( i + 1 ))
			continue
		fi
		if [[ "$IS_WINDOWS" == "1" && "$arg" =~ ^[A-Za-z][^:[:space:]]+: ]] && (( i + 1 < ${#args[@]} )); then
			usage_error "$arg looks like a URL to Electron, which exits on Windows when arguments follow one; put it last, or join it to its flag as --flag=URL"
		fi
		if [[ "$arg" == -- ]]; then
			EXTRA_ARGS+=("${args[@]:i}")
			return
		fi
		EXTRA_ARGS+=("$arg")
	done
}

# Copy a directory tree, honoring rsync-style exclude patterns.
#
# Prefers rsync where it exists so the established macOS and Linux behavior is
# unchanged, and falls back to a streaming tar pipe on Windows. The tar path
# skips excluded directories rather than copying and then deleting them, which
# matters because the caches being excluded can run to gigabytes.
#
# Exclude patterns use rsync semantics: a leading slash anchors the pattern at
# the transfer root, anything else matches at any depth. GNU tar's default
# non-anchored matching produces the same result once a leading slash has been
# rewritten to './'.
copy_tree() {
	local src="$1" dst="$2"
	shift 2
	mkdir -p "$dst"

	local excl=()
	local pattern
	if [[ "$HAVE_RSYNC" == "1" ]]; then
		for pattern in "$@"; do
			excl+=("--exclude=$pattern")
		done
		rsync -a ${excl[@]+"${excl[@]}"} "$src/" "$dst/"
		return
	fi

	for pattern in "$@"; do
		if [[ "$pattern" == /* ]]; then
			excl+=("--exclude=.$pattern")
		else
			excl+=("--exclude=$pattern")
		fi
	done
	( cd "$src" && tar -cf - ${excl[@]+"${excl[@]}"} . ) | ( cd "$dst" && tar -xf - )
}

# A file the source profile holds as a symlink is copied as a symlink, and a
# write would go through it to the developer's own file. Makes $1 a regular
# file with the same content (empty when the link is broken).
own_copy() {
	[[ -L "$1" ]] || return 0
	cp -L "$1" "$1.own" 2>/dev/null || : > "$1.own"
	mv -f "$1.own" "$1"
}

# A source build binds Ctrl+R (Cmd+R on macOS) to Reload Window, at a weight
# above the console's Reverse History Search, so on Linux and Windows the key
# reloads the window where a release build opens the search. `add` puts a rule
# in the keybindings file $1 that removes that binding; `drop` takes the rule
# out, for a profile an earlier launch wrote it to. The rule names no key and
# the binding's own `when`, so it is the same on every platform and removes
# nothing a release build has. Prints "changed" when it wrote the file.
# test/launch-keybindings.test.ts runs this function alone.
dev_reload_key_rule() {
	node - "$1" "$2" <<'NODE'
	const fs = require('fs');
	const [f, mode] = process.argv.slice(2);
	const RULE = '{ "command": "-workbench.action.reloadWindow", "when": "isDevelopment" }';
	let text = '';
	try { text = fs.readFileSync(f, 'utf8'); }
	catch (e) {
		if (e.code !== 'ENOENT') { console.error('[launch.sh] cannot read ' + f + ': ' + e.message); process.exit(1); }
	}
	const write = t => { fs.writeFileSync(f, t); console.log('changed'); };
	if (text.trim() === '') {
		if (mode === 'add') { write('[\n\t' + RULE + '\n]\n'); }
		process.exit(0);
	}
	// The file is JSONC. `code` is the text with comments blanked, and `bare`
	// has strings blanked too, so a bracket or comma in either is not counted.
	let code = '', bare = '';
	for (let i = 0; i < text.length;) {
		const two = text.slice(i, i + 2);
		let end = i + 1, kind = '';
		if (text[i] === '"') {
			kind = 'string';
			while (end < text.length && text[end] !== '"' && text[end] !== '\n') { end += text[end] === '\\' ? 2 : 1; }
			end = Math.min(end + 1, text.length);
		} else if (two === '//') {
			kind = 'comment';
			end = text.indexOf('\n', i); if (end === -1) { end = text.length; }
		} else if (two === '/*') {
			kind = 'comment';
			end = text.indexOf('*/', i + 2); end = end === -1 ? text.length : end + 2;
		}
		const chunk = text.slice(i, end), blank = chunk.replace(/[^\n]/g, ' ');
		code += kind === 'comment' ? blank : chunk;
		bare += kind ? blank : chunk;
		i = end;
	}
	// Comments alone are an empty file: the rule goes after them.
	if (bare.trim() === '') {
		if (mode === 'add') { write(text.trimEnd() + '\n[\n\t' + RULE + '\n]\n'); }
		process.exit(0);
	}
	const open = bare.search(/\S/), close = bare.lastIndexOf(']');
	if (bare[open] !== '[' || close < open) {
		if (mode !== 'add') { process.exit(0); }
		console.error('[launch.sh] keybindings.json is not an array - refusing to clobber it: ' + f);
		process.exit(1);
	}
	// The rule, where the array already holds it: [start, end) of each object.
	const found = [];
	for (let i = open + 1, depth = 0, start = 0; i < close; i++) {
		if (bare[i] === '{' && depth++ === 0) { start = i; }
		if (bare[i] === '}' && --depth === 0) {
			let o;
			try { o = JSON.parse(code.slice(start, i + 1)); } catch { continue; }
			if (o.command === '-workbench.action.reloadWindow' && o.when === 'isDevelopment' && !o.key) { found.push([start, i + 1]); }
		}
	}
	if (mode === 'add') {
		if (found.length) { process.exit(0); }
		// The comma goes after the last rule itself, before any comment that follows it.
		const last = open + 1 + bare.slice(open + 1, close).trimEnd().length;
		const comma = last === open + 1 || bare[last - 1] === ',' ? '' : ',';
		write(text.slice(0, last) + comma + text.slice(last, close).trimEnd() + '\n\t' + RULE + '\n' + text.slice(close));
		process.exit(0);
	}
	if (!found.length) { process.exit(0); }
	// Last first, so the offsets of the ones before it still hold.
	const cut = (from, to) => { text = text.slice(0, from) + text.slice(to); bare = bare.slice(0, from) + bare.slice(to); };
	for (const [start, end] of found.reverse()) {
		// Take the rule's comma with it: the one after, else the one before.
		const after = end + bare.slice(end).search(/\S/);
		const before = bare.slice(0, start).trimEnd().length - 1;
		if (bare[after] === ',') { cut(start, after + 1); }
		else if (bare[before] === ',') { cut(before, end); }
		else { cut(start, end); }
	}
	write(text);
NODE
}

AGENTS=0
SOURCE_UDD="${POSITRON_DEV_USER_DATA_DIR:-$HOME/.positron-dev}"
REPO=""
PASS_ENV=()
APP=""
EXTRA_ARGS=()
CLONE_EXTENSIONS=0
FULL=0
DEFAULT_APP_ARGS=1
FIRST_RUN_PROMPTS=0
DEV_RELOAD_KEY=0
NO_PYREFLY=0
REUSE=""
WEB=0
BROWSER="${DRIVE_POSITRON_BROWSER:-}"
BROWSER_GIVEN=0
SERVER_BIN=""

# Supplied by the launcher, not the caller: without --disable-workspace-trust a
# fresh profile starts in restricted mode with extensions disabled, which reads
# as missing functionality rather than as a launch problem. The two Chromium
# switches keep the renderer painting when the window is fully covered; without
# them Playwright's actionability checks wait for a frame that never comes.
AUTOMATION_ARGS=(--use-mock-keychain --disable-workspace-trust --skip-welcome
	--disable-backgrounding-occluded-windows --disable-renderer-backgrounding)
if [[ "$(uname -s)" == Linux ]]; then
	AUTOMATION_ARGS+=(--password-store=basic)
fi
WORKSPACE_TRUST=0
SHOW_WINDOW=0
[[ "$(uname -s)" == Darwin ]] || SHOW_WINDOW=1

# Takes --disable-workspace-trust out of AUTOMATION_ARGS, for --workspace-trust.
keep_workspace_trust() {
	local kept=() arg
	for arg in "${AUTOMATION_ARGS[@]}"; do
		[[ "$arg" == --disable-workspace-trust ]] || kept+=("$arg")
	done
	AUTOMATION_ARGS=("${kept[@]}")
}

while [[ $# -gt 0 ]]; do
	case "$1" in
		--source-user-data-dir=*|--repo=*|--reuse-profile=*|--app=*|--pass-env=*|--browser=*|--server=*) set -- "${1%%=*}" "${1#*=}" "${@:2}" ;;  # --flag=value is --flag value, as in the dp.ts helpers
		--agents) AGENTS=1; shift ;;
		--web) WEB=1; shift ;;
		--browser) BROWSER="${2-}"; BROWSER_GIVEN=1; shift 2 || usage_error "$1 needs a value" ;;
		--server) SERVER_BIN="${2-}"; shift 2 || usage_error "$1 needs a value" ;;
		--source-user-data-dir) SOURCE_UDD="${2-}"; shift 2 || usage_error "$1 needs a value" ;;
		--repo) REPO="${2-}"; shift 2 || usage_error "$1 needs a value" ;;
		--app) APP="${2-}"; shift 2 || usage_error "$1 needs a value" ;;
		--clone-extensions|--copy-extensions) CLONE_EXTENSIONS=1; shift ;;
		--full) FULL=1; shift ;;
		--no-default-app-args) DEFAULT_APP_ARGS=0; shift ;;
		--keep-first-run-prompts) FIRST_RUN_PROMPTS=1; shift ;;
		--keep-dev-reload-key) DEV_RELOAD_KEY=1; shift ;;
		--workspace-trust) WORKSPACE_TRUST=1; shift ;;
		--show-window) SHOW_WINDOW=1; shift ;;
		--no-pyrefly) NO_PYREFLY=1; shift ;;
		--pass-env) [[ -n "${2-}" ]] || usage_error "$1 needs a value"; PASS_ENV+=(--keep "$2"); shift 2 ;;
		--reuse-profile) REUSE="${2-}"; shift 2 || usage_error "$1 needs a value" ;;
		-h|--help) exec node "$DIR/dp.ts" help "$0" ;;
		--) shift; EXTRA_ARGS=("$@"); break ;;
		*) usage_error "unknown argument $1" ;;
	esac
done
join_uri_args ${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}
[[ "$WORKSPACE_TRUST" == "1" ]] && keep_workspace_trust

if [[ "$WEB" == "1" ]]; then
	[[ "$IS_WINDOWS" == "1" ]] && usage_error "--web runs on macOS and Linux only"
	[[ -n "$APP" ]] && usage_error "--web starts the checkout's server; it cannot start a packaged --app"
	[[ "$AGENTS" == "1" ]] && usage_error "--web cannot open the Agents window"
	[[ -n "$REUSE" ]] && usage_error "--web cannot --reuse-profile: the window's state is in the browser, not the profile"
	# The server reads the license from the environment, which the secret strip would empty.
	PASS_ENV+=(--keep POSITRON_LICENSE_KEY --keep POSITRON_LICENSE_KEY_FILE)
elif [[ "$BROWSER_GIVEN" == "1" ]]; then
	usage_error "--browser is for --web"
elif [[ -n "$SERVER_BIN" ]]; then
	usage_error "--server is for --web"
fi

if [[ -n "$APP" ]]; then
	[[ -f "$APP" && -x "$APP" ]] || usage_error "--app: no executable at $APP"
elif [[ -z "$REPO" ]]; then
	if [[ -x "$PWD/scripts/code.sh" ]]; then
		REPO="$PWD"
	else
		echo "Could not find a Positron checkout in $PWD. Pass --repo <path>." >&2
		exit 2
	fi
fi

if [[ "$WEB" == "1" ]]; then
	if [[ -n "$SERVER_BIN" ]]; then
		[[ -f "$SERVER_BIN" && -x "$SERVER_BIN" ]] || usage_error "--server: no executable at $SERVER_BIN"
	else
		[[ -x "$REPO/scripts/code-server.sh" ]] || { echo "[launch.sh] --web: no scripts/code-server.sh in $REPO. Pass --repo <positron checkout>." >&2; exit 2; }
	fi
	# scripts/code-server.js mints a key when it finds this issuer; else the
	# server reads POSITRON_LICENSE_KEY. Fail now, not after the profile copy.
	ISSUER="$(cd "$REPO/.." && pwd)/positron-license/pdol/target/debug/pdol"
	# A packaged server also takes a license file beside its license-manager, which no token binds.
	SERVER_LIC=""
	[[ -n "$SERVER_BIN" ]] && SERVER_LIC=$(ls "$(dirname "$(dirname "$SERVER_BIN")")"/resources/activation/linux/*/license.lic 2>/dev/null | head -1 || true)
	if [[ ! -x "$ISSUER" && -z "${POSITRON_LICENSE_KEY:-}" && -z "${POSITRON_LICENSE_KEY_FILE:-}" && -z "$SERVER_LIC" ]]; then
		echo "[launch.sh] --web: Positron Web needs a license, and there is no issuer at $ISSUER and no POSITRON_LICENSE_KEY or POSITRON_LICENSE_KEY_FILE. Link a built positron-license checkout there, or set one of the two (Posit-internal)." >&2
		exit 2
	fi
	# A key is issued for one connection token; with no issuer to issue one for a
	# new token, the key's own token has to be the one the server gets.
	if [[ ! -x "$ISSUER" && -z "$SERVER_LIC" && ( -n "${POSITRON_LICENSE_KEY:-}" || -n "${POSITRON_LICENSE_KEY_FILE:-}" ) && -z "${DRIVE_POSITRON_WEB_TOKEN:-}" ]]; then
		echo "[launch.sh] --web: a license key is valid only for the connection token it was issued for. Set DRIVE_POSITRON_WEB_TOKEN to that token." >&2
		exit 2
	fi
	if [[ -n "${DRIVE_POSITRON_WEB_TOKEN:-}" && ! "$DRIVE_POSITRON_WEB_TOKEN" =~ ^[A-Za-z0-9_-]{8,}$ ]]; then
		echo "[launch.sh] --web: DRIVE_POSITRON_WEB_TOKEN must be 8 or more letters, digits, - or _." >&2
		exit 2
	fi
	if [[ -z "$BROWSER" ]]; then
		BROWSER=$(cd "$REPO" && node -e 'try { const p = require("playwright").chromium.executablePath(); if (require("fs").existsSync(p)) { console.log(p); } } catch {}' 2>/dev/null || true)
	fi
	if [[ -z "$BROWSER" ]]; then
		for candidate in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" "/Applications/Chromium.app/Contents/MacOS/Chromium" \
			"$(command -v google-chrome || true)" "$(command -v chromium || true)" "$(command -v chromium-browser || true)"; do
			[[ -n "$candidate" && -x "$candidate" ]] && { BROWSER="$candidate"; break; }
		done
	fi
	[[ -n "$BROWSER" && -x "$BROWSER" ]] || { echo "[launch.sh] --web: no Chromium found${BROWSER:+ at $BROWSER}. Run pnpm exec playwright install chromium, or pass --browser <path>." >&2; exit 2; }
	# Sort the app arguments: the folder and --log are the server's, the rest
	# (--no-sandbox, GL switches) are Chromium's, as they are Electron's.
	SERVER_APP_ARGS=()
	BROWSER_ARGS=()
	WEB_FOLDER=""
	for (( i = 0; i < ${#EXTRA_ARGS[@]}; i++ )); do
		arg="${EXTRA_ARGS[i]}"
		case "$arg" in
			--folder-uri=*)
				# Resolved, because the window ignores a folder that is not its
				# canonical path (/tmp for /private/tmp on macOS).
				folder=$(node -e 'console.log(require("url").fileURLToPath(process.argv[1]))' "${arg#*=}") || usage_error "--folder-uri: not a file URL: ${arg#*=}"
				[[ -d "$folder" ]] || usage_error "--folder-uri: no folder at $folder"
				WEB_FOLDER="$(cd "$folder" && pwd -P)" ;;
			--file-uri|--file-uri=*) usage_error "--web cannot open a --file-uri; open the folder and then the file" ;;
			--log=*) SERVER_APP_ARGS+=("$arg") ;;
			--log) SERVER_APP_ARGS+=("$arg" "${EXTRA_ARGS[i + 1]-}"); i=$(( i + 1 )) ;;
			*) BROWSER_ARGS+=("$arg") ;;
		esac
	done
fi

if [[ -n "$REUSE" ]]; then
	if [[ ! -d "$REUSE/user-data" ]]; then
		echo "--reuse-profile: no user-data in $REUSE; pass the runDir launch.sh printed" >&2
		exit 2
	fi
	# A profile the app still has open copies torn: the run must be stopped.
	OLD_PORT=$(sed -n "s|.* start cdp=\([0-9]*\) pid=[^ ]* ${REUSE%/}\$|\1|p" "$(dirname "$REUSE")/instances.log" 2>/dev/null | tail -1)
	if [[ -n "$OLD_PORT" ]] && curl -sf -o /dev/null --max-time 2 "http://127.0.0.1:$OLD_PORT/json/version" 2>/dev/null; then
		echo "--reuse-profile: the run in $REUSE is still running (CDP port $OLD_PORT); close its window and stop it first: stop.sh --cdp-port $OLD_PORT (no --run-dir, which deletes it)" >&2
		exit 2
	fi
	SOURCE_UDD="$REUSE/user-data"
fi

if [[ ! -d "$SOURCE_UDD" ]]; then
	echo "Source user-data-dir does not exist: $SOURCE_UDD" >&2
	echo "Pass --source-user-data-dir <path> or set POSITRON_DEV_USER_DATA_DIR." >&2
	exit 2
fi

# Hold every socket open until all four are bound. Picking them one at a time
# can return the same freed port twice, and a shared CDP/inspect port breaks attach.
read -r CDP_PORT EXTHOST_PORT MAIN_PORT AGENTHOST_PORT SERVER_PORT < <(node -e '
	const net = require("net");
	const servers = [0, 1, 2, 3, 4].map(() => net.createServer());
	Promise.all(servers.map(s => new Promise(r => s.listen(0, "127.0.0.1", r)))).then(() => {
		console.log(servers.map(s => s.address().port).join(" "));
		servers.forEach(s => s.close());
	});
') || true
if [[ -z "$SERVER_PORT" ]]; then
	echo "[launch.sh] could not pick free debug ports" >&2
	exit 1
fi

STAMP=$(date +%Y%m%d-%H%M%S)-$$
# Keep the run directory short enough for the main-process Unix socket. Windows
# uses named pipes instead, so the length limit does not apply there.
RUN_DIR="${POSITRON_LAUNCH_TMP:-/tmp}/positron-dev-launch/$STAMP"
DEST_UDD="$RUN_DIR/user-data"
SHARED_DATA_DIR="$RUN_DIR/shared-data"
mkdir -p "$DEST_UDD" "$SHARED_DATA_DIR"

# Use a deny-list so newly introduced profile data is copied by default.
# Leading-slash patterns match only at the profile root.
EXCLUDES=(
	'/extensions'                                       # handled separately below
	'/workspaceStorage' 'User/workspaceStorage'         # per-workspace state, incl. chat sessions
	'User/History'                                      # local file edit history
	'/CachedExtensionVSIXs'                             # backup VSIXs
	'/logs'
	'/Cache' '/Code Cache' '/CachedData' '/component_crx_cache'
	'/GPUCache' '/ShaderCache' '/Dawn*Cache'
	'/Backups' '/blob_storage' '/BrowserMetrics' '/Crashpad'
	'/Session Storage'
	'/Singleton*'
	'*.lock' '*.sock'
)

COPY_TOOL=$([[ "$HAVE_RSYNC" == "1" ]] && echo rsync || echo tar)
if [[ -n "$REUSE" ]]; then
	# Everything the run wrote, extensions and workspace storage too; not its
	# logs, caches, or the locks and sockets of the stopped app.
	echo "[launch.sh] reusing the profile of $REUSE ($COPY_TOOL): $SOURCE_UDD -> $DEST_UDD" >&2
	copy_tree "$SOURCE_UDD" "$DEST_UDD" '/logs' '/Cache' '/Code Cache' '/CachedData' '/GPUCache' '/ShaderCache' '/Dawn*Cache' '/Crashpad' '/Singleton*' '*.lock' '*.sock'
elif [[ "$FULL" == "1" ]]; then
	echo "[launch.sh] full copy ($COPY_TOOL): $SOURCE_UDD -> $DEST_UDD" >&2
	copy_tree "$SOURCE_UDD" "$DEST_UDD"
else
	echo "[launch.sh] slim copy ($COPY_TOOL): $SOURCE_UDD -> $DEST_UDD" >&2
	copy_tree "$SOURCE_UDD" "$DEST_UDD" "${EXCLUDES[@]}"
fi

# Prepare extensions according to the selected profile-copy mode.
EXT_DIR="$DEST_UDD/extensions"
mkdir -p "$EXT_DIR"
if [[ "$FULL" != "1" && "$CLONE_EXTENSIONS" == "1" ]]; then
	echo "[launch.sh] copying extensions: $SOURCE_UDD/extensions -> $EXT_DIR" >&2
	copy_tree "$SOURCE_UDD/extensions" "$EXT_DIR"
fi

# Force the in-app dialogs because CDP cannot control native ones: the quick-input
# file dialog, and the DOM message box used for modal confirmations. This modifies
# only the disposable profile.
SETTINGS_FILE="$DEST_UDD/User/settings.json"
mkdir -p "$(dirname "$SETTINGS_FILE")"
own_copy "$SETTINGS_FILE"
# Update the keys without parsing and rewriting the entire JSONC document,
# preserving comments and strings that contain `//`.
# A forced scale factor opens the window maximized.
SCALED=0
for arg in ${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}; do
	[[ "$arg" == --force-device-scale-factor* ]] && SCALED=1
done
if ! node - "$SETTINGS_FILE" "$FIRST_RUN_PROMPTS" "$NO_PYREFLY" "$WORKSPACE_TRUST" "$SCALED" <<'NODE'
const fs = require('fs');
const f = process.argv[2];
const SCALED = '"maximized" /* launch.sh, for a forced scale factor; was ';
// Keys forced into the disposable profile, with the JSON text of each value.
const FORCED = [
	['files.simpleDialog.enable', 'true'],
	['window.dialogStyle', '"custom"'],
	// A fresh profile offers to import VS Code settings on startup.
	...(process.argv[3] === '1' ? [] : [['workbench.settings.importFromVSCode.enabled', 'false']]),
	// --no-pyrefly: an extension that is not allowed is disabled even when installed.
	...(process.argv[4] === '1' ? [['extensions.allowed', '{ "meta.pyrefly": false, "*": true }']] : []),
	// --workspace-trust: the source profile may have turned trust off.
	...(process.argv[5] === '1' ? [['security.workspace.trust.enabled', 'true']] : []),
	// A forced scale factor: Windows then reports a smaller display, and the
	// default first-window size falls to the app's minimum. The comment keeps
	// the value it replaced ($2), to put back on a launch without the flag.
	...(process.argv[6] === '1' ? [['window.newWindowDimensions', SCALED + '"default" */', SCALED + '$2 */']] : []),
];

let text;
try { text = fs.readFileSync(f, 'utf8'); }
catch (e) {
	if (e.code === 'ENOENT') text = '';
	else { console.error('[launch.sh] cannot read ' + f + ': ' + e.message); process.exit(1); }
}

// A profile an earlier scaled launch wrote (--reuse-profile, a reseed.sh seed)
// gets its own window size back first, and a scaled launch then sets it again.
const scaledRe = /("window\.newWindowDimensions"\s*:\s*)"maximized" \/\* launch\.sh, for a forced scale factor; was (.*?) \*\//g;
if (scaledRe.test(text)) {
	text = text.replace(scaledRe, '$1$2');
	if (process.argv[6] !== '1') { console.error('[launch.sh] put back the window size a forced scale factor had changed'); }
}

// Write a new object when the file is empty.
if (text.trim() === '') {
	const body = FORCED.map(([k, v]) => '  "' + k + '": ' + v).join(',\n');
	fs.writeFileSync(f, '{\n' + body + '\n}\n');
	process.exit(0);
}

// Update the keys that are already present; collect the rest for one insertion,
// so a multi-key update cannot strand a comma on a line of its own.
const missing = [];
for (const [KEY, VALUE, REPLACE = VALUE] of FORCED) {
	const keyValueRe = new RegExp('("' + KEY.replace(/\./g, '\\.') + '"\\s*:\\s*)(true|false|null|"[^"\\n]*"|-?\\d+(?:\\.\\d+)?)', 'g');
	if (keyValueRe.test(text)) {
		text = text.replace(keyValueRe, '$1' + REPLACE);
	} else if (text.includes('"' + KEY + '"')) {
		console.error('[launch.sh] ' + KEY + ' is already set to an object in ' + f + '; left as it is');
	} else {
		missing.push([KEY, VALUE]);
	}
}

if (missing.length > 0) {
	// Insert before the final closing brace. Avoid parsing JSONC so comments and
	// formatting remain intact.
	const lastBrace = text.lastIndexOf('}');
	if (lastBrace === -1) {
		console.error('[launch.sh] settings.json has no closing brace - refusing to clobber it: ' + f);
		process.exit(1);
	}

	const firstBrace = text.indexOf('{');
	if (firstBrace === -1 || firstBrace >= lastBrace) {
		console.error('[launch.sh] settings.json has no opening brace - refusing to clobber it: ' + f);
		process.exit(1);
	}

	// Add a leading comma only when the object already contains non-comment content.
	const between = text.slice(firstBrace + 1, lastBrace)
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/\/\/[^\n]*/g, '')
		.trim();
	const entries = missing.map(([k, v]) => '  "' + k + '": ' + v).join(',\n');
	const insertion = (between.length === 0 ? '\n' : ',\n') + entries + '\n';

	// Drop the whitespace that preceded the brace so the comma stays on the last entry.
	const head = text.slice(0, lastBrace).replace(/\s+$/, '');
	text = head + insertion + text.slice(lastBrace);
}

// Sanity-check the result. Only whole-line comments are stripped, so a trailing
// `// comment` after a value fails this check on a file that is perfectly valid
// JSONC. That makes it a warning rather than a reason to refuse the launch.
try {
	JSON.parse(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, ''));
} catch (e) {
	console.error('[launch.sh] note: patched settings.json did not parse as plain JSON (' + e.message + '). Expected when it holds trailing comments; check it if dialogs behave oddly.');
}

fs.writeFileSync(f, text);
NODE
then
	echo "[launch.sh] failed to force the in-app dialog settings in $SETTINGS_FILE - automation may need to fall back to per-key input, and a modal confirmation may not be clickable" >&2
	exit 1
fi
echo "[launch.sh] ensured files.simpleDialog.enable=true and window.dialogStyle=custom in $SETTINGS_FILE" >&2
[[ "$SCALED" == "1" ]] && echo "[launch.sh] set window.newWindowDimensions=maximized, for the forced scale factor" >&2
[[ "$NO_PYREFLY" == "1" ]] && echo "[launch.sh] disabled Pyrefly (meta.pyrefly) through extensions.allowed" >&2

# A packaged build (--app) has no such key, so it gets no rule.
KEYBINDINGS_FILE="$DEST_UDD/User/keybindings.json"
own_copy "$KEYBINDINGS_FILE"
if [[ "$DEV_RELOAD_KEY" == "1" ]]; then
	if ! changed="$(dev_reload_key_rule "$KEYBINDINGS_FILE" drop)"; then
		echo "[launch.sh] failed to restore the source build's Reload Window key in $KEYBINDINGS_FILE" >&2
		exit 1
	fi
	[[ -z "$changed" ]] || echo "[launch.sh] restored the source build's Reload Window key, which this profile had removed" >&2
elif [[ -z "$APP" ]]; then
	if ! changed="$(dev_reload_key_rule "$KEYBINDINGS_FILE" add)"; then
		echo "[launch.sh] failed to remove the source build's Reload Window key in $KEYBINDINGS_FILE" >&2
		exit 1
	fi
	[[ -z "$changed" ]] || echo "[launch.sh] removed the source build's Reload Window key (pass --keep-dev-reload-key to keep it)" >&2
fi

# positron-supervisor offers, once per profile, to let a coding agent it finds on
# PATH run code in the window's sessions. There is no setting that only hides it:
# it records that it asked in its global state, so mark it asked here. The key
# is positron-supervisor's ENABLE_PROMPT_SHOWN_KEY (McpAgentConfig.ts).
# A web window keeps extension state in the browser, not in this profile, so
# there is nothing here to mark on --web.
if [[ "$FIRST_RUN_PROMPTS" == "0" && "$WEB" == "1" ]]; then
	echo "[launch.sh] --web: the coding-agent prompt may appear once, when a coding agent is on PATH: a web window keeps the mark that it asked in the browser, which launch.sh cannot set" >&2
elif [[ "$FIRST_RUN_PROMPTS" == "0" ]]; then
	STATE_DB="$DEST_UDD/User/globalStorage/state.vscdb"
	if command -v sqlite3 >/dev/null 2>&1; then
		mkdir -p "$(dirname "$STATE_DB")"
		EXT_KEY='positron.positron-supervisor'
		sqlite3 "$STATE_DB" 'CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);'
		CURRENT=$(sqlite3 "$STATE_DB" "SELECT value FROM ItemTable WHERE key = '$EXT_KEY';")
		MERGED=$(node -e '
			let state = {};
			try { state = JSON.parse(process.argv[1] || "{}"); } catch {}
			state["positron-supervisor.mcp.enablePromptShown"] = true;
			process.stdout.write(JSON.stringify(state).replace(/\x27/g, "\x27\x27"));
		' "$CURRENT")
		if sqlite3 "$STATE_DB" "INSERT INTO ItemTable (key, value) VALUES ('$EXT_KEY', '$MERGED');"; then
			echo "[launch.sh] suppressed the coding-agent prompt and the VS Code settings import prompt (pass --keep-first-run-prompts to see them)" >&2
		else
			echo "[launch.sh] could not mark the coding-agent prompt as shown; it may appear once" >&2
		fi
	else
		echo "[launch.sh] sqlite3 not on PATH; the coding-agent prompt may appear once" >&2
	fi
fi

# Integrated terminals may inherit ELECTRON_RUN_AS_NODE, which breaks code.sh.
unset ELECTRON_RUN_AS_NODE

CODE_SH="$REPO/scripts/code.sh"
if [[ -z "$APP" && "$WEB" != "1" && ! -x "$CODE_SH" ]]; then
	echo "Could not find an executable Code OSS launcher at $CODE_SH. Pass --repo <vscode-repo-root>." >&2
	exit 2
fi

ARGS=(
	"--user-data-dir=$(to_native_path "$DEST_UDD")"
	"--extensions-dir=$(to_native_path "$EXT_DIR")"
	"--shared-data-dir=$(to_native_path "$SHARED_DATA_DIR")"
	"--remote-debugging-port=$CDP_PORT"
	"--inspect-extensions=$EXTHOST_PORT"
	"--inspect=$MAIN_PORT"
	"--inspect-agenthost=$AGENTHOST_PORT"
)
if [[ "$SHOW_WINDOW" == "0" && -z "$APP" ]]; then
	ARGS+=("--hidden-window")
fi
if [[ "$AGENTS" == "1" ]]; then
	ARGS=("--agents" "${ARGS[@]}")
fi
if [[ "$DEFAULT_APP_ARGS" == "1" ]]; then
	for automation_arg in "${AUTOMATION_ARGS[@]}"; do
		supplied=0
		for extra_arg in ${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}; do
			if [[ "$extra_arg" == "${automation_arg%%=*}" || "$extra_arg" == "${automation_arg%%=*}="* ]]; then
				supplied=1
				break
			fi
		done
		if (( supplied == 0 )); then
			ARGS+=("$automation_arg")
		fi
	done
fi
# Positron keeps logs under ~/.local/state/positron/logs/<launch second>, not
# in the profile, so two instances started in the same second share one folder
# and write into the same renderer.log. Give each its own, in its run directory.
logs_supplied=0
for extra_arg in ${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}; do
	[[ "$extra_arg" == --logsPath || "$extra_arg" == --logsPath=* ]] && logs_supplied=1
done
if (( logs_supplied == 0 )); then
	ARGS+=("--logsPath=$(to_native_path "$RUN_DIR/logs")")
fi
if (( ${#EXTRA_ARGS[@]} )); then
	ARGS+=("${EXTRA_ARGS[@]}")
fi

LOG_FILE="$RUN_DIR/code.log"
[[ "$WEB" == "1" ]] || echo "[launch.sh] launching: ${APP:-$CODE_SH} ${ARGS[*]}" >&2
echo "[launch.sh] logs: $LOG_FILE" >&2

# Run pre-launch synchronously so download or compilation errors are visible
# before code.sh starts.
#
# Pre-launch is the one step that writes outside the disposable profile. It can
# delete and re-download $REPO/.build/builtInExtensions/<name> and
# $REPO/.build/electron, and it compiles into $REPO/out when that directory is
# absent. An interrupted run can leave a built-in extension half-written, which
# breaks the normal development build until it is re-downloaded. See SKILL.md.
# A packaged build (--app) carries its own Electron, output and built-ins.
if [[ -z "$APP" ]]; then
	echo "[launch.sh] running pre-launch (ensures electron + compiled output + built-ins)..." >&2
	echo "[launch.sh] WARNING: pre-launch writes to the shared .build/ and out/ directories in $REPO." >&2
	echo "[launch.sh] WARNING: interrupting it can leave a built-in extension half-written; repair with 'pnpm run download-builtin-extensions'." >&2
	if ! ( cd "$REPO" && node build/lib/preLaunch.ts ) >>"$LOG_FILE" 2>&1; then
		echo "[launch.sh] pre-launch FAILED. Log tail:" >&2
		tail -n 80 "$LOG_FILE" >&2
		exit 1
	fi
fi

# Strip secret-looking env vars from the app. Capture first so a failing
# script exits here instead of launching with the full environment.
# LAUNCH_ENV_ROOT is for a copy of this script that lives outside the checkout.
ENV_ROOT="${LAUNCH_ENV_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)}"
UNSET_NAMES=$(cd "$ENV_ROOT" && npx --no-install tsx test/e2e/scripts/app-env-unset.ts ${PASS_ENV[@]+"${PASS_ENV[@]}"}) || {
	echo "[launch.sh] could not compute the secret env names to strip; not launching." >&2
	exit 1
}

# Detach the app after pre-launch. Once CDP responds, Electron has established
# its independent process tree.
#
# On Windows the app must not be a descendant of this script's process tree.
# Ark (the R kernel) statically links a ZeroMQ built with the `wepoll` poller,
# which opens \Device\Afd directly; that call fails for any process inside an
# agent session's process tree, so every R session dies at startup with
# "not a socket (...epoll.cpp:73)" and exit code 1073741845. Handing the launch
# to WMI reparents the app to WmiPrvSE, still in the interactive session, which
# clears it. Python is unaffected (its ZeroMQ uses the `select` poller), so the
# symptom reads as an R-specific bug. Do not "simplify" this back to a direct
# spawn. macOS and Linux use kqueue and kernel epoll, need no device handle,
# and keep the plain background spawn below.
if [[ "$WEB" == "1" ]]; then
	UNSET_ARGS=()
	while IFS= read -r name; do
		[[ -n "$name" ]] && UNSET_ARGS+=(-u "$name")
	done <<<"$UNSET_NAMES"
	TOKEN=${DRIVE_POSITRON_WEB_TOKEN:-$(node -e 'console.log(require("crypto").randomBytes(16).toString("hex"))')}
	# scripts/code-server.js runs the issuer for the checkout's server; a
	# packaged one does not, so issue its key here.
	if [[ -n "$SERVER_BIN" && -x "$ISSUER" && -z "${POSITRON_LICENSE_KEY:-}" && -z "${POSITRON_LICENSE_KEY_FILE:-}" ]]; then
		POSITRON_LICENSE_KEY=$("$ISSUER" --connection-token "$TOKEN") || { echo "[launch.sh] --web: the license issuer at $ISSUER failed." >&2; exit 1; }
		export POSITRON_LICENSE_KEY
		# The issuer signs with the dev key; a release build trusts only the product key.
		if [[ -z "$SERVER_LIC" ]]; then
			echo "[launch.sh] --web: issued a dev-signed key for $SERVER_BIN. A release build, such as main's daily, rejects it: if the server does not start, put a license.lic beside its license-manager (resources/activation/linux/<arch>/)." >&2
		fi
	fi
	SERVER_ARGS=(--host 127.0.0.1 --port "$SERVER_PORT" --connection-token "$TOKEN"
		--user-data-dir "$DEST_UDD" --extensions-dir "$EXT_DIR" --logsPath "$RUN_DIR/logs"
		--disable-telemetry --disable-experiments --accept-server-license-terms)
	[[ "$DEFAULT_APP_ARGS" == "1" && "$WORKSPACE_TRUST" == "0" ]] && SERVER_ARGS+=(--disable-workspace-trust)
	[[ -n "${POSITRON_LICENSE_KEY_FILE:-}" && -z "${POSITRON_LICENSE_KEY:-}" ]] && SERVER_ARGS+=(--license-key-file "$POSITRON_LICENSE_KEY_FILE")
	SERVER_ARGS+=(${SERVER_APP_ARGS[@]+"${SERVER_APP_ARGS[@]}"})
	SERVER_LOG="$RUN_DIR/server.log"
	# The folder goes in the URL, as Workbench opens one, not --default-folder:
	# the server names that folder with authority "remote" and the window
	# connects as 127.0.0.1:PORT, so file changes on disk (a file R writes)
	# would never reach the window.
	URL=$(node -e 'const u = new URL(`http://127.0.0.1:${process.argv[1]}/`); u.searchParams.set("tkn", process.argv[2]); if (process.argv[3]) { u.searchParams.set("folder", process.argv[3]); } console.log(u.href)' "$SERVER_PORT" "$TOKEN" "$WEB_FOLDER")
	SERVER_CMD=${SERVER_BIN:-$REPO/scripts/code-server.sh}
	echo "[launch.sh] starting the web server: $SERVER_CMD ${SERVER_ARGS[*]/$TOKEN/<token>}" >&2
	nohup env ${UNSET_ARGS[@]+"${UNSET_ARGS[@]}"} VSCODE_SKIP_PRELAUNCH=1 "$SERVER_CMD" "${SERVER_ARGS[@]}" \
		</dev/null >>"$SERVER_LOG" 2>&1 &
	SERVER_PID=$!
	disown "$SERVER_PID" 2>/dev/null || true
	# Until the JSON line is out, a failure stops the server and what it started
	# (each process's children first collected, as a stopped parent loses them).
	tree() { local c; for c in $(pgrep -P "$1" 2>/dev/null); do echo "$c"; tree "$c"; done; }
	stop_server() { local pids; pids="$SERVER_PID $(tree "$SERVER_PID")"; kill $pids 2>/dev/null || true; sleep 2; kill -KILL $pids 2>/dev/null || true; }
	trap stop_server EXIT
	# stop.sh reads this to stop the server with the browser.
	echo "$SERVER_PID $SERVER_PORT" >"$RUN_DIR/web-server"
	# Poll the page, not the port: the server binds before it can serve.
	echo "[launch.sh] waiting for the web server on port $SERVER_PORT (timeout 300s)..." >&2
	for (( i = 1; i <= 300; i++ )); do
		if ! is_process_alive "$SERVER_PID"; then
			echo "[launch.sh] the web server exited before it served. Log tail:" >&2
			tail -n 80 "$SERVER_LOG" >&2
			exit 1
		fi
		curl -sf -o /dev/null --max-time 2 "$URL" 2>/dev/null && break
		(( i == 300 )) && { echo "[launch.sh] timed out waiting for the web server. Log tail:" >&2; tail -n 80 "$SERVER_LOG" >&2; exit 1; }
		sleep 1
	done
	echo "[launch.sh] web server serving after ${i}s; starting $BROWSER" >&2
	# Allow the page the clipboard, as a person's paste does: the editor's paste
	# reads it through the async Clipboard API, and without the permission a
	# helper's paste (editor.sh type, nb.sh type) inserts nothing.
	mkdir -p "$RUN_DIR/browser/Default"
	node -e '
		const [file, origin] = process.argv.slice(1);
		const allow = { [`${origin},*`]: { setting: 1 } };
		require("fs").writeFileSync(file, JSON.stringify({ profile: { content_settings: { exceptions: { clipboard: allow } } } }));
	' "$RUN_DIR/browser/Default/Preferences" "http://127.0.0.1:$SERVER_PORT"
	[[ "$SHOW_WINDOW" == "0" ]] && BROWSER_ARGS=(--headless=new ${BROWSER_ARGS[@]+"${BROWSER_ARGS[@]}"})
	# The same switches as the desktop app's: a covered window keeps painting.
	nohup env ${UNSET_ARGS[@]+"${UNSET_ARGS[@]}"} "$BROWSER" --user-data-dir="$RUN_DIR/browser" --remote-debugging-port="$CDP_PORT" \
		--no-first-run --no-default-browser-check --disable-popup-blocking --password-store=basic --use-mock-keychain \
		--disable-backgrounding-occluded-windows --disable-renderer-backgrounding --window-size=1600,1000 \
		${BROWSER_ARGS[@]+"${BROWSER_ARGS[@]}"} "$URL" </dev/null >>"$LOG_FILE" 2>&1 &
	PID=$!
	disown $PID 2>/dev/null || true
elif [[ "$IS_WINDOWS" == "1" ]]; then
	# Route through generated wrapper scripts rather than inline quoting: the
	# command line crosses bash -> PowerShell -> cmd, and each layer would
	# otherwise need its own escaping. Both files stay in $RUN_DIR for
	# debugging.
	APP_CMD="$RUN_DIR/launch-app.cmd"
	{
		echo "@echo off"
		# Deliberately not `call`: `call` performs an extra round of percent
		# expansion, which would consume the escaping applied below (an
		# argument containing %20 would arrive as "0"). Nothing follows this
		# line, so there is no need to return to the wrapper.
		if [[ -n "$APP" ]]; then
			# WMI starts the process in system32; give it the caller's directory.
			printf 'cd /d "%s"\n' "$(cmd_escape "$(to_native_path "${REPO:-$PWD}")")"
			printf '"%s"' "$(cmd_escape "$(to_native_path "$APP")")"
		else
			echo "set VSCODE_SKIP_PRELAUNCH=1"
			printf 'cd /d "%s"\n' "$(cmd_escape "$(to_native_path "$REPO")")"
			printf 'scripts\\code.bat'
		fi
		for arg in "${ARGS[@]}"; do
			printf ' "%s"' "$(cmd_escape "$arg")"
		done
		printf ' >> "%s" 2>&1\n' "$(cmd_escape "$(to_native_path "$LOG_FILE")")"
	} >"$APP_CMD"

	# The wrapper path lands inside a single-quoted PowerShell string, where a
	# literal quote is escaped by doubling it.
	APP_CMD_NATIVE="$(to_native_path "$APP_CMD")"
	APP_CMD_NATIVE="${APP_CMD_NATIVE//\'/\'\'}"

	# WMI would give the app the machine's environment; pass this one minus the
	# secrets. Only the names to strip touch disk, never the values.
	STRIP_FILE="$RUN_DIR/launch-env-strip.txt"
	printf '%s\n' "$UNSET_NAMES" >"$STRIP_FILE"
	STRIP_FILE_NATIVE="$(to_native_path "$STRIP_FILE")"
	STRIP_FILE_NATIVE="${STRIP_FILE_NATIVE//\'/\'\'}"

	# Also drop Git Bash's own variables and its PATH folders the registry does not
	# list (they shadow Windows' find and sort): a Start menu launch has neither.
	GIT_ROOT="$(cygpath -w /)"
	GIT_ROOT="${GIT_ROOT%\\}"
	GIT_ROOT="${GIT_ROOT//\'/\'\'}"
	ENV_NAMES_NATIVE="$(to_native_path "$RUN_DIR/launch-env-names.txt")"
	ENV_NAMES_NATIVE="${ENV_NAMES_NATIVE//\'/\'\'}"

	APP_PS1="$RUN_DIR/launch-app.ps1"
	cat >"$APP_PS1" <<-PSEOF
		# Stop rather than launch with every secret if the list cannot be read.
		\$strip = @(Get-Content -LiteralPath '$STRIP_FILE_NATIVE' -ErrorAction Stop | Where-Object { \$_ })
		\$bash = 'HOME','SHELL','TERM','SHLVL','PWD','OLDPWD','_','EXEPATH','PLINK_PROTOCOL','ORIGINAL_PATH','ORIGINAL_TEMP','ORIGINAL_TMP','MANPATH','INFOPATH','PKG_CONFIG_PATH','ACLOCAL_PATH','CONFIG_SITE'
		\$registry = @(([Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')) -split ';' | Where-Object { \$_ } | ForEach-Object { \$_.TrimEnd('\\') })
		\$gitRoot = '$GIT_ROOT\\'
		# Of a Git folder the registry lists, keep the last copy: Git Bash puts its own copies first.
		\$parts = @(\$env:Path -split ';' | Where-Object { \$_ })
		\$last = @{}
		for (\$i = 0; \$i -lt \$parts.Count; \$i++) { \$last[\$parts[\$i].TrimEnd('\\')] = \$i }
		\$env:Path = (0..(\$parts.Count - 1) | Where-Object { \$p = \$parts[\$_]; -not \$p.StartsWith(\$gitRoot, 'OrdinalIgnoreCase') -or ((\$registry -contains \$p.TrimEnd('\\')) -and \$last[\$p.TrimEnd('\\')] -eq \$_) } | ForEach-Object { \$parts[\$_] }) -join ';'
		\$kept = @(Get-ChildItem Env: | Where-Object { \$strip -notcontains \$_.Name -and \$bash -notcontains \$_.Name -and \$_.Name -notmatch '^(MSYS|MINGW_)' })
		# Names only, for debugging; the values may be secrets.
		\$kept.Name | Set-Content -LiteralPath '$ENV_NAMES_NATIVE'
		\$vars = [string[]]@(\$kept | ForEach-Object { "\$(\$_.Name)=\$(\$_.Value)" })
		# ShowWindow 0 hides cmd's console, which would take focus and stay open as long as the app.
		\$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ EnvironmentVariables = \$vars; ShowWindow = [uint16]0 }
		\$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create \`
			-Arguments @{ CommandLine = 'cmd.exe /c "$APP_CMD_NATIVE"'; ProcessStartupInformation = \$startup }
		if (\$result.ReturnValue -ne 0) {
			Write-Error "Win32_Process.Create failed with ReturnValue \$(\$result.ReturnValue)."
			exit 1
		}
		\$result.ProcessId
	PSEOF

	# Not $LOG_FILE: Windows locks a file bash redirects to, so while PowerShell
	# is still exiting, cmd could not open it and the app would not start.
	PS1_LOG="$RUN_DIR/launch-ps1.log"
	PID=$(powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass \
		-File "$(to_native_path "$APP_PS1")" 2>"$PS1_LOG" | tr -d '\r' | tail -n 1) || true  # set -e would exit before the check below reports the error
	if [[ ! "$PID" =~ ^[0-9]+$ ]]; then
		echo "[launch.sh] WMI launch did not return a PID. Log tail:" >&2
		tail -n 80 "$PS1_LOG" >&2
		exit 1
	fi
	echo "[launch.sh] launched out-of-tree via WMI (wrapper PID $PID)" >&2
else
	UNSET_ARGS=()
	while IFS= read -r name; do
		[[ -n "$name" ]] && UNSET_ARGS+=(-u "$name")
	done <<<"$UNSET_NAMES"
	if [[ -n "$APP" ]]; then
		nohup env ${UNSET_ARGS[@]+"${UNSET_ARGS[@]}"} "$APP" "${ARGS[@]}" </dev/null >>"$LOG_FILE" 2>&1 &
	else
		nohup env ${UNSET_ARGS[@]+"${UNSET_ARGS[@]}"} VSCODE_SKIP_PRELAUNCH=1 "$CODE_SH" "${ARGS[@]}" \
			</dev/null >>"$LOG_FILE" 2>&1 &
	fi
	PID=$!
	disown $PID 2>/dev/null || true
fi

# Wait until CDP responds, reporting an early exit or timeout with the log tail.
echo "[launch.sh] waiting for CDP on port $CDP_PORT (timeout 90s)..." >&2
READY=0
for i in $(seq 1 90); do
	if ! is_process_alive "$PID"; then
		echo "[launch.sh] launcher (PID $PID) exited before CDP came up. Log tail:" >&2
		tail -n 80 "$LOG_FILE" >&2
		exit 1
	fi
	# Node's inspector also answers /json/version, but without a browser websocket URL.
	VERSION=$(curl -sf --max-time 1 "http://127.0.0.1:$CDP_PORT/json/version" 2>/dev/null || true)
	if [[ "$VERSION" == *webSocketDebuggerUrl* ]]; then
		READY=1
		echo "[launch.sh] CDP ready after ${i}s" >&2
		break
	fi
	sleep 1
done
if [[ "$READY" != "1" ]]; then
	echo "[launch.sh] timed out waiting for CDP on port $CDP_PORT. Log tail:" >&2
	tail -n 80 "$LOG_FILE" >&2
	exit 1
fi

# CDP can become available immediately before a main-process socket failure.
# Recheck liveness after a short delay before reporting success.
sleep 2
if ! is_process_alive "$PID"; then
	echo "[launch.sh] app exited immediately after CDP came up. Log tail:" >&2
	tail -n 80 "$LOG_FILE" >&2
	exit 1
fi

node -e '
	console.log(JSON.stringify({
		pid: '"$PID"',
		cdpPort: '"$CDP_PORT"',
		extHostPort: '"$EXTHOST_PORT"',
		mainPort: '"$MAIN_PORT"',
		agentHostPort: '"$AGENTHOST_PORT"',
		userDataDir: process.argv[1],
		extensionsDir: process.argv[2],
		sharedDataDir: process.argv[3],
		runDir: process.argv[4],
		logFile: process.argv[5],
		repo: process.argv[6],
		agents: '"$AGENTS"' === 1,
		app: process.argv[7] || null,
		// --web: the debug ports above belong to the desktop app, and are unused. The URL is passed
		// only on --web, so a URL the caller exported does not make a desktop launch look like one.
		...(process.argv[8] ? { extHostPort: null, mainPort: null, agentHostPort: null, web: true, url: process.argv[8], serverPid: +process.argv[9], serverPort: +process.argv[10], serverLog: process.argv[11], server: process.argv[12] || null } : {}),
	}));
' "$DEST_UDD" "$EXT_DIR" "$SHARED_DATA_DIR" "$RUN_DIR" "$LOG_FILE" "$REPO" "$APP" "$( ((WEB)) && echo "$URL")" "${SERVER_PID:-}" "${SERVER_PORT:-}" "${SERVER_LOG:-}" "${SERVER_BIN:-}"
trap - EXIT

# One line per start and stop, beside every run directory, so how many
# instances ran at once can be read without trusting whoever launched them.
{ echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) start cdp=$CDP_PORT pid=$PID $RUN_DIR" >> "$(dirname "$RUN_DIR")/instances.log"; } 2>/dev/null || true
