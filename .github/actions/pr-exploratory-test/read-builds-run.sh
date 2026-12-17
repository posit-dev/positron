#!/usr/bin/env bash
#---------------------------------------------------------------------------------------------
#  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
#  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#---------------------------------------------------------------------------------------------

# Reads a positron-builds run's latest attempt into a directory:
#   run.json          the run (conclusion, run_attempt, ...)
#   jobs.json         its jobs, each with its steps
#   annotations.json  each broken job's failure annotation messages, by job id
#
# Usage: read-builds-run.sh <run id> <dir>
# Needs GH_TOKEN with actions: read on positron-builds. CHECKS_TOKEN, with
# checks: read, is optional: without it, or when a read fails, a job has no
# annotations, which only means a lost runner cannot be told from a failure.

set -euo pipefail

RUN_ID=${1:?usage: read-builds-run.sh <run id> <dir>}
DIR=${2:?usage: read-builds-run.sh <run id> <dir>}
REPO=posit-dev/positron-builds

mkdir -p "$DIR"
gh api "repos/$REPO/actions/runs/$RUN_ID" > "$DIR/run.json"
gh api --paginate "repos/$REPO/actions/runs/$RUN_ID/jobs?per_page=100" \
	--jq '.jobs[] | {id, name, conclusion, html_url, started_at, completed_at, steps: [.steps[]? | {name, number, status, conclusion}]}' \
	| jq -s . > "$DIR/jobs.json"

annotations='{}'
if [ -n "${CHECKS_TOKEN:-}" ]; then
	for id in $(jq -r '.[] | select(.conclusion == "failure" or .conclusion == "timed_out" or .conclusion == "cancelled") | .id' "$DIR/jobs.json"); do
		msgs=$(GH_TOKEN="$CHECKS_TOKEN" gh api "repos/$REPO/check-runs/$id/annotations" \
			--jq '[.[] | select(.annotation_level == "failure") | .message[0:300] | gsub("[[:cntrl:]]+"; " ")]' 2>/dev/null) || msgs='[]'
		annotations=$(jq -c --arg id "$id" --argjson m "${msgs:-[]}" '. + {($id): $m}' <<<"$annotations")
	done
fi
echo "$annotations" > "$DIR/annotations.json"
