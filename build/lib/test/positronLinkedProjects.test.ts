/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import asar from 'asar';
import { suite, test } from 'node:test';
import { Readable } from 'stream';
import VinylFile from 'vinyl';
import { collectStream } from './collectStream.ts';
import { getProductionDependencies, toPackagedLayout, type IProductionDependency } from '../dependencies.ts';
import { addLinkedProjects, checkPackagedProjects } from '../positronLinkedProjects.ts';

suite('positronLinkedProjects', () => {

	// `app` links to `lib`, which links to `util`, as Positron links to the ai-lib packages.
	const lockfile = `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      c:
        specifier: 1.0.0
        version: 1.0.0
      lib:
        specifier: workspace:*
        version: link:packages/lib
  packages/lib:
    dependencies:
      c:
        specifier: 2.0.0
        version: 2.0.0
      util:
        specifier: '*'
        version: link:../util
    devDependencies:
      dev-project:
        specifier: workspace:*
        version: link:../dev-project
  packages/util:
    dependencies:
      c:
        specifier: 1.0.0
        version: 1.0.0
      d:
        specifier: 1.0.0
        version: 1.0.0
`;

	function createRoot(t: { after(fn: () => void): void }): string {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'positron-linked-projects-'));
		t.after(() => fs.rmSync(root, { recursive: true, force: true }));
		fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), lockfile);
		return root;
	}

	test('packages the ai-lib packages that the product links to', () => {
		const root = fs.realpathSync(path.join(import.meta.dirname, '..', '..', '..'));
		const { dependencies }: { dependencies: Record<string, string> } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
		const linked = Object.keys(dependencies).filter(name => dependencies[name].startsWith('workspace:'));
		assert.ok(linked.length > 0, 'The root package.json has no workspace dependencies');

		const packaged = new Set(getProductionDependencies(root).map(({ folder }) => folder));
		assert.deepStrictEqual(linked.filter(name => !packaged.has(path.join(root, 'node_modules', name))), []);
	});

	test('ships linked projects and their production dependencies in node_modules', async t => {
		const root = createRoot(t);
		const store = path.join(root, 'node_modules', '.pnpm');
		const lib = path.join(root, 'packages', 'lib');
		const util = path.join(root, 'packages', 'util');
		const c1 = { folder: path.join(root, 'node_modules', 'c'), source: path.join(store, 'c@1.0.0', 'node_modules', 'c') };
		// `lib` needs another version of `c` than the root, so its copy is nested in it.
		const c2 = { folder: path.join(lib, 'node_modules', 'c'), source: path.join(store, 'c@2.0.0', 'node_modules', 'c') };
		const d = { folder: path.join(root, 'node_modules', 'd'), source: path.join(store, 'd@1.0.0', 'node_modules', 'd') };
		const dependenciesByProject = new Map<string, IProductionDependency[]>([[lib, [c2]], [util, [c1, d]]]);

		const dependencies: IProductionDependency[] = [c1];
		addLinkedProjects(dependencies, root, root, project => dependenciesByProject.get(project)!);

		// The globs of the packaging also match the links in the `node_modules` of a project.
		const files = [
			...[c1, c2, d].map(({ source }) => path.join(source, 'index.js')),
			path.join(lib, 'index.js'),
			path.join(lib, 'node_modules', 'c', 'index.js'),
			path.join(lib, 'node_modules', 'dev', 'index.js'),
			path.join(util, 'index.js'),
		].map(file => new VinylFile({ base: root, path: file, contents: Buffer.from(path.relative(root, file).split(path.sep).join('/')) }));
		const packaged = await collectStream<VinylFile>(Readable.from(files).pipe(toPackagedLayout(dependencies)));

		assert.deepStrictEqual(packaged.map(file => [file.relative.split(path.sep).join('/'), file.contents!.toString()]).sort(), [
			['node_modules/c/index.js', 'node_modules/.pnpm/c@1.0.0/node_modules/c/index.js'],
			['node_modules/d/index.js', 'node_modules/.pnpm/d@1.0.0/node_modules/d/index.js'],
			['node_modules/lib/index.js', 'packages/lib/index.js'],
			['node_modules/lib/node_modules/c/index.js', 'node_modules/.pnpm/c@2.0.0/node_modules/c/index.js'],
			['node_modules/util/index.js', 'packages/util/index.js'],
		]);
	});

	test('fails when a dependency of a linked project would not ship in node_modules', t => {
		const root = createRoot(t);
		const outside = path.join(root, 'packages', 'node_modules', 'c');
		assert.throws(() => addLinkedProjects([], root, root, () => [{ folder: outside, source: outside }]), /Cannot package .*lib, which .* links to/);
	});

	test('fails when a linked project is not in the packaged app', async t => {
		const root = createRoot(t);
		fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { c: '1.0.0', lib: 'workspace:*', util: 'workspace:*' } }));
		const nodeModules = path.join(root, 'node_modules');
		const asarFile = path.join(root, 'node_modules.asar');
		const pack = async (name: string) => {
			fs.mkdirSync(path.join(nodeModules, name), { recursive: true });
			fs.writeFileSync(path.join(nodeModules, name, 'package.json'), '{}');
			await asar.createPackage(nodeModules, asarFile);
		};

		await pack('lib');
		assert.throws(() => checkPackagedProjects(root, asarFile), /is missing util\./);

		asar.uncache(asarFile);
		await pack('util');
		assert.doesNotThrow(() => checkPackagedProjects(root, asarFile));
	});
});
