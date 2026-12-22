/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Run with: node --test scripts/dependency-audit-lockfile.test.mts

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareLockfiles, extractProject, parseLockfile, runtimePackages } from './dependency-audit-lockfile.mts';

const OWNED = new Set(['extensions/ours']);

// Indented with tabs for the hygiene check; YAML needs spaces. "ours" and
// "upstream" both reach shared@1.0.0 through middle@1.0.0.
const LOCKFILE = `---
lockfileVersion: '9.0'

importers:

	.:
		packageManagerDependencies:
			pnpm:
				specifier: 12.16.0
				version: 12.16.0

packages:

	pnpm@12.16.0:
		resolution: {integrity: sha512-pnpm}

snapshots:

	pnpm@12.16.0: {}
---
lockfileVersion: '9.0'

overrides:
	a>b: ^1.0.0

importers:

	extensions/linked:
		dependencies:
			via-link:
				specifier: ^1.0.0
				version: 1.0.0

	extensions/ours:
		dependencies:
			'@scope/direct':
				specifier: ^1.0.0
				version: 1.0.0(middle@1.0.0)
			linked:
				specifier: workspace:*
				version: link:../linked
			middle:
				specifier: ^1.0.0
				version: 1.0.0
		devDependencies:
			only-dev:
				specifier: ^1.0.0
				version: 1.0.0

	extensions/no-dependencies: {}

	extensions/upstream:
		devDependencies:
			middle:
				specifier: ^1.0.0
				version: 1.0.0

packages:

	'@scope/direct@1.0.0':
		resolution: {integrity: sha512-direct}

	middle@1.0.0:
		resolution: {integrity: sha512-middle}

	only-dev@1.0.0:
		resolution: {integrity: sha512-dev}

	real-name@2.0.0:
		resolution: {integrity: sha512-real}

	shared@1.0.0:
		resolution: {integrity: sha512-shared}

	via-link@1.0.0:
		resolution: {integrity: sha512-link}

snapshots:

	'@scope/direct@1.0.0(middle@1.0.0)':
		dependencies:
			alias: real-name@2.0.0
			middle: 1.0.0

	middle@1.0.0:
		dependencies:
			shared: 1.0.0

	only-dev@1.0.0: {}

	real-name@2.0.0: {}

	shared@1.0.0: {}

	via-link@1.0.0: {}
`.replaceAll('\t', '  ');

/** Compare LOCKFILE with an edited copy of it. */
function compareAfter(...edits: [from: string, to: string][]) {
	const after = edits.reduce((text, [from, to]) => {
		assert.ok(text.includes(from), `the fixture has no ${from}`);
		return text.replaceAll(from, to);
	}, LOCKFILE);
	return compareLockfiles(parseLockfile(LOCKFILE), parseLockfile(after), OWNED);
}

test('runtimePackages follows peers, aliases and workspace links, and skips dev dependencies', () => {
	assert.deepEqual([...runtimePackages(parseLockfile(LOCKFILE), 'extensions/ours')].sort(), [
		'@scope/direct@1.0.0', 'middle@1.0.0', 'real-name@2.0.0', 'shared@1.0.0', 'via-link@1.0.0',
	]);
});

test('an update that only an owned project uses changes no frozen project', () => {
	assert.deepEqual(compareAfter(
		['@scope/direct@1.0.0', '@scope/direct@1.1.0'],
		['version: 1.0.0(middle@1.0.0)', 'version: 1.1.0(middle@1.0.0)'],
	), { frozen: [], owned: ['extensions/ours'], direct: ['extensions/ours: @scope/direct 1.0.0 -> 1.1.0'] });
});

test('an update of a shared transitive package changes a frozen project', () => {
	assert.deepEqual(compareAfter(['shared@1.0.0', 'shared@1.0.1'], ['shared: 1.0.0', 'shared: 1.0.1']), {
		frozen: [{ project: 'extensions/upstream', packages: ['middle@1.0.0', 'shared@1.0.0', 'shared@1.0.1'] }],
		owned: ['extensions/ours'],
		direct: [],
	});
});

test('a new integrity hash for the same version changes a frozen project', () => {
	assert.deepEqual(compareAfter(['sha512-shared', 'sha512-other']).frozen,
		[{ project: 'extensions/upstream', packages: ['shared@1.0.0'] }]);
});

test('a change of the workspace settings is reported', () => {
	assert.deepEqual(compareAfter(['a>b: ^1.0.0', 'a>b: ^2.0.0']).frozen, [{ project: '(workspace settings)', packages: [] }]);
});

test('an unchanged lockfile reports no changes', () => {
	assert.deepEqual(compareAfter(), { frozen: [], owned: [], direct: [] });
});

test('a missing frozen project is reported', () => {
	assert.deepEqual(compareAfter(['extensions/upstream:', 'extensions/renamed:']).frozen.map(change => change.project),
		['extensions/upstream', 'extensions/renamed']);
});

test('extractProject makes the project the root of the lockfile', () => {
	const extracted = parseLockfile(extractProject(LOCKFILE, 'extensions/upstream'));
	assert.deepEqual([[...extracted.importers.keys()], [...extracted.importers.get('.')!.dependencies.keys()]], [['.'], ['middle']]);
	assert.match(extractProject(LOCKFILE, 'extensions/no-dependencies'), /^  \.: \{\}$/m);
});

test('a layout that the reader does not know is an error', () => {
	const parse = (from: string, to: string) => () => runtimePackages(parseLockfile(LOCKFILE.replaceAll(from, to)), 'extensions/ours');
	assert.throws(parse('lockfileVersion: \'9.0\'', 'lockfileVersion: \'10.0\''), /Unsupported pnpm-lock.yaml version: 10.0/);
	assert.throws(parse('  shared@1.0.0: {}', ''), /no snapshot for shared@1.0.0/);
	assert.throws(parse('  only-dev@1.0.0: {}', '  ? only-dev@1.0.0'), /Unexpected line/);
});
