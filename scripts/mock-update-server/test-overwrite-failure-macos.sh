#!/usr/bin/env bash
# ---------------------------------------------------------------------------------------------
# Copyright (C) 2026 Posit Software, PBC. All rights reserved.
# Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
# ---------------------------------------------------------------------------------------------
#
# End-to-end check, on a signed macOS build, of what happens when replacing a pending update
# fails partway through the download.
#
# On macOS the pending update cannot survive this: Squirrel deletes its staged update when its
# check starts. So the update service must not offer "Restart to Update" afterwards; it goes to
# Idle and checks again after the overwrite interval.
#
#   1. Stage the current release (releases feed) as the pending update.
#   2. Restart to Update, which finds the current daily newer and starts downloading it.
#   3. Cut cdn.posit.co mid-download through a local proxy (cut-proxy.ts) that the system proxy
#      points at for a minute or two. Squirrel only honors the system proxy, hence sudo.
#   4. PASS: the round ends in Idle, and Restart to Update is no longer offered.
#   5. PASS: about 5 minutes later the retry downloads and stages the daily.
#   6. PASS: Restart to Update installs the daily (skip with --no-install).
#
# The build under test is copied into a temp folder, so the original is never replaced. Takes
# about 10-15 minutes.
#
# Usage, from the Positron repo root in a terminal where sudo can prompt:
#   scripts/mock-update-server/test-overwrite-failure-macos.sh [--no-install] <Positron.app | .dmg | .zip>
#
# Requires: a Posit-signed build older than the current daily, no other Positron running, jq,
# node, and node_modules in the checkout (drive-positron helpers).

set -euo pipefail

usage() { sed -n '7,30p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }

INSTALL=1
SOURCE=""
while [[ $# -gt 0 ]]; do
	case "$1" in
		--no-install) INSTALL=0; shift ;;
		-h | --help) usage ;;
		*) [[ -z "$SOURCE" ]] || usage; SOURCE=$1; shift ;;
	esac
done
[[ -n "$SOURCE" ]] || usage

REPO=$(cd "$(dirname "$0")/../.." && pwd)
WORK=$(mktemp -d /private/tmp/positron-overwrite-test.XXXXXX)
RESULTS="$WORK/results"
mkdir -p "$RESULTS" "$WORK/app"
PROXY_PORT=${PROXY_PORT:-8903}
# shellcheck source=overwrite-test-lib.sh
source "$REPO/scripts/mock-update-server/overwrite-test-lib.sh"

TEAM_ID=FYF2F5GFX4
APP="$WORK/app/Positron.app"
APP_BIN="$APP/Contents/MacOS/Positron"
PRODUCT="$APP/Contents/Resources/app/product.json"
case "$(uname -m)" in
	arm64) ARCH=arm64 ;;
	x86_64) ARCH=x64 ;;
	*) echo "unsupported architecture $(uname -m)" >&2; exit 1 ;;
esac
STAGE_FEED="https://$CDN_HOST/positron/releases/mac/$ARCH/releases.json"
CHANNEL_FEED="https://$CDN_HOST/positron/$CHANNEL/mac/$ARCH/releases.json"
MOUNT=""
KEEPALIVE_PID=""
SYSPROXY_ON=0
declare -a SYSPROXY_SAVED=()

# --- System proxy ----------------------------------------------------------------------------

network_services() { networksetup -listallnetworkservices | tail -n +2 | grep -v '^\*' || true; }

# Refuses to run over an existing proxy setup rather than risk not restoring it.
sysproxy_check_clean() {
	local svc
	while IFS= read -r svc; do
		[[ -n "$svc" ]] || continue
		if networksetup -getwebproxy "$svc" | grep -q '^Enabled: Yes' ||
			networksetup -getsecurewebproxy "$svc" | grep -q '^Enabled: Yes' ||
			networksetup -getautoproxyurl "$svc" | grep -q '^Enabled: Yes'; then
			die "\"$svc\" already uses a proxy; this test would have to replace it"
		fi
	done < <(network_services)
}

