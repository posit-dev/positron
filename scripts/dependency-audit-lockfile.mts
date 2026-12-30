/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Reads pnpm-lock.yaml for scripts/dependency-audit.mts: which packages each
// project resolves to, and what a lockfile change does to each project.
//
// The weekly workflow runs these scripts in a checkout with no node_modules, so
// this file has its own reader for the block layout that pnpm writes, instead of
// a YAML package. It throws on a layout that it does not know, so that a change
// in pnpm's format cannot pass as "nothing changed".

import { posix } from 'node:path';

/** A direct dependency of a project. */
interface DirectDependency {
	specifier: string;
	version: string;
	dev: boolean;
}

/** One project of the workspace ("importer" in pnpm-lock.yaml). */
interface Importer {
	text: string;
	dependencies: Map<string, DirectDependency>;
}

/** One resolved package, with the exact versions of its dependencies. */
interface Snapshot {
	text: string;
	dependencies: [name: string, version: string][];
}

/** The parts of a pnpm-lock.yaml that the audit needs. */
export interface Lockfile {
	/** Everything except importers, packages and snapshots: overrides, settings, and so on. */
	header: string;
	importers: Map<string, Importer>;
	/** Text of each entry of `packages`, which has the integrity hash. */
	packages: Map<string, string>;
	snapshots: Map<string, Snapshot>;
}

/** What a lockfile change does. */
export interface LockfileChanges {
	/** Projects that must not change but did, with the packages that moved. */
	frozen: { project: string; packages: string[] }[];
	/** Owned projects that resolve to different packages, direct or transitive. */
	owned: string[];
	/** Changed direct dependencies of the owned projects. */
	direct: string[];
}

function unquote(scalar: string): string {
	return scalar.startsWith('\'') && scalar.endsWith('\'') && scalar.length > 1
		? scalar.slice(1, -1).replaceAll('\'\'', '\'')
		: scalar;
}

/** Split a "key: value" or "key:" line. A quoted key can contain ": ". */
function splitEntry(line: string): [key: string, value: string] {
	const match = /^ *(?<key>'(?:[^']|'')*'|[^'\s].*?):(?: (?<value>.*))?$/.exec(line);
	if (!match?.groups) {
		throw new Error(`Unexpected line in pnpm-lock.yaml: ${line}`);
	}
	return [unquote(match.groups.key), unquote(match.groups.value ?? '')];
}

/** Group lines by the entries at the given indentation. Blank lines are dropped. */
function splitBlock(lines: string[], indent: number): Map<string, string[]> {
	const entries = new Map<string, string[]>();
	let current: string[] | undefined;
	for (const line of lines) {
		if (line.trim() === '') {
			continue;
		}
		const depth = line.length - line.trimStart().length;
		if (depth === indent) {
			current = [line];
			entries.set(splitEntry(line)[0], current);
		} else if (depth > indent && current) {
			current.push(line);
		} else {
			throw new Error(`Unexpected indentation in pnpm-lock.yaml: ${line}`);
		}
	}
	return entries;
}

/** Split the text of the workspace document into its top-level sections. */
function splitSections(text: string): Map<string, string[]> {
	// pnpm can write a first document that locks pnpm itself. The workspace is last.
	const documents = text.replaceAll('\r\n', '\n').split(/^---$/m);
	return splitBlock(documents[documents.length - 1].split('\n'), 0);
}

/** Parse the text of a pnpm-lock.yaml. */
export function parseLockfile(text: string): Lockfile {
	const sections = splitSections(text);
	const version = splitEntry(sections.get('lockfileVersion')?.[0] ?? 'lockfileVersion:')[1];
	if (version !== '9.0') {
		throw new Error(`Unsupported pnpm-lock.yaml version: ${version || 'none'}`);
	}
	const section = (name: string) => {
		const lines = sections.get(name);
		if (!lines) {
			throw new Error(`pnpm-lock.yaml has no ${name} section`);
		}
		return splitBlock(lines.slice(1), 2);
	};

	const importers = new Map<string, Importer>();
	for (const [project, lines] of section('importers')) {
		const dependencies = new Map<string, DirectDependency>();
		const groups = splitBlock(lines.slice(1), 4);
		for (const group of ['dependencies', 'optionalDependencies', 'devDependencies']) {
			for (const [name, fields] of splitBlock(groups.get(group)?.slice(1) ?? [], 6)) {
				const values = new Map(fields.slice(1).map(splitEntry));
				const specifier = values.get('specifier');
				const version = values.get('version');
				if (!specifier || !version) {
					throw new Error(`No specifier or version for ${name} of ${project} in pnpm-lock.yaml`);
				}
				dependencies.set(name, { specifier, version, dev: group === 'devDependencies' });
			}
		}
		importers.set(project, { text: lines.join('\n'), dependencies });
	}

	const snapshots = new Map<string, Snapshot>();
	for (const [key, lines] of section('snapshots')) {
		const groups = splitBlock(lines.slice(1), 4);
		const dependencies = ['dependencies', 'optionalDependencies']
			.flatMap(group => groups.get(group)?.slice(1) ?? [])
			.map(splitEntry);
		snapshots.set(key, { text: lines.join('\n'), dependencies });
	}

	const packages = new Map([...section('packages')].map(([key, lines]) => [key, lines.join('\n')]));
	const header = [...sections]
		.filter(([name]) => !['importers', 'packages', 'snapshots'].includes(name))
		.map(([, lines]) => lines.join('\n'))
		.join('\n');
	return { header, importers, packages, snapshots };
}

