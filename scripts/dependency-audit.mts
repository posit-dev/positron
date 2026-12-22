/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Audits the runtime dependencies of the projects that Positron owns and prints
// a Markdown report on stdout. .github/dependency-audit-manifests.txt lists the
// projects. The weekly workflow in posit-dev/positron-builds runs this and opens
// a PR with the lockfile changes.
//
// Positron and upstream VS Code projects share the root pnpm-lock.yaml. Upstream
// dependencies change only in an upstream merge, so every project that is not in
// the list is frozen: --fix keeps an update only if the frozen projects resolve
// to exactly the same packages as before.
//
// Usage: node scripts/dependency-audit.mts [--fix] [--snyk] [--manifests FILE]
//        node scripts/dependency-audit.mts --verify BEFORE_LOCKFILE [--manifests FILE]
//   --fix:       update each package that has an advisory in a listed project,
//                one package at a time, inside the semver ranges in package.json
//                and minimumReleaseAge in pnpm-workspace.yaml. An update is
//                undone if it removes no advisory, if `pnpm install
//                --frozen-lockfile` rejects it, or if it changes a frozen project.
//   --snyk:      also run `snyk test` on each project (after any fix), so the
//                report shows what the security team sees in Snyk. Needs the
//                snyk CLI on PATH and SNYK_TOKEN in the environment.
//   --verify:    only check that pnpm-lock.yaml changes no frozen project
//                compared with BEFORE_LOCKFILE. Exits 1 if it does. Prints the
//                listed projects that changed on stdout, one per line. The
//                weekly workflow selects the e2e tags of its PR from them.
//   --manifests: project list to read.
//
// Run from the repo root, with pnpm on PATH. No install is necessary. Exits 0
// even when advisories remain: the report is the result. Exits 1 if there is no
// result, for example when pnpm audit fails.

import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { compareLockfiles, extractProject, parseLockfile, runtimePackages } from './dependency-audit-lockfile.mts';

const LOCKFILE = 'pnpm-lock.yaml';

/** The parts of an advisory in `pnpm audit --json` that this script reads. */
interface Advisory {
	module_name: string;
	severity: string;
	github_advisory_id: string;
	findings: { version: string }[];
}

/** An advisory that affects a project. */
interface Hit {
	project: string;
	packageName: string;
	severity: string;
	/** Identifies the advisory in this project, to compare two audits. */
	key: string;
}

/** Run a command and return its result. Never throws on a non-zero exit. */
function run(command: string, args: string[], cwd?: string): { ok: boolean; stdout: string; output: string } {
	const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
	return {
		ok: result.status === 0,
		stdout: result.stdout ?? '',
		output: `${result.error?.message ?? ''}${result.stderr ?? ''}${result.stdout ?? ''}`.trim(),
	};
}

