#!/usr/bin/env bash
#
# Tests for repair-pnpm-links.ts: healthy links are left alone, and a link whose
# target was not restored removes the node_modules folders so the install starts clean.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPAIR="$SCRIPT_DIR/repair-pnpm-links.ts"

tests_failed=0
fail() { tests_failed=$((tests_failed + 1)); echo "FAIL: $1"; }
pass() { echo "ok: $1"; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# A pnpm-like layout: a package in .pnpm, linked from the root and from an extension.
make_tree() {
	rm -rf "$WORK/tree"
	mkdir -p "$WORK/tree/node_modules/.pnpm/foo@1.0.0/node_modules/foo" "$WORK/tree/ext/node_modules"
	echo '{}' > "$WORK/tree/node_modules/.pnpm/foo@1.0.0/node_modules/foo/package.json"
	ln -s .pnpm/foo@1.0.0/node_modules/foo "$WORK/tree/node_modules/foo"
	ln -s ../../node_modules/.pnpm/foo@1.0.0/node_modules/foo "$WORK/tree/ext/node_modules/foo"
	echo binary > "$WORK/tree/ext/binary"
}

run_repair() {
	: > "$WORK/output"
	GITHUB_OUTPUT="$WORK/output" node "$REPAIR" "$WORK/tree/node_modules" "$WORK/tree/ext/node_modules" > "$WORK/log" 2>&1
}

# Healthy links: nothing changes and ok=true.
make_tree
run_repair
if grep -qx 'ok=true' "$WORK/output" && [ -L "$WORK/tree/ext/node_modules/foo" ]; then
	pass "healthy links are left alone"
else
	fail "healthy links are left alone"; cat "$WORK/log"
fi

# A link with no target (an extension cache hit, a core cache miss): clean start and ok=false.
make_tree
rm -rf "$WORK/tree/node_modules"
run_repair
if grep -qx 'ok=false' "$WORK/output" && [ ! -e "$WORK/tree/ext/node_modules" ] && [ -f "$WORK/tree/ext/binary" ] \
	&& grep -q '^::warning::' "$WORK/log" && grep -q 'No target: .*ext/node_modules/foo' "$WORK/log"; then
	pass "a link with no target removes the node_modules folders"
else
	fail "a link with no target removes the node_modules folders"; cat "$WORK/log"
fi

if [ "$tests_failed" -gt 0 ]; then
	echo "$tests_failed test(s) failed"
	exit 1
fi
echo "all tests passed"