sysproxy_on() {
	local svc server port kind
	SYSPROXY_SAVED=()
	# Set before the first change, not after the loop: if a `networksetup` call fails partway,
	# `set -e` exits, and cleanup must still undo the services already switched. Each entry is
	# saved before its own change, so cleanup restores exactly what may have been touched.
	SYSPROXY_ON=1
	while IFS= read -r svc; do
		[[ -n "$svc" ]] || continue
		for kind in webproxy securewebproxy; do
			# Keep the stored (disabled) server so it can be put back as it was.
			server=$(networksetup -get$kind "$svc" | sed -n 's/^Server: //p')
			port=$(networksetup -get$kind "$svc" | sed -n 's/^Port: //p')
			SYSPROXY_SAVED+=("$svc|$kind|$server|$port")
			sudo -n networksetup -set$kind "$svc" 127.0.0.1 "$PROXY_PORT"
		done
	done < <(network_services)
	log "system proxy: HTTP and HTTPS through $(proxy_url)"
	sleep 3 # let CFNetwork and Chromium pick up the change
}

sysproxy_off() {
	[[ $SYSPROXY_ON == 1 ]] || return 0
	local entry svc kind server port
	for entry in ${SYSPROXY_SAVED[@]+"${SYSPROXY_SAVED[@]}"}; do
		IFS='|' read -r svc kind server port <<<"$entry"
		if [[ -n "$server" && "$port" != 0 ]]; then
			sudo -n networksetup -set$kind "$svc" "$server" "$port" || true
		fi
		sudo -n networksetup -set${kind}state "$svc" off || true
	done
	SYSPROXY_ON=0
	log "system proxy: off"
}

# --- Cleanup ---------------------------------------------------------------------------------

cleanup() {
	local status=$?
	set +e
	sysproxy_off
	drive_stop
	proxy_stop
	pkill -f "$APP_BIN" 2>/dev/null # the instance Squirrel relaunched after installing, if any
	[[ -n "$KEEPALIVE_PID" ]] && kill "$KEEPALIVE_PID" 2>/dev/null
	[[ -n "$MOUNT" ]] && hdiutil detach -quiet "$MOUNT" 2>/dev/null
	print_results
	if [[ $status -eq 0 ]]; then
		rm -rf "$WORK/app"
	else
		echo "The app copy is kept for inspection: $APP" >&2
	fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# --- Preflight -------------------------------------------------------------------------------

[[ "$(uname)" == Darwin ]] || die "macOS only; use test-overwrite-failure-windows.sh on Windows"
for tool in jq node curl codesign ditto networksetup plutil; do
	command -v "$tool" >/dev/null || die "missing $tool"
done
[[ -x "$PWCLI" && -x "$DRIVE/launch.sh" ]] || die "node_modules is missing in $REPO"
if pgrep -x Positron >/dev/null; then
	die "quit every running Positron first: they share Squirrel's ShipIt job and cache (co.posit.positron.ShipIt)"
fi
sysproxy_check_clean

log "Work folder: $WORK"
log "Copying the build under test"
case "$SOURCE" in
	*.app | *.app/) ditto "$SOURCE" "$APP" ;;
	*.dmg)
		MOUNT="$WORK/mnt"
		mkdir -p "$MOUNT"
		hdiutil attach -quiet -nobrowse -readonly -mountpoint "$MOUNT" "$SOURCE"
		src_app=$(find "$MOUNT" -maxdepth 1 -name '*.app' | head -1)
		[[ -n "$src_app" ]] || die "no .app in $SOURCE"
		ditto "$src_app" "$APP"
		hdiutil detach -quiet "$MOUNT"
		MOUNT=""
		;;
	*.zip)
		ditto -x -k "$SOURCE" "$WORK/unzip"
		src_app=$(find "$WORK/unzip" -maxdepth 2 -name '*.app' | head -1)
		[[ -n "$src_app" ]] || die "no .app in $SOURCE"
		mv "$src_app" "$APP"
		rm -rf "$WORK/unzip"
		;;
	*) die "expected a .app, .dmg or .zip: $SOURCE" ;;
