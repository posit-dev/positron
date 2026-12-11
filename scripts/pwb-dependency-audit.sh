#!/usr/bin/env bash
# Audit the runtime dependencies of the pnpm install roots of this repository
# and print a Markdown report on stdout. The weekly PWB Dependency Audit
# workflow (.github/workflows/pwb-dependency-audit.yml) runs this with
# --fix --snyk and opens a PR with the lockfile changes.
#
# This is the pnpm version of Positron's npm-based scripts/dependency-audit.sh:
# upstream VS Code replaced every package-lock.json with pnpm-lock.yaml files.
#
# Usage: scripts/pwb-dependency-audit.sh [--fix] [--snyk] [--roots FILE]
#   --fix:   update the packages that have advisories in each install root's
#            pnpm-lock.yaml with `pnpm update --depth Infinity --no-save
#            --lockfile-only`. This stays inside the semver ranges in the
#            package.json files (it never changes them), and takes only releases
#            that meet minimumReleaseAge in the root's pnpm-workspace.yaml, so it
#            fixes advisories that need only a lockfile refresh. A fix that
#            `pnpm install --frozen-lockfile --lockfile-only` rejects is
#            reverted. The changed direct dependencies are listed for review.
#   --snyk:  also run `snyk test` on each lockfile (after any fix), so the
#            report shows what the security team sees in Snyk. Needs the snyk
#            CLI on PATH and SNYK_TOKEN in the environment.
#   --roots: file that lists the install roots, one folder per line (default:
#            every folder with a tracked pnpm-lock.yaml).
#
# Needs pnpm and jq on PATH. Any pnpm works: pnpm switches to the version that
# `packageManager` in package.json pins. Run from the repo root. Exits 0 even
# when advisories remain: the report is the result. Exits 2 on bad arguments or
# a missing root list.
set -uo pipefail

FIX=false
SNYK=false
ROOTS=
while [ $# -gt 0 ]; do
	case "$1" in
		--fix) FIX=true ;;
		--snyk) SNYK=true ;;
		--roots) ROOTS="$2"; shift ;;
		*) echo "Unknown argument: $1" >&2; exit 2 ;;
	esac
	shift
done

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

if [ -z "$ROOTS" ]; then
	ROOTS="$WORK/roots.txt"
	git ls-files -z -- '*pnpm-lock.yaml' | xargs -0 -n 1 dirname > "$ROOTS"
elif [ ! -f "$ROOTS" ]; then
	echo "Root list not found: $ROOTS" >&2
	exit 2
fi

# Prints "<critical> <high> <total>|<comma-separated high/critical packages>"
# for the runtime dependencies of install root $1, or nothing if pnpm audit
# failed. pnpm audit covers every project of the root's workspace.
pnpm_audit() {
	(cd "$1" && pnpm audit --prod --json 2>/dev/null) |
		jq -r '
			select(.metadata.vulnerabilities) |
			(.metadata.vulnerabilities | "\(.critical) \(.high) \(.info + .low + .moderate + .high + .critical)") + "|" +
			([.advisories[] | select(.severity == "critical" or .severity == "high") | .module_name] | unique | join(", "))
		' 2>/dev/null
}

# Prints the names of the packages that have any advisory in install root $1,
# one per line.
vulnerable_packages() {
	(cd "$1" && pnpm audit --prod --json 2>/dev/null) |
		jq -r '[.advisories[]?.module_name] | unique | .[]' 2>/dev/null
}

