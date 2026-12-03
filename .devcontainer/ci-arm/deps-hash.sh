#!/usr/bin/env bash
# Print the fingerprint of the dependency inputs, which mark-build-state.sh records after an install
# and build-doctor.sh / ci-lab-up.sh compare against to detect drift after a pull or branch switch.
#
# Usage: deps-hash.sh root|e2e
#   root  the inputs of the root `pnpm install`: the root pnpm-lock.yaml, pnpm-workspace.yaml and
#         .pnpmfile.mjs, plus those of build/ and remote/, which the root postinstall installs. The
#         root pnpm-lock.yaml covers every workspace member, the extensions included, so an extension
#         whose package.json changed shows up here too (a frozen install refuses a package.json that
#         no longer matches the lockfile, so the change always comes with a lockfile change).
#   e2e   the same files of test/e2e, a separate pnpm install root (the root postinstall installs it
#         too; "Reinstall e2e deps" installs it on its own).
set -euo pipefail
WS="${WORKSPACE_FOLDER:-$(cd "$(dirname "$0")/../.." && pwd)}"
case "${1:-}" in
  root) dirs=(. build remote) ;;
  e2e)  dirs=(test/e2e) ;;
  *)    echo "deps-hash.sh: unknown target '${1:-}' (use root|e2e)" >&2; exit 2 ;;
esac
for d in "${dirs[@]}"; do
  for f in pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.mjs; do
    if [ -f "$WS/$d/$f" ]; then
      printf '%s/%s %s\n' "$d" "$f" "$(sha256sum < "$WS/$d/$f" | awk '{print $1}')"
    else
      printf '%s/%s missing\n' "$d" "$f"
    fi
  done
done | sha256sum | awk '{print $1}'