esac
xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true

codesign --verify --deep --strict "$APP" 2>/dev/null || die "the build's signature does not verify; Squirrel refuses unsigned builds"
codesign -dv "$APP" 2>&1 | grep -q "TeamIdentifier=$TEAM_ID" || die "the build is not signed by Posit (team $TEAM_ID)"
[[ -n "$(jq -r '.quality // empty' "$PRODUCT")" ]] || die "product.json has no quality, so updates are disabled in this build"
UNDER_TEST=$(jq -r '"\(.positronVersion)-\(.positronBuildNumber)"' "$PRODUCT")
log "Build under test: $UNDER_TEST ($(jq -r '.commit[0:10]' "$PRODUCT"))"

PENDING_VERSION=$(feed_version "$STAGE_FEED")
NEWER_VERSION=$(feed_version "$CHANNEL_FEED")
[[ -n "$PENDING_VERSION" && -n "$NEWER_VERSION" ]] || die "could not read the feeds"
version_newer "$NEWER_VERSION" "$PENDING_VERSION" || die "the $CHANNEL feed ($NEWER_VERSION) is not newer than the release ($PENDING_VERSION)"
version_newer "$NEWER_VERSION" "$UNDER_TEST" || die "the build under test ($UNDER_TEST) is not older than the daily ($NEWER_VERSION), so the retry would find nothing"
log "Pending update to stage: $PENDING_VERSION; overwrite target ($CHANNEL): $NEWER_VERSION"

log "sudo is needed to point the system proxy at the cut proxy for a minute or two"
log "If this script is killed before it cleans up, turn the proxy off in System Settings > Network > Details > Proxies"
sudo -v
(while kill -0 $$ 2>/dev/null; do sudo -n true 2>/dev/null; sleep 50; done) &
KEEPALIVE_PID=$!

# --- Launch and stage ------------------------------------------------------------------------

proxy_start
# update.mode manual: no automatic check at startup, so nothing races the staging step. The
# overwrite re-check, the retry after a failed overwrite and Restart to Update do not depend on it.
mkdir -p "$WORK/seed/User"
echo '{ "update.mode": "manual" }' >"$WORK/seed/User/settings.json"

log "Launching (channel $CHANNEL)"
POSITRON_UPDATE_CHANNEL=$CHANNEL drive_launch "$APP_BIN" "$WORK/seed"
wait_log 1 120 "update#setState idle" || die "the update service never reached Idle (see $MAINLOG)"
wait_log 1 5 "update URL is .*/$CHANNEL/mac/" || die "the update URL is not on the $CHANNEL channel"

FROM=$(next_line)
log "Staging $PENDING_VERSION as the pending update (downloads it; a few minutes)"
stage_from_feed "$STAGE_FEED"
wait_log "$FROM" 30 "update#_stageUpdateFromFeed - staging" || die "the stage command did not run"
if ! wait_log "$FROM" 1200 "update#setState ready" "update#setState idle"; then
	log_since "$FROM" >&2
	die "staging $PENDING_VERSION did not reach Ready"
