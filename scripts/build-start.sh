#!/bin/bash
set -euo pipefail

run() {
	local name=$1
	shift
	local cmd="$@"
	if ! result=$($cmd 2>&1); then
		echo "$result"
		return 1
	fi
	echo "[$name] started"
}

run watch-client-transpile pnpm exec deemon --detach -- pnpm run watch-client-transpile &
pid1=$!
run watch-client pnpm exec deemon --detach -- pnpm run watch-client &
pid2=$!
run watch-extensions pnpm exec deemon --detach -- pnpm run watch-extensions &
pid3=$!
run watch-e2e pnpm exec deemon --detach -- pnpm run watch-e2e &
pid4=$!

failed=0
wait $pid1 || failed=1
wait $pid2 || failed=1
wait $pid3 || failed=1
wait $pid4 || failed=1
exit $failed
