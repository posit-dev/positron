#!/usr/bin/env bash
# ---------------------------------------------------------------------------------------------
# Copyright (C) 2026 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
# ---------------------------------------------------------------------------------------------
#
# End-to-end check, on an installed Windows build, of what happens when replacing a pending
# update fails partway through the download.
#
# On Windows Positron keeps the pending installer itself, so the update service must put the
# pending update back: "Restart to Update" stays offered and still installs it.
#
#   1. Stage the current release (releases feed) as the pending update.
#   2. Restart to Update, which finds the current daily newer and starts downloading it.
#   3. Cut cdn.posit.co mid-download through a local proxy (cut-proxy.ts), which the app uses
#      through --proxy-server. No admin rights needed.
#   4. PASS: the pending installer is still in the update cache.
#   5. PASS: the pending update is restored and re-staged; Restart to Update is still offered.
#   6. PASS: the overwrite re-check runs again about 5 minutes later.
#   7. PASS: Restart to Update installs the restored pending update.
#
# This REPLACES THE INSTALLED BUILD: once an update is staged, the background installer applies
# it as soon as Positron exits, however it exits. Reinstall the branch build to run again.
# Takes about 15 minutes.
#
# Usage, from the Positron repo root in Git Bash:
#   scripts/mock-update-server/test-overwrite-failure-windows.sh <Positron.exe or its install folder>
#
# Requires: a per-user installer build (not a zip, not a system install), no other Positron
# running, jq, node, and node_modules in the checkout (drive-positron helpers).

set -euo pipefail

usage() { sed -n '7,31p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }

[[ $# -eq 1 && "$1" != -h && "$1" != --help ]] || usage
SOURCE=$1

REPO=$(cd "$(dirname "$0")/../.." && pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/positron-overwrite-test.XXXXXX")
RESULTS="$WORK/results"
mkdir -p "$RESULTS"
PROXY_PORT=${PROXY_PORT:-8903}
# shellcheck source=overwrite-test-lib.sh
source "$REPO/scripts/mock-update-server/overwrite-test-lib.sh"

# Copies the Inno Setup logs written during this run (the update service passes /log, which
# writes "Setup Log <date> #NNN.txt" to the TEMP of the app that spawned it). They are the only
# record of why a background install exited without reaching Ready.
collect_setup_logs() {
	[[ -n "${CACHE_DIR:-}" ]] || return 0
	local log
	while IFS= read -r -d '' log; do
		mkdir -p "$RESULTS/setup-logs"
		cp "$log" "$RESULTS/setup-logs/"
	done < <(find "$(dirname "$CACHE_DIR")" -maxdepth 1 -name 'Setup Log *.txt' -newer "$WORK" -print0 2>/dev/null)
	ls -l "$CACHE_DIR" >"$RESULTS/update-cache-at-exit.txt" 2>&1
}

cleanup() {
	local status=$?
	set +e
	drive_stop
	proxy_stop
	collect_setup_logs
	print_results
	echo "Results folder (Windows path): $(cygpath -w "$RESULTS" 2>/dev/null)" >&2
	return $status
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# --- Preflight -------------------------------------------------------------------------------

case "$(uname -s)" in
	MINGW* | MSYS* | CYGWIN*) ;;
	*) die "Windows (Git Bash) only; use test-overwrite-failure-macos.sh on macOS" ;;
esac
for tool in jq node curl cygpath tasklist; do
	command -v "$tool" >/dev/null || die "missing $tool"
done
[[ -x "$PWCLI" && -x "$DRIVE/launch.sh" ]] || die "node_modules is missing in $REPO"

APP_EXE=$(cygpath -u "$SOURCE")
[[ -d "$APP_EXE" ]] && APP_EXE="$APP_EXE/Positron.exe"
[[ -f "$APP_EXE" ]] || die "no Positron.exe at $APP_EXE"
PRODUCT="$(dirname "$APP_EXE")/resources/app/product.json"
[[ -f "$PRODUCT" ]] || die "no product.json at $PRODUCT"

if tasklist //FI "IMAGENAME eq Positron.exe" //NH 2>/dev/null | grep -qi 'positron.exe'; then
	die "quit every running Positron first: the installer waits on the app mutex they share"
fi

TARGET=$(jq -r '.target // empty' "$PRODUCT")
case "$TARGET" in
	user) ;;
	system) die "a system install needs elevation to stage and install updates; use a per-user install" ;;
	*) die "this looks like a zip install (no target in product.json), which cannot stage updates" ;;
