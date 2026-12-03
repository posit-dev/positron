#!/usr/bin/env bash
#---------------------------------------------------------------------------------------------
#  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
#  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#---------------------------------------------------------------------------------------------

# Starts explore-lane.yml in positron-builds, which owns the per-run branches
# (explore-gate/<run>, explore-run/<run>) of the exploratory test workflows.
#
# Usage: explore-lane.sh start <lane> [-f key=value]...
#        explore-lane.sh delete <lane>
#
# start cuts the branch there and dispatches explore-gate.yml or explore-pr.yml
# from it with the given inputs. delete removes the branch. Neither waits.
# Needs GH_TOKEN with actions: write on positron-builds.

set -euo pipefail

ACTION=${1:?usage: explore-lane.sh start|delete <lane> [-f key=value]...}
LANE=${2:?}
shift 2
REPO=posit-dev/positron-builds

inputs='{}'
while [ $# -gt 0 ]; do
	if [ "$1" != "-f" ] || [ $# -lt 2 ] || [[ "$2" != *=* ]]; then
		echo "::error::explore-lane.sh takes inputs as -f key=value."
		exit 1
	fi
	inputs=$(jq -c --arg key "${2%%=*}" --arg value "${2#*=}" '.[$key] = $value' <<<"$inputs")
	shift 2
done

gh workflow run explore-lane.yml -R "$REPO" --ref main \
	-f "action=$ACTION" -f "lane=$LANE" -f "inputs=$inputs"