fi
# Where Squirrel keeps the staged app, to see afterwards whether it survived the overwrite round.
STAGED_URL=$(plutil -extract updateBundleURL raw ~/Library/Caches/co.posit.positron.ShipIt/ShipItState.plist 2>/dev/null || true)
STAGED_DIR=""
if [[ -n "$STAGED_URL" ]]; then
	STAGED_APP=${STAGED_URL#file://}
	STAGED_DIR=$(dirname "${STAGED_APP%/}")
fi
log "Pending update $PENDING_VERSION is staged${STAGED_DIR:+ in $STAGED_DIR}"

# --- Overwrite round, cut mid-download -------------------------------------------------------

sysproxy_on
FROM=$(next_line)
log "Restart to Update: should find $NEWER_VERSION and start downloading it"
trigger_overwrite
if ! wait_log "$FROM" 60 "update#setState downloading" "update#handleFailedOverwrite|update#setState idle"; then
	log_since "$FROM" >&2
	die "the overwrite round did not start downloading $NEWER_VERSION"
fi
proxy_wait_bytes 2000000 60 || die "no download through the proxy: Squirrel did not use the system proxy, or the download did not start"
screenshot during-download
proxy_cut

wait_log "$FROM" 120 "update#handleFailedOverwrite" "update#setState ready" && rc=0 || rc=$?
if [[ $rc == 3 ]]; then
	die "the download of $NEWER_VERSION finished before the cut; inconclusive, run again"
fi
RETRY_FROM=$(next_line)
if [[ $rc == 0 ]]; then
	if grep -q "was already discarded" <<<"$LAST_HIT"; then
		wait_log "$FROM" 10 "update#setState idle" || true
		record PASS "failed overwrite download ended in Idle: ${LAST_HIT#*update#handleFailedOverwrite - }"
	else
		record FAIL "the round offered the deleted update again: $LAST_HIT"
	fi
	if palette_listed "$RESTART_COMMAND"; then
		record FAIL "Restart to Update is still offered, for an update Squirrel has deleted"
	else
		record PASS "Restart to Update is no longer offered"
	fi
else
	log_since "$FROM" >&2
	record FAIL "the failed download was not handled: ${LAST_HIT:-no handleFailedOverwrite line within 120s}"
	exit 1
fi
if [[ -n "$STAGED_DIR" ]]; then
	if [[ -e "$STAGED_DIR" ]]; then
		record INFO "Squirrel kept the staged $PENDING_VERSION ($STAGED_DIR); a restore would have been possible"
	else
		record INFO "Squirrel deleted the staged $PENDING_VERSION ($STAGED_DIR), so it could not have been offered again"
	fi
fi
screenshot after-failure

sysproxy_off
proxy_restore

# --- The retry -------------------------------------------------------------------------------

log "Waiting for the retry check (about 5 minutes) and its download"
if wait_log "$RETRY_FROM" 360 "update#setState checking for updates"; then
	if wait_log "$RETRY_FROM" 1200 "Update downloaded: .*$NEWER_VERSION" "update#setState idle"; then
		wait_log "$RETRY_FROM" 10 "update#setState ready" || true
		record PASS "the retry after the failed overwrite staged $NEWER_VERSION"
	else
		log_since "$RETRY_FROM" >&2
		record FAIL "the retry did not stage $NEWER_VERSION: ${LAST_HIT:-timed out}"
	fi
else
	record FAIL "no retry check within 6 minutes of the failure"
fi

# --- Install ---------------------------------------------------------------------------------

if [[ $INSTALL == 1 ]] && ! any_failed; then
	# Squirrel relaunches the app without arguments. A portable-data folder beside the app makes
	# that instance use its own profile instead of ~/Library/Application Support/Positron. Created
	# only now, because portable mode also overrides --user-data-dir at launch.
	mkdir -p "$WORK/app/positron-portable-data"
	log "Restart to Update: should install $NEWER_VERSION"
	# The restart already re-checked the feed once this session, so it goes straight to the install.
	palette_run "$RESTART_COMMAND" || true
	installed=""
	end=$((SECONDS + 240))
	while ((SECONDS < end)); do
		installed=$(jq -r '"\(.positronVersion)-\(.positronBuildNumber)"' "$PRODUCT" 2>/dev/null || true)
		[[ "$installed" == "$NEWER_VERSION" ]] && break
		sleep 2
	done
	if [[ "$installed" == "$NEWER_VERSION" ]]; then
		record PASS "Restart to Update installed $installed"
	else
		record FAIL "after Restart to Update the app is $installed, expected $NEWER_VERSION"
	fi
fi

any_failed && exit 1
exit 0
