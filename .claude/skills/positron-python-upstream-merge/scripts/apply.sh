#!/usr/bin/env bash
# Apply the vscode-python diff between two release tags onto extensions/positron-python
# as a 3-way merge. Conflicted files are left with conflict markers for resolution.
# Run preview.sh first; it fetches the refs this script reads.
#
# Usage: bash apply.sh <start-tag> <end-tag>
set -euo pipefail

if [ $# -ne 2 ]; then
	echo "usage: bash apply.sh <start-tag> <end-tag>" >&2
	exit 2
fi

subdir=extensions/positron-python
start_ref=refs/vscode-python/$1
end_ref=refs/vscode-python/$2

repo_root=$(git rev-parse --show-toplevel)
cd "$repo_root"

for ref in "$start_ref" "$end_ref"; do
	if ! git rev-parse --verify --quiet "$ref" >/dev/null; then
		echo "Missing $ref. Run preview.sh $1 $2 first to fetch it." >&2
		exit 1
	fi
done

if [ -n "$(git status --porcelain)" ]; then
	echo "Working tree is not clean. Commit or set aside changes before applying." >&2
	exit 1
fi

# git apply exits non-zero when it leaves conflicts, which is expected. Any other failure
# (no conflicted paths left behind) means the patch was not applied.
# Upstream's package-lock.json is left out: Positron installs the extension with pnpm, as a member
# of the root workspace, so it has no lockfile of its own; the root pnpm-lock.yaml is regenerated
# with `pnpm install` after the merge commit.
# build/webpack is left out too: Positron bundles with esbuild and deleted it, and git apply rejects
# the whole patch if it changes a file that doesn't exist.
apply_status=0
git diff --binary --no-renames "$start_ref" "$end_ref" -- . ':(exclude)package-lock.json' ':(exclude)build/webpack' |
	git apply --3way --directory="$subdir" || apply_status=$?
if [ "$apply_status" != 0 ] && [ -z "$(git diff --name-only --diff-filter=U)" ]; then
	echo "git apply failed (exit $apply_status) without leaving conflicts; see the errors above." >&2
	exit "$apply_status"
fi

# Upstream sometimes commits build artifacts that Positron ignores (e.g. *.tsbuildinfo).
# This runs after the patch so it sees the merged .gitignore files. Paths Positron already
# tracks are left alone, even when ignored.
while IFS= read -r file; do
	if git cat-file -e "HEAD:$subdir/$file" 2>/dev/null; then
		continue
	fi
	# --no-index: git apply --3way has already staged the new file.
	if [ -f "$subdir/$file" ] && git check-ignore -q --no-index "$subdir/$file"; then
		git rm -q -f -- "$subdir/$file"
		echo "Removed gitignored upstream file: $subdir/$file"
	fi
done < <(git diff --name-only --diff-filter=A --no-renames "$start_ref" "$end_ref")

echo
echo "Conflicted files:"
git diff --name-only --diff-filter=U
