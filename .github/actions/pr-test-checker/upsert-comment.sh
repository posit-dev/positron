#!/usr/bin/env bash
#---------------------------------------------------------------------------------------------
#  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
#  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
#---------------------------------------------------------------------------------------------

# Posts the PR Test Checker verdict on a PR, replacing the earlier verdict comment.
# Usage: upsert-comment.sh <pr number> <comment file>
# Needs GH_TOKEN with pull-requests: write, and GITHUB_REPOSITORY.

set -euo pipefail

PR_NUMBER=${1:?usage: upsert-comment.sh <pr number> <comment file>}
COMMENT_FILE=${2:?}

if [ ! -s "$COMMENT_FILE" ]; then
	echo "::error::$COMMENT_FILE is missing or empty -- analyzer must have failed."
	exit 1
fi

MARKER="<!-- pr-test-checker -->"
# Only the bot's own comment counts: a human comment can carry a spoofed marker.
EXISTING_ID=$(gh api "repos/${GITHUB_REPOSITORY}/issues/${PR_NUMBER}/comments" --paginate \
	--jq "[.[] | select(.body | contains(\"$MARKER\")) | select(.user.login == \"github-actions[bot]\")][0].id // empty")

if [ -n "$EXISTING_ID" ]; then
	echo "Updating existing comment $EXISTING_ID"
	gh api "repos/${GITHUB_REPOSITORY}/issues/comments/${EXISTING_ID}" -X PATCH -F body=@"$COMMENT_FILE"
else
	echo "Creating new comment"
	gh api "repos/${GITHUB_REPOSITORY}/issues/${PR_NUMBER}/comments" -F body=@"$COMMENT_FILE"
fi