esac
QUALITY=$(jq -r '.quality // empty' "$PRODUCT")
[[ -n "$QUALITY" ]] || die "product.json has no quality, so updates are disabled in this build"
UNDER_TEST=$(jq -r '"\(.positronVersion)-\(.positronBuildNumber)"' "$PRODUCT")
log "Build under test: $UNDER_TEST ($(jq -r '.commit[0:10]' "$PRODUCT")), $TARGET install at $(cygpath -w "$(dirname "$APP_EXE")")"

# The app's architecture, from the machine type in Positron.exe's PE header. Not node's: on an
# arm64 machine node is often the x64 build under emulation, and staging the x64 installer over
# an arm64 install fails ("This program does not support the version of Windows...").
APP_ARCH=$(node -e '
	const fs = require("fs");
	const fd = fs.openSync(process.argv[1], "r");
	const header = Buffer.alloc(4096);
	fs.readSync(fd, header, 0, header.length, 0);
	const machine = header.readUInt16LE(header.readUInt32LE(0x3c) + 4);
	console.log({ 0x8664: "x64", 0xaa64: "arm64" }[machine] ?? "");
' "$(cygpath -w "$APP_EXE")")
[[ -n "$APP_ARCH" ]] || die "could not tell whether $APP_EXE is x64 or arm64"
FEED_ARCH=$([[ $APP_ARCH == x64 ]] && echo x86_64 || echo arm64)
STAGE_FEED="https://$CDN_HOST/positron/releases/win/$FEED_ARCH/$TARGET-releases.json"
CHANNEL_FEED="https://$CDN_HOST/positron/$CHANNEL/win/$FEED_ARCH/$TARGET-releases.json"
# The update cache: path.join(os.tmpdir(), `positron-${target}-${process.arch}`) in updateService.win32.ts.
CACHE_DIR="$(cygpath -u "$(node -p "require('os').tmpdir()")")/positron-$TARGET-$APP_ARCH"

PENDING_VERSION=$(feed_version "$STAGE_FEED")
NEWER_VERSION=$(feed_version "$CHANNEL_FEED")
[[ -n "$PENDING_VERSION" && -n "$NEWER_VERSION" ]] || die "could not read the feeds"
version_newer "$NEWER_VERSION" "$PENDING_VERSION" || die "the $CHANNEL feed ($NEWER_VERSION) is not newer than the release ($PENDING_VERSION)"
PENDING_INSTALLER="$CACHE_DIR/CodeSetup-$QUALITY-$PENDING_VERSION.exe"
# Staging reuses an installer already in the cache under this name, without checking it, and the
# name carries no architecture: a leftover from an earlier run (possibly the wrong arch) would be
# staged instead of a fresh download.
rm -f "$PENDING_INSTALLER" || die "could not remove the cached $PENDING_INSTALLER; is an installer still running?"
log "Pending update to stage: $PENDING_VERSION ($APP_ARCH); overwrite target ($CHANNEL): $NEWER_VERSION"
log "This run ends with $PENDING_VERSION installed in place of $UNDER_TEST"

# --- Launch and stage ------------------------------------------------------------------------

proxy_start
# update.mode manual: no automatic check at startup, so nothing races the staging step. The
# overwrite re-check and Restart to Update do not depend on it.
mkdir -p "$WORK/seed/User"
echo '{ "update.mode": "manual" }' >"$WORK/seed/User/settings.json"

log "Launching (channel $CHANNEL, all app traffic through $(proxy_url))"
POSITRON_UPDATE_CHANNEL=$CHANNEL drive_launch "$APP_EXE" "$WORK/seed" "--proxy-server=$(proxy_url)"
wait_log 1 120 "update#setState idle" || die "the update service never reached Idle (see $MAINLOG)"
wait_log 1 5 "update URL is .*/$CHANNEL/win/" || die "the update URL is not on the $CHANNEL channel"

FROM=$(next_line)
log "Staging $PENDING_VERSION as the pending update (downloads and stages it; a few minutes)"
stage_from_feed "$STAGE_FEED"
wait_log "$FROM" 30 "update#_stageUpdateFromFeed - staging" || die "the stage command did not run"
if ! wait_log "$FROM" 1200 "update#setState ready" "update#setState idle"; then
	log_since "$FROM" >&2
	die "staging $PENDING_VERSION did not reach Ready"
fi
[[ -f "$PENDING_INSTALLER" ]] || die "staged, but the installer is not where expected: $PENDING_INSTALLER"
log "Pending update $PENDING_VERSION is staged ($(cygpath -w "$PENDING_INSTALLER"))"

# --- Overwrite round, cut mid-download -------------------------------------------------------

FROM=$(next_line)
log "Restart to Update: should find $NEWER_VERSION and start downloading it"
trigger_overwrite
if ! wait_log "$FROM" 60 "update#setState downloading" "update#handleFailedOverwrite|update#setState idle"; then
	log_since "$FROM" >&2
	die "the overwrite round did not start downloading $NEWER_VERSION"
fi
proxy_wait_bytes 2000000 120 || die "no installer download through the proxy within 2 minutes"
screenshot during-download
proxy_cut

wait_log "$FROM" 120 "update#handleFailedOverwrite" "update#setState downloaded" && rc=0 || rc=$?
if [[ $rc == 3 ]]; then
	die "the download of $NEWER_VERSION finished before the cut; inconclusive, run again"
fi
if [[ $rc != 0 ]]; then
	log_since "$FROM" >&2
	record FAIL "the failed download was not handled: no handleFailedOverwrite line within 120s"
	exit 1
fi
ls -l "$CACHE_DIR" >"$RESULTS/update-cache-after-failure.txt" 2>&1 || true
if [[ -f "$PENDING_INSTALLER" ]]; then
	record PASS "the pending installer survived the overwrite download ($(basename "$PENDING_INSTALLER"))"
else
	record FAIL "the pending installer was deleted from the update cache"
fi
if grep -q "keeping the pending $PENDING_VERSION" <<<"$LAST_HIT"; then
	if wait_log "$FROM" 600 "update#setState ready" "update#setState idle|the downloaded installer is gone"; then
		if palette_listed "$RESTART_COMMAND"; then
			record PASS "failed overwrite download restored and re-staged the pending $PENDING_VERSION; Restart to Update is offered"
		else
			record FAIL "restored, but Restart to Update is not offered"
		fi
	else
		log_since "$FROM" >&2
		record FAIL "the pending update was not re-staged: ${LAST_HIT:-timed out}"
	fi
else
	record FAIL "the round did not keep the pending update: $LAST_HIT"
fi
screenshot after-restore

# --- The re-check is armed again --------------------------------------------------------------

if ! any_failed; then
	FROM=$(next_line)
	log "Waiting for the next overwrite re-check (proves Ready re-armed the 5-minute timer)"
	if wait_log "$FROM" 330 "update#checkForOverwriteUpdates|update#readyStateCheck"; then
		record PASS "the overwrite re-check ran again after the restore: ${LAST_HIT#*update#}"
	else
		record FAIL "no overwrite re-check within 5.5 minutes of the restore"
	fi
	# With the CDN still cut, a re-check cannot start another round; wait out one that got through.
	wait_log "$FROM" 1 "update#setState overwriting" &&
		wait_log "$FROM" 600 "update#handleFailedOverwrite.*keeping" && wait_log "$FROM" 600 "update#setState ready" || true
fi

# --- Install ---------------------------------------------------------------------------------

if ! any_failed; then
	log "Restart to Update: should install $PENDING_VERSION (the CDN is still cut)"
	# The restart already re-checked the feed once this session, so it goes straight to the install.
	palette_run "$RESTART_COMMAND" || true
	installed=""
	end=$((SECONDS + 300))
	while ((SECONDS < end)); do
		installed=$(jq -r '"\(.positronVersion)-\(.positronBuildNumber)"' "$PRODUCT" 2>/dev/null || true)
		[[ "$installed" == "$PENDING_VERSION" ]] && break
		sleep 2
	done
	if [[ "$installed" == "$PENDING_VERSION" ]]; then
		record PASS "Restart to Update installed the restored pending update ($installed)"
		log "The installer relaunched Positron on your normal profile; quit it when you are done"
	else
		record FAIL "after Restart to Update the install is $installed, expected $PENDING_VERSION"
	fi
fi

any_failed && exit 1
exit 0