/** "tar@8.1.4(peer@1.0.0)" -> "tar@8.1.4", the key in `packages`. */
function packageKey(snapshotKey: string): string {
	return snapshotKey.replace(/\(.*$/, '');
}

/**
 * The snapshot keys of every package that a project resolves to, direct and
 * transitive.
 * @param options.dev Include devDependencies of the project.
 * @param options.links Also follow workspace links into the other projects'
 * runtime dependencies.
 */
export function resolvedTree(lockfile: Lockfile, project: string, options: { dev: boolean; links: boolean }): Set<string> {
	const seen = new Set<string>();
	const seenProjects = new Set<string>();

	const visitPackage = (name: string, version: string) => {
		const pending: [string, string][] = [[name, version]];
		for (let next = pending.pop(); next; next = pending.pop()) {
			const [name, version] = next;
			if (version.startsWith('link:')) {
				continue;
			}
			// The version of an aliased dependency ("npm:other@1.0.0") is the whole key.
			const key = [`${name}@${version}`, version].find(key => lockfile.snapshots.has(key));
			if (!key) {
				throw new Error(`pnpm-lock.yaml has no snapshot for ${name}@${version}`);
			}
			if (!seen.has(key)) {
				seen.add(key);
				pending.push(...lockfile.snapshots.get(key)!.dependencies);
			}
		}
	};

	const visitProject = (project: string, dev: boolean) => {
		if (seenProjects.has(project)) {
			return;
		}
		seenProjects.add(project);
		const importer = lockfile.importers.get(project);
		if (!importer) {
			throw new Error(`pnpm-lock.yaml has no project ${project}`);
		}
		for (const [name, dependency] of importer.dependencies) {
			if (dependency.dev && !dev) {
				continue;
			}
			if (dependency.version.startsWith('link:')) {
				const target = posix.join(project, dependency.version.slice('link:'.length));
				if (options.links && lockfile.importers.has(target)) {
					visitProject(target, false);
				}
			} else {
				visitPackage(name, dependency.version);
			}
		}
	};

	visitProject(project, options.dev);
	return seen;
}

/** The "name@version" of each runtime package that a project ships. */
export function runtimePackages(lockfile: Lockfile, project: string): Set<string> {
	return new Set([...resolvedTree(lockfile, project, { dev: false, links: true })].map(packageKey));
}

/** Everything the lockfile says about one project, by package. */
function describeProject(lockfile: Lockfile, project: string): Map<string, string> {
	const description = new Map([['(project entry)', lockfile.importers.get(project)!.text]]);
	for (const key of resolvedTree(lockfile, project, { dev: true, links: false })) {
		description.set(key, `${lockfile.snapshots.get(key)!.text}\n${lockfile.packages.get(packageKey(key))}`);
	}
	return description;
}

/**
 * Compare two lockfiles. Every project that is not in `owned` must resolve to
 * exactly the same packages, dev dependencies included. pnpm keeps one copy of
 * the resolution of a transitive package for all projects, so an update that is
 * limited to some projects with --filter can still move the others.
 */
export function compareLockfiles(before: Lockfile, after: Lockfile, owned: ReadonlySet<string>): LockfileChanges {
	const frozen: LockfileChanges['frozen'] = [];
	const changedOwned: string[] = [];
	const direct: string[] = [];
	if (before.header !== after.header) {
		frozen.push({ project: '(workspace settings)', packages: [] });
	}
	for (const project of new Set([...before.importers.keys(), ...after.importers.keys()])) {
		const oldImporter = before.importers.get(project);
		const newImporter = after.importers.get(project);
		if (!oldImporter || !newImporter) {
			frozen.push({ project, packages: [] });
			continue;
		}
		const oldDescription = describeProject(before, project);
		const newDescription = describeProject(after, project);
		const packages = [...new Set([...oldDescription.keys(), ...newDescription.keys()])]
			.filter(key => oldDescription.get(key) !== newDescription.get(key));
		if (packages.length === 0) {
			continue;
		}
		if (owned.has(project)) {
			changedOwned.push(project);
			for (const [name, { version }] of newImporter.dependencies) {
				const oldVersion = oldImporter.dependencies.get(name)?.version;
				if (oldVersion && packageKey(oldVersion) !== packageKey(version)) {
					direct.push(`${project}: ${name} ${packageKey(oldVersion)} -> ${packageKey(version)}`);
				}
			}
		} else {
			frozen.push({ project, packages });
		}
	}
	return { frozen, owned: changedOwned, direct };
}

/**
 * The text of a lockfile with one project, as if it were the only project of
 * its own install root. Snyk reads a project without its workspace this way.
 */
export function extractProject(text: string, project: string): string {
	const sections = splitSections(text);
	const lines = splitBlock(sections.get('importers')?.slice(1) ?? [], 2).get(project);
	if (!lines) {
		throw new Error(`pnpm-lock.yaml has no project ${project}`);
	}
	sections.set('importers', ['importers:', lines.length > 1 ? '  .:' : '  .: {}', ...lines.slice(1)]);
	return [...sections.values()].map(section => section.join('\n')).join('\n\n') + '\n';
}