function readOwnedProjects(file: string): string[] {
	return readFileSync(file, 'utf8').split('\n').map(line => line.replace(/#.*/, '').trim()).filter(Boolean);
}

/** The advisories that affect the runtime dependencies of the owned projects. */
function audit(projects: string[]): Hit[] {
	// pnpm audit exits 1 when there are advisories, so read the JSON instead.
	const result = run('pnpm', ['audit', '--prod', '--json']);
	let advisories: Record<string, Advisory> | undefined;
	try {
		// The pnpmfile can log to stdout before the JSON.
		advisories = JSON.parse(result.stdout.slice(result.stdout.search(/^\{/m))).advisories;
	} catch {
		// Reported below.
	}
	if (!advisories) {
		throw new Error(`pnpm audit failed: ${result.output.slice(0, 2000)}`);
	}
	const lockfile = parseLockfile(readFileSync(LOCKFILE, 'utf8'));
	return projects.flatMap(project => {
		const shipped = runtimePackages(lockfile, project);
		return Object.values(advisories)
			.filter(advisory => advisory.findings.some(finding => shipped.has(`${advisory.module_name}@${finding.version}`)))
			.map(advisory => ({
				project,
				packageName: advisory.module_name,
				severity: advisory.severity,
				key: `${project} ${advisory.module_name} ${advisory.github_advisory_id}`,
			}));
	});
}

/** The result of the updates that --fix tried. */
interface FixResult {
	hits: Hit[];
	shared: string[];
	errors: string[];
}

/** Update the packages with advisories, and keep only the safe, useful updates. */
function fix(projects: string[], initialHits: Hit[]): FixResult {
	const owned = new Set(projects);
	const filters = projects.flatMap(project => ['--filter', `./${project}`]);
	const shared: string[] = [];
	const errors: string[] = [];
	let hits = initialHits;

	for (const name of [...new Set(initialHits.map(hit => hit.packageName))].sort()) {
		console.error(`Updating ${name}`);
		const before = readFileSync(LOCKFILE, 'utf8');
		let keep = false;
		try {
			// `pnpm update` drops the dependencies that packageExtensions adds to
			// a workspace project. The install puts them back.
			const steps = [
				[...filters, 'update', '--depth', 'Infinity', '--no-save', '--lockfile-only', name],
				['install', '--lockfile-only', '--ignore-scripts'],
				['install', '--frozen-lockfile', '--lockfile-only', '--ignore-scripts'],
			];
			for (const args of steps) {
				const result = run('pnpm', args);
				if (!result.ok) {
					throw new Error(`\`pnpm ${args.filter(arg => !filters.includes(arg)).join(' ')}\` failed: ${result.output.slice(-500)}`);
				}
			}
			const after = readFileSync(LOCKFILE, 'utf8');
			if (after === before) {
				continue;
			}
			const newHits = audit(projects);
			const newKeys = new Set(newHits.map(hit => hit.key));
			if (hits.every(hit => newKeys.has(hit.key))) {
				continue;
			}
			const { frozen } = compareLockfiles(parseLockfile(before), parseLockfile(after), owned);
			if (frozen.length > 0) {
				shared.push(`${name}: also changes ${frozen.map(change => `\`${change.project}\``).join(', ')}`);
				continue;
			}
			keep = true;
			hits = newHits;
		} catch (error) {
			errors.push(`${name}: ${(error as Error).message.replaceAll(/\s+/g, ' ')}`);
		} finally {
			if (!keep) {
				writeFileSync(LOCKFILE, before);
			}
		}
	}
	return { hits, shared, errors };
}

/**
 * Severities from `snyk test` for a project, or undefined if Snyk failed. Runs
 * on a copy of package.json and the project's part of the lockfile, so Snyk
 * reads no other file of the checkout. Snyk does not see the dependencies of
 * linked workspace projects.
 */
function snyk(project: string): string[] | undefined {
	const copy = mkdtempSync(join(tmpdir(), 'dependency-audit-'));
	try {
		cpSync(join(project, 'package.json'), join(copy, 'package.json'));
		writeFileSync(join(copy, LOCKFILE), extractProject(readFileSync(LOCKFILE, 'utf8'), project));
		const report = JSON.parse(run('snyk', ['test', `--file=${LOCKFILE}`, '--json'], copy).stdout);
		if (report.error || !Array.isArray(report.vulnerabilities)) {
			return undefined;
		}
		// One advisory can reach a package through several paths.
		const severities = new Map<string, string>(
			report.vulnerabilities.map((issue: { id: string; severity: string }) => [issue.id, issue.severity]));
		return [...severities.values()];
	} catch {
		return undefined;
	} finally {
		rmSync(copy, { recursive: true, force: true });
	}
}

/** "critical/high/all" for the table. */
function counts(severities: string[] | undefined): string {
	if (!severities) {
		return 'error';
	}
	const count = (severity: string) => severities.filter(value => value === severity).length;
	return `${count('critical')}/${count('high')}/${severities.length}`;
}

function printSection(title: string, intro: string, items: string[]): void {
	if (items.length > 0) {
		console.log(`\n### ${title}\n\n${intro}\n\n${items.map(item => `- ${item}`).join('\n')}`);
	}
}

function printReport(projects: string[], options: { fix: boolean; snyk: boolean }): void {
	const before = readFileSync(LOCKFILE, 'utf8');
	const beforeHits = audit(projects);
	const { hits, shared, errors } = options.fix
		? fix(projects, beforeHits)
		: { hits: beforeHits, shared: [], errors: [] };
	const { frozen, direct } = compareLockfiles(
		parseLockfile(before), parseLockfile(readFileSync(LOCKFILE, 'utf8')), new Set(projects));
	if (frozen.length > 0) {
		writeFileSync(LOCKFILE, before);
		throw new Error(`The fixes changed frozen projects: ${frozen.map(change => change.project).join(', ')}`);
	}

	const header = ['Project', options.fix ? 'Before' : 'pnpm audit', ...(options.fix ? ['After'] : []), ...(options.snyk ? ['Snyk'] : []), 'Remaining critical or high'];
	const rows: string[][] = [];
	for (const project of projects) {
		const severities = (hits: Hit[]) => hits.filter(hit => hit.project === project).map(hit => hit.severity);
		const snykResult = options.snyk ? snyk(project) : [];
		if (!snykResult) {
			errors.push(`\`${project}\`: snyk test failed`);
		}
		if (severities(beforeHits).length === 0 && severities(hits).length === 0 && snykResult?.length === 0) {
			continue;
		}
		const serious = new Set(hits
			.filter(hit => hit.project === project && ['critical', 'high'].includes(hit.severity))
			.map(hit => hit.packageName));
		rows.push([
			project.replace('extensions/', ''),
			counts(severities(beforeHits)),
			...(options.fix ? [counts(severities(hits))] : []),
			...(options.snyk ? [counts(snykResult)] : []),
			[...serious].sort().join(', ') || 'none',
		]);
	}

	console.log('## Dependency audit: runtime dependencies of Positron projects\n');
	console.log(`Counts are critical/high/all advisories, from \`pnpm audit --prod\`${options.snyk ? ' and `snyk test`' : ''}. Upstream projects are not in this report: their dependencies change only in an upstream merge.\n`);
	if (rows.length > 0) {
		for (const row of [header, header.map(() => '---'), ...rows]) {
			console.log(`| ${row.join(' | ')} |`);
		}
		console.log('');
	}
	console.log(`${projects.length - rows.length} other projects have no advisories.`);
	printSection('Direct dependency changes',
		'The fix changed these direct dependencies. Ask the owner of each project to review them, because a direct bump can change behavior more than a transitive patch.',
		direct);
	printSection('Fixes blocked by upstream',
		'An update in range removes an advisory for these packages, but it also changes projects that are frozen. The update was undone. It must wait for an upstream merge.',
		shared);
	printSection('Errors', 'These updates or checks failed.', errors);
}

function main(): void {
	const { values } = parseArgs({
		options: {
			fix: { type: 'boolean', default: false },
			snyk: { type: 'boolean', default: false },
			verify: { type: 'string' },
			manifests: { type: 'string', default: '.github/dependency-audit-manifests.txt' },
		},
	});
	const projects = readOwnedProjects(values.manifests);
	const lockfile = parseLockfile(readFileSync(LOCKFILE, 'utf8'));
	const unknown = projects.filter(project => !lockfile.importers.has(project));
	if (projects.length === 0 || unknown.length > 0) {
		throw new Error(`${values.manifests} must list projects of ${LOCKFILE}. Not found: ${unknown.join(', ') || '(empty list)'}`);
	}

	if (values.verify === undefined) {
		printReport(projects, values);
		return;
	}
	const { frozen, owned } = compareLockfiles(parseLockfile(readFileSync(values.verify, 'utf8')), lockfile, new Set(projects));
	if (frozen.length > 0) {
		const details = frozen.map(({ project, packages }) => `  ${project}: ${packages.slice(0, 10).join(', ')}`);
		throw new Error(`${LOCKFILE} changes frozen projects:\n${details.join('\n')}`);
	}
	console.error(`${LOCKFILE} changes no frozen project.`);
	for (const project of owned) {
		console.log(project);
	}
}

try {
	main();
} catch (error) {
	console.error(`Error: ${(error as Error).message}`);
	process.exitCode = 1;
}