# Prints a JSON object that maps "<project> <dependency>" to the resolved
# version, for the direct dependencies of every project of install root $1, as
# its pnpm-lock.yaml has them. <project> is relative to the repo root.
direct_versions() {
	(cd "$1" && pnpm list --lockfile-only --json --recursive --depth 0 2>/dev/null) |
		jq --arg root "$PWD/" '
			[.[] | (.path + "/" | ltrimstr($root) | rtrimstr("/")) as $project |
				((.dependencies // {}), (.devDependencies // {}), (.optionalDependencies // {})) | to_entries[] |
				{ key: "\($project) \(.key)", value: .value.version }] | from_entries
		' 2>/dev/null
}

# Prints "<critical> <high> <total>" from `snyk test` for install root $1, or
# nothing if Snyk failed. Snyk excludes dev dependencies by default. One
# advisory can reach a package through several paths, so count unique advisory
# IDs. Snyk prints one result, or an array of them for several projects.
snyk_audit() {
	# snyk exits 1 when it finds issues, so ignore its status and read the JSON.
	(cd "$1" && snyk test --file=pnpm-lock.yaml --json 2>/dev/null) |
		jq -r '
			(if type == "array" then . else [.] end) |
			select(all(.[]; .error | not)) |
			[.[].vulnerabilities // [] | .[]] | unique_by(.id) |
			"\(map(select(.severity == "critical")) | length) \(map(select(.severity == "high")) | length) \(length)"
		' 2>/dev/null
}

# "<critical> <high> <total>" -> "C/H/total" for the table.
fmt() {
	if [ -z "$1" ]; then
		echo "error"
	else
		read -r c h t <<< "$1"
		echo "$c/$h/$t"
	fi
}

# Prints the direct dependencies whose version differs between the JSON
# objects of direct_versions in files $1 (before) and $2 (after), one per line,
# as "<project>: <dependency> <old> -> <new> (<major|minor|patch|prerelease|changed>)".
direct_changes() {
	jq -r -n --slurpfile before "$1" --slurpfile after "$2" '
		def parts: capture("^(?<major>[0-9]+)\\.(?<minor>[0-9]+)\\.(?<patch>[0-9]+)");
		def kind($old; $new):
			($old | try parts catch null) as $o | ($new | try parts catch null) as $n |
			if $o == null or $n == null then "changed"
			elif $o.major != $n.major then "major"
			elif $o.minor != $n.minor then "minor"
			elif $o.patch != $n.patch then "patch"
			else "prerelease" end;
		$before[0] as $b | $after[0] | to_entries[] |
		select($b[.key] != null and .value != null and $b[.key] != .value) |
		(.key | split(" ")) as [$project, $name] |
		"\(if $project == "" then "." else $project end): \($name) \($b[.key]) -> \(.value) (\(kind($b[.key]; .value)))"
	'
}

rows=()
clean=0
errors=()
direct=()
reverted=()

while IFS= read -r dir || [ -n "$dir" ]; do
	dir="${dir%%#*}"
	dir="$(echo "$dir" | xargs)"
	[ -z "$dir" ] && continue

	if [ ! -f "$dir/pnpm-lock.yaml" ]; then
		errors+=("\`$dir\`: no pnpm-lock.yaml")
		continue
	fi
	echo "Auditing $dir" >&2

	before="$(pnpm_audit "$dir")"
	before_counts="${before%%|*}"

	after="$before"
	# Skip clean roots: an update can still rewrite their lockfiles, which only
	# adds noise to the PR.
	if [ "$FIX" = true ] && [ -n "$before_counts" ] && [ "$before_counts" != "0 0 0" ]; then
		cp "$dir/pnpm-lock.yaml" "$WORK/before.yaml"
		if ! direct_versions "$dir" > "$WORK/before.json" || [ ! -s "$WORK/before.json" ]; then
			# Without the list, a direct bump would land with no flag for
			# review. Leave the lockfile alone.
			errors+=("\`$dir\`: could not list the direct dependencies, so no fix was tried")
		else
			packages=()
			while IFS= read -r package; do
				[ -n "$package" ] && packages+=("$package")
			done < <(vulnerable_packages "$dir")
			# Advisories that need a newer major, or a release younger than
			# minimumReleaseAge, stay: pnpm update then changes nothing.
			if [ ${#packages[@]} -gt 0 ] && ! (cd "$dir" && pnpm update --recursive --depth Infinity --no-save --lockfile-only "${packages[@]}" >"$WORK/update.log" 2>&1); then
				echo "  pnpm update failed in $dir:" >&2
				sed 's/^/    /' "$WORK/update.log" >&2
				cp "$WORK/before.yaml" "$dir/pnpm-lock.yaml"
				errors+=("\`$dir\`: pnpm update failed, so the fix was not applied")
			elif ! (cd "$dir" && pnpm install --frozen-lockfile --lockfile-only --ignore-scripts >"$WORK/check.log" 2>&1); then
				# The new lockfile doesn't satisfy the package.json files. Keep
				# the old lockfile; a person has to make this fix.
				cp "$WORK/before.yaml" "$dir/pnpm-lock.yaml"
				reverted+=("$dir: \`pnpm install --frozen-lockfile\` rejects the updated lockfile")
			elif ! direct_versions "$dir" > "$WORK/after.json" || [ ! -s "$WORK/after.json" ] ||
				! changes="$(direct_changes "$WORK/before.json" "$WORK/after.json")"; then
				cp "$WORK/before.yaml" "$dir/pnpm-lock.yaml"
				errors+=("\`$dir\`: could not list direct dependency changes, so the fix was not applied")
			else
				while IFS= read -r change; do
					[ -n "$change" ] && direct+=("$change")
				done <<< "$changes"
			fi
		fi
		after="$(pnpm_audit "$dir")"
	fi
	after_counts="${after%%|*}"
	remaining="${after#*|}"

	snyk_counts=""
	if [ "$SNYK" = true ]; then
		snyk_counts="$(snyk_audit "$dir")"
		[ -z "$snyk_counts" ] && errors+=("\`$dir\`: snyk test failed")
	fi

	if [ -z "$before_counts" ] || [ -z "$after_counts" ]; then
		errors+=("\`$dir\`: pnpm audit failed")
	fi

	# Leave clean roots out of the table so the report stays short.
	if [ "$before_counts" = "0 0 0" ] && [ "$after_counts" = "0 0 0" ] &&
		{ [ "$SNYK" = false ] || [ "$snyk_counts" = "0 0 0" ]; }; then
		clean=$((clean + 1))
		continue
	fi

	row="| $dir | $(fmt "$before_counts")"
	[ "$FIX" = true ] && row="$row | $(fmt "$after_counts")"
	[ "$SNYK" = true ] && row="$row | $(fmt "$snyk_counts")"
	row="$row | ${remaining:-none} |"
	rows+=("$row")
done < "$ROOTS"

echo "## Dependency audit: runtime dependencies"
echo ""
echo "Each row is a pnpm install root, with all of its workspace projects. Counts are critical/high/all advisories, from \`pnpm audit --prod\`$( [ "$SNYK" = true ] && echo " and \`snyk test\`" )."
if [ "$FIX" = true ]; then
	echo "- \"After\" is pnpm audit after \`pnpm update --depth Infinity --no-save --lockfile-only\` of the packages with advisories."
	if [ "$SNYK" = true ]; then
		echo "- \"Snyk\" is \`snyk test\` after the fix. Snyk uses its own advisory database, so its counts can differ from pnpm audit."
	fi
	echo "- \"Needs manual fix\" lists packages that still have a high or critical advisory after the fix. They usually need a semver-major bump or an \`overrides\` entry in pnpm-workspace.yaml, or their fix is younger than minimumReleaseAge."
fi
echo ""
if [ ${#rows[@]} -gt 0 ]; then
	header="| Install root"
	divider="|---"
	if [ "$FIX" = true ]; then
		header="$header | Before | After"
		divider="$divider|---|---"
	else
		header="$header | pnpm audit"
		divider="$divider|---"
	fi
	[ "$SNYK" = true ] && header="$header | Snyk" && divider="$divider|---"
	echo "$header | Needs manual fix |"
	echo "$divider|---|"
	printf '%s\n' "${rows[@]}"
	echo ""
fi
echo "$clean other install roots have no advisories."
if [ ${#direct[@]} -gt 0 ]; then
	echo ""
	echo "### Direct dependency changes"
	echo ""
	echo "The fix changed these direct dependencies of a project. Ask the owner of each project to review them, because a direct bump can change behavior more than a transitive patch."
	echo ""
	printf -- '- %s\n' "${direct[@]}"
fi
if [ ${#reverted[@]} -gt 0 ]; then
	echo ""
	echo "### Fixes not applied"
	echo ""
	echo "These install roots keep their old lockfile, so their \"After\" counts are the same as \"Before\"."
	echo ""
	printf -- '- %s\n' "${reverted[@]}"
fi
if [ ${#errors[@]} -gt 0 ]; then
	echo ""
	echo "### Errors"
	echo ""
	printf -- '- %s\n' "${errors[@]}"
fi
