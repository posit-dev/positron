#!/usr/bin/env bash
# Installs Environment Modules on this machine and writes a modulefile for each
# interpreter named, so a run can test module-managed interpreters. CI only: it
# changes the machine, so it refuses unless CI=true, which a CI job has and a
# developer's shell does not. Never set CI to get past that on someone's own
# machine. Linux only, as the product's module support is, and only as root with
# apt-get.
#
# Usage:
#   scripts/env-modules.sh [NAME/VERSION=BINDIR ...]
#
#   NAME/VERSION=BINDIR   a module to write, such as python/3.13.0=/root/.pyenv/versions/3.13.0/bin.
#                         Loading it puts BINDIR first on PATH and sets
#                         DP_MODULE to NAME/VERSION, a marker to check from the
#                         console. Writing one that exists replaces it.
#
# With no module it only installs. A second call installs nothing and adds its
# modules to the ones there. Modulefiles are plain Tcl files under the
# "modulefiles" directory it prints, so edit one or add a line (`setenv`,
# `prepend-path LD_LIBRARY_PATH`) to test more.
#
# Positron looks for a module system once, so after the first call run the
# Command Palette's "Refresh Module Environments" or launch again. A module
# becomes an interpreter through the positron.environmentModules.environments
# setting or "Manage Module Environments".
#
# Stdout: one JSON line, e.g. {"ok":true,"installed":true,"version":"5.3.1","init":"/etc/profile.d/modules.sh","modulefiles":"/opt/modules/modulefiles","modules":["python/3.13.0"]}
#   installed   true when this call installed the package, false when it was there
#   modules     every module `module avail` lists under "modulefiles"
# Exit code: 0 when the module system is ready, 1 when it is not or this is not CI, 2 on a usage error.
#
# Required tools on PATH: jq, and apt-get when the package is not installed.

set -u
DIR="$(dirname "${BASH_SOURCE[0]}")"
INIT=/etc/profile.d/modules.sh
MODULEFILES=/opt/modules/modulefiles
# Where the Ubuntu package reads the default MODULEPATH from, one path a line.
MODULESPATH=/etc/environment-modules/modulespath

ARGV=("$@")
usage_error() { exec node "$DIR/dp.ts" usage-error "${0##*/}" "$1" ${ARGV[@]+"${ARGV[@]}"}; }
fail() { jq -cn --arg e "$1" '{ok: false, error: $e}'; exit 1; }

# write_modulefile ROOT NAME/VERSION BINDIR
write_modulefile() {
	mkdir -p "$1/${2%/*}" 2>/dev/null || return 1
	printf '#%%Module1.0\nprepend-path PATH {%s}\nsetenv DP_MODULE {%s}\n' "$3" "$2" > "$1/$2"
}

SPECS=()
while [[ $# -gt 0 ]]; do
	case "$1" in
		-h|--help) exec node "$DIR/dp.ts" help "$0" ;;
		-*) usage_error "unknown flag $1" ;;
		*)
			[[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]*/[A-Za-z0-9][A-Za-z0-9._+-]*=/[^{}\\]*$ ]] || usage_error "give a module as NAME/VERSION=BINDIR with an absolute BINDIR, not $1"
			SPECS+=("$1"); shift ;;
	esac
done

[[ "${CI:-}" == true ]] || fail "CI only: this installs a system package and writes under /etc and /opt, so it does not run on a developer's machine"
[[ "$(uname -s)" == Linux ]] || fail "Linux only: Positron supports module systems only there"
for spec in ${SPECS[@]+"${SPECS[@]}"}; do
	[[ -d "${spec#*=}" ]] || fail "no directory ${spec#*=} for ${spec%%=*}"
done

INSTALLED=false
if [[ ! -f "$INIT" ]]; then
	[[ "$(id -u)" == 0 ]] || fail "Environment Modules is not installed and installing it needs root"
	command -v apt-get >/dev/null || fail "Environment Modules is not installed and this machine has no apt-get to install it with"
	LOG=$(mktemp)
	trap 'rm -f "$LOG"' EXIT
	{ apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends environment-modules; } > "$LOG" 2>&1 \
		|| fail "apt-get could not install environment-modules: $(tail -n 3 "$LOG" | tr '\n' ' ')"
	[[ -f "$INIT" ]] || fail "environment-modules installed but left no $INIT"
	INSTALLED=true
fi

mkdir -p "$MODULEFILES" 2>/dev/null || fail "could not make $MODULEFILES: it needs root"
if [[ -f "$MODULESPATH" ]] && ! grep -qxF "$MODULEFILES" "$MODULESPATH"; then
	echo "$MODULEFILES" >> "$MODULESPATH" || fail "could not add $MODULEFILES to $MODULESPATH"
fi
for spec in ${SPECS[@]+"${SPECS[@]}"}; do
	write_modulefile "$MODULEFILES" "${spec%%=*}" "${spec#*=}" || fail "could not write the modulefile for ${spec%%=*}"
done

# A login shell, as Positron uses: what it finds here is what the product finds.
bash -lc 'type module' >/dev/null 2>&1 || fail "a login shell has no module command after sourcing $INIT"
# An inherited MODULEPATH wins over the modulespath file, so the file alone proves nothing.
bash -lc 'printf "%s\n" ":$MODULEPATH:"' 2>/dev/null | grep -qF ":$MODULEFILES:" || fail "$MODULEFILES is not on a login shell's MODULEPATH"
VERSION=$(bash -lc 'module --version' 2>&1 | sed -n 's/.*Modules Release \([0-9][0-9.]*\).*/\1/p' | head -n 1)
# The names under our directory in `module avail -t`: its "DIR:" line to the next blank one.
MODULES=$(bash -lc 'module avail -t' 2>&1 | awk -v d="$MODULEFILES:" '$0 == d { on = 1; next } on && /^$/ { exit } on' | jq -Rcn '[inputs]')
for spec in ${SPECS[@]+"${SPECS[@]}"}; do
	jq -e --arg m "${spec%%=*}" 'index($m) != null' <<<"$MODULES" >/dev/null || fail "wrote ${spec%%=*} but module avail does not list it"
done
jq -cn --argjson i "$INSTALLED" --arg v "$VERSION" --arg init "$INIT" --arg d "$MODULEFILES" --argjson m "$MODULES" \
	'{ok: true, installed: $i, version: $v, init: $init, modulefiles: $d, modules: $m}'
