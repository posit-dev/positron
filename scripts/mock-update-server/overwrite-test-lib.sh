# ---------------------------------------------------------------------------------------------
# Copyright (C) 2026 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
# ---------------------------------------------------------------------------------------------
#
# Shared helpers for test-overwrite-failure-macos.sh and test-overwrite-failure-windows.sh.
# Sourced, not run. The caller sets REPO, RESULTS and PROXY_PORT before sourcing, and sets
# MAINLOG once the app is launched.

DRIVE="$REPO/.claude/skills/drive-positron/scripts"
PWCLI="$REPO/node_modules/.bin/playwright-cli"
export PW_SESSION=overwrite-failure-test
export DRIVE_POSITRON_LOG="$RESULTS/actions.log" DRIVE_POSITRON_SHOTS="$RESULTS/shots"

CDN_HOST=cdn.posit.co
CHANNEL=dailies
CDP_PORT=""
RUN_DIR=""
MAINLOG=""
LAST_HIT=""
PROXY_RUNNING=0
declare -a RESULT_LINES=()

# --- Reporting -------------------------------------------------------------------------------

log() { printf '[%s] %s\n' "$(date +%H:%M:%S)" "$*" | tee -a "$RESULTS/run.log" >&2; }
die() { log "ABORT: $*"; exit 1; }

# record PASS|FAIL|INFO DESCRIPTION
record() {
	RESULT_LINES+=("$1  $2")
	log "$1: $2"
}

