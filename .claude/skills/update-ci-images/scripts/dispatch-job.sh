#!/usr/bin/env bash
set -euo pipefail
#
# dispatch-job.sh <positron_ref> <tag> [os]
#
# Dispatches one build via workflow_dispatch and prints the databaseId of the
# newly-created run to stdout (everything else goes to stderr, so callers can
# capture the id cleanly).
#
# The build workflows are in posit-dev/positron-builds and run from its main
# branch. Each one checks out posit-dev/positron at <positron_ref> to get
# docker/images. <positron_ref> must be a pushed branch of posit-dev/positron:
# the workflows refuse a tag, a SHA or a PR ref.
#
#   - With an <os> arg  -> ci-images-build-os.yml        (run-name: <tag>-<os> (<positron_ref>))
#   - Without an <os>   -> ci-images-build-postgres.yml  (run-name: postgres-<tag> (<positron_ref>))
#
# Each workflow builds BOTH architectures (amd64 + arm64) as a matrix and then
# merges them into a multi-arch manifest list, so there is one run (and one
# dispatch) per image, not per architecture.
#
# Each job has a unique run-name (displayTitle), which is how we match the run
# we just triggered. To distinguish a retry from the previous attempt of the
# same job, we only accept a run whose databaseId is greater than the newest
# pre-existing run with the same title.
#
POSITRON_REF="${1:?usage: dispatch-job.sh <positron_ref> <tag> [os]}"
TAG="${2:?missing tag}"
OS="${3:-}"
BUILDS_REPO="posit-dev/positron-builds"

if [[ -n "$OS" ]]; then
  WF="ci-images-build-os.yml"
  TITLE="${TAG}-${OS} (${POSITRON_REF})"
else
  WF="ci-images-build-postgres.yml"
  TITLE="postgres-${TAG} (${POSITRON_REF})"
fi

prev="$(gh run list -R "$BUILDS_REPO" --workflow "$WF" --branch main --limit 100 \
          --json databaseId,displayTitle \
          -q "[.[] | select(.displayTitle==\"$TITLE\")] | (max_by(.databaseId).databaseId) // 0")"
prev="${prev:-0}"

dispatch_once() {
  if [[ -n "$OS" ]]; then
    gh workflow run "$WF" -R "$BUILDS_REPO" --ref main -f positron_ref="$POSITRON_REF" -f tag="$TAG" -f os="$OS"
  else
    gh workflow run "$WF" -R "$BUILDS_REPO" --ref main -f positron_ref="$POSITRON_REF" -f tag="$TAG"
  fi
}

find_new_run() {
  gh run list -R "$BUILDS_REPO" --workflow "$WF" --branch main --limit 100 \
    --json databaseId,displayTitle \
    -q "[.[] | select(.displayTitle==\"$TITLE\" and .databaseId > $prev)] | (max_by(.databaseId).databaseId) // empty"
}

# Up to 3 dispatch attempts to ride out transient `gh` errors (e.g. connection
# reset). After each attempt we poll for the new run BEFORE re-issuing, so a
# dispatch that landed despite a command error is not duplicated.
echo "Dispatching $WF in $BUILDS_REPO for positron ref $POSITRON_REF (title: $TITLE)..." >&2
for attempt in 1 2 3; do
  dispatch_once >&2 || echo "dispatch command failed (attempt $attempt) -- will check for the run before retrying" >&2
  for _ in $(seq 1 20); do
    id="$(find_new_run)"
    if [[ -n "${id:-}" ]]; then
      echo "$id"
      exit 0
    fi
    sleep 3
  done
  echo "no new run appeared after attempt $attempt; retrying dispatch..." >&2
done

echo "ERROR: could not dispatch/locate run for '$TITLE' (positron ref '$POSITRON_REF')" >&2
exit 1