print_results() {
	echo >&2
	echo "================ Results ================" >&2
	if [[ ${#RESULT_LINES[@]} -eq 0 ]]; then
		echo "(no checks ran)" >&2
	else
		printf '%s\n' "${RESULT_LINES[@]}" | tee "$RESULTS/summary.txt" >&2
	fi
	echo "Logs and screenshots: $RESULTS" >&2
	echo "Main log: $RESULTS/logs/main.log" >&2
}

any_failed() {
	local line
	for line in ${RESULT_LINES[@]+"${RESULT_LINES[@]}"}; do
		[[ $line == FAIL* ]] && return 0
	done
	return 1
}

# --- Main log --------------------------------------------------------------------------------

next_line() { echo $(($(wc -l <"$MAINLOG" | tr -d ' ') + 1)); }

# wait_log FROM_LINE TIMEOUT_S PATTERN [FAIL_PATTERN]
# 0 when PATTERN appears, 3 when FAIL_PATTERN appears first, 1 on timeout. LAST_HIT holds the line.
wait_log() {
	local from=$1 pattern=$3 fail=${4:-} end=$((SECONDS + $2)) hit
	LAST_HIT=""
	while ((SECONDS < end)); do
		if [[ -f "$MAINLOG" ]]; then
			if [[ -n "$fail" ]]; then
				hit=$(tail -n +"$from" "$MAINLOG" | grep -E -m1 -e "$pattern" -e "$fail" || true)
			else
				hit=$(tail -n +"$from" "$MAINLOG" | grep -E -m1 -e "$pattern" || true)
			fi
			if [[ -n "$hit" ]]; then
				LAST_HIT=$hit
				if [[ -n "$fail" ]] && ! grep -E -q -e "$pattern" <<<"$hit"; then
					return 3
				fi
				return 0
			fi
		fi
		sleep 0.5
	done
	return 1
}

log_since() { tail -n +"$1" "$MAINLOG" | grep -E 'update#|Update downloaded|\[(error|warning)\]' || true; }

# --- Feeds and versions ----------------------------------------------------------------------

feed_version() { curl -fsS "$1" | jq -r '.version // empty'; }

# version_newer A B: whether calver A (2027.01.0-31) is newer than B.
version_newer() {
	[[ "$1" != "$2" && "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -1)" == "$1" ]]
}

# --- Cut proxy (cut-proxy.ts) ----------------------------------------------------------------

proxy_url() { echo "http://127.0.0.1:$PROXY_PORT"; }

proxy_start() {
	(cd "$REPO" && node --experimental-strip-types scripts/mock-update-server/cut-proxy.ts \
		--port "$PROXY_PORT" --host "$CDN_HOST") >>"$RESULTS/proxy.log" 2>&1 &
	local end=$((SECONDS + 15))
	while ((SECONDS < end)); do
		if curl -fsS "$(proxy_url)/status" >/dev/null 2>&1; then
			PROXY_RUNNING=1
			return 0
		fi
		sleep 0.5
	done
	die "the cut proxy did not start on port $PROXY_PORT (see $RESULTS/proxy.log)"
}

proxy_stop() {
	if [[ $PROXY_RUNNING == 1 ]]; then
		curl -fsS "$(proxy_url)/exit" >/dev/null 2>&1 || true
		PROXY_RUNNING=0
	fi
}

proxy_cut() { curl -fsS "$(proxy_url)/cut" >/dev/null && log "proxy: cut $CDN_HOST"; }
proxy_restore() { curl -fsS "$(proxy_url)/restore" >/dev/null && log "proxy: restored $CDN_HOST"; }

# Largest byte count among the open tunnels to the CDN.
proxy_cdn_bytes() {
	curl -fsS "$(proxy_url)/status" 2>/dev/null |
		jq -r --arg h "$CDN_HOST" '[.tunnels[] | select(.host == $h) | .bytes] | max // 0'
}

# proxy_wait_bytes MIN_BYTES TIMEOUT_S: wait until a CDN tunnel has carried MIN_BYTES, which only
# the installer or app download does (the feed documents are tiny).
proxy_wait_bytes() {
	local min=$1 end=$((SECONDS + $2)) bytes=0
	while ((SECONDS < end)); do
		bytes=$(proxy_cdn_bytes || echo 0)
		((bytes >= min)) && return 0
		sleep 0.5
	done
	return 1
}

# --- Driving the app (drive-positron helpers) ------------------------------------------------

# drive_launch APP_BIN SEED_DIR [APP_ARGS...]. Env for the app (POSITRON_UPDATE_CHANNEL) is
# inherited from the caller.
drive_launch() {
	local app_bin=$1 seed=$2
	shift 2
	local json
	json=$(cd "$REPO" && "$DRIVE/launch.sh" --app "$app_bin" --source-user-data-dir "$seed" -- --log debug "$@")
	echo "$json" >"$RESULTS/launch.json"
	CDP_PORT=$(jq -r .cdpPort <<<"$json")
	RUN_DIR=$(jq -r .runDir <<<"$json")
	MAINLOG="$RUN_DIR/logs/main.log"
	"$PWCLI" -s="$PW_SESSION" attach --cdp="http://127.0.0.1:$CDP_PORT" >/dev/null
}

# Copies the logs out, then stops the instance if it is still running. Safe to call twice.
drive_stop() {
	if [[ -n "$RUN_DIR" && -d "$RUN_DIR/logs" ]]; then
		rm -rf "$RESULTS/logs"
		cp -R "$RUN_DIR/logs" "$RESULTS/logs" 2>/dev/null || true
	fi
	"$PWCLI" -s="$PW_SESSION" close >/dev/null 2>&1 || true
	if [[ -n "$CDP_PORT" ]]; then
		(cd "$REPO" && "$DRIVE/stop.sh" --cdp-port "$CDP_PORT" --run-dir "$RUN_DIR") >/dev/null 2>&1 || true
		CDP_PORT=""
	fi
}

palette_run() { (cd "$REPO" && "$DRIVE/palette-run.sh" "$1") >/dev/null 2>&1; }

# Whether the palette lists COMMAND now, i.e. its precondition holds.
palette_listed() { (cd "$REPO" && "$DRIVE/palette-run.sh" --dry-run "$1") >/dev/null 2>&1; }

screenshot() { "$PWCLI" -s="$PW_SESSION" screenshot --filename="$RESULTS/$1.png" >/dev/null 2>&1 || true; }

# Runs Developer: Stage Pending Update from Feed URL... with FEED_URL.
stage_from_feed() {
	palette_run 'Developer: Stage Pending Update from Feed URL...' ||
		die "the Stage Pending Update command is not in the palette"
	sleep 1
	(cd "$REPO" && "$DRIVE/ui.sh" type "$1" --in quickpick) >/dev/null || die "could not type the feed URL"
	# An input box, not a list of rows, so Enter accepts what was typed.
	"$PWCLI" -s="$PW_SESSION" press Enter >/dev/null
}

RESTART_COMMAND='Positron: Restart to Update'

# Triggers the overwrite round through Restart to Update, which re-checks the feed first and
# postpones the restart when it finds something newer. Faster than waiting 5 minutes for the
# timer, and it runs the same check.
trigger_overwrite() {
	local from
	from=$(next_line)
	palette_run "$RESTART_COMMAND" || die "Restart to Update is not offered"
	if ! wait_log "$from" 30 "overwrite update detected, postponing quitAndInstall" "update#setState restarting|update#checkForOverwriteUpdates - (nothing newer|the check for something newer|could not determine)"; then
		log_since "$from" >&2
		die "Restart to Update did not start an overwrite round: ${LAST_HIT:-no answer in 30s}"
	fi
}
