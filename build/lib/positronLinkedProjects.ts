/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import fs from 'fs';
import path from 'path';
import asar from 'asar';
import type { IProductionDependency } from './dependencies.ts';
import { getImporterId, readLockfileImporter } from './pnpmLock.ts';

/**
 * Packaging of the workspace projects that the product depends on (the ai-lib packages).
 *
 * `pnpm-lock.yaml` records them as `link:` dependencies, which the upstream walk of the production
 * dependencies in dependencies.ts skips, because upstream has none. Without them, the AI provider
 * catalog fails to load in desktop builds (posit-dev/positron#17983).
 */

interface IPackagedDependency extends IProductionDependency {
	/**
	 * Whether this is a project of the workspace. Its `source` is a checkout, whose `node_modules`
	 * also has its dev dependencies.
	 */
	readonly isLinkedProject?: boolean;
}

/**
 * Adds the projects that `folder` links to, directly or through another linked project, and their
 * production dependencies to `dependencies`, the production dependencies of `folder`.
 *
 * Each project ships at `node_modules/<name>`, and the dependencies nested in it move with it.
 *
 * @param installRoot The folder of the `pnpm-lock.yaml` that has `folder` and the projects.
 * @param getDependencies Returns the production dependencies of a project, without linked projects.
 */
export function addLinkedProjects(dependencies: IProductionDependency[], folder: string, installRoot: string, getDependencies: (project: string) => IProductionDependency[]): void {
	const nodeModules = path.join(folder, 'node_modules');
	const lockfile = fs.readFileSync(path.join(installRoot, 'pnpm-lock.yaml'), 'utf8');

	// The folder where each project ships, by the folder of its checkout.
	const projects = new Map<string, string>();
	const collectProjects = (from: string) => {
		const importer = readLockfileImporter(lockfile, getImporterId(installRoot, from));
		for (const [name, { version }] of Object.entries({ ...importer?.dependencies, ...importer?.optionalDependencies })) {
			if (version.startsWith('link:')) {
				const project = path.join(from, version.substring('link:'.length));
				if (!projects.has(project)) {
					projects.set(project, path.join(nodeModules, name));
					collectProjects(project);
				}
			}
		}
	};
	collectProjects(folder);

	const folders = new Set(dependencies.map(dependency => dependency.folder));
	const add = (dependency: IPackagedDependency) => {
		if (!folders.has(dependency.folder)) {
			folders.add(dependency.folder);
			dependencies.push(dependency);
		}
	};
	for (const [project, packagedFolder] of projects) {
		add({ folder: packagedFolder, source: project, isLinkedProject: true });
		for (const dependency of getDependencies(project)) {
			const isNested = dependency.folder.startsWith(`${project}${path.sep}`);
			const dependencyFolder = isNested ? path.join(packagedFolder, path.relative(project, dependency.folder)) : dependency.folder;
			if (!dependencyFolder.startsWith(`${nodeModules}${path.sep}`)) {
				throw new Error(`Cannot package ${project}, which ${folder} links to: its dependency ${dependency.folder} is not in ${nodeModules}.`);
			}
			add({ folder: dependencyFolder, source: dependency.source });
		}
	}
}

/**
 * Returns the `node_modules` folders of the linked projects in `dependencies`. The files in them must
 * not ship with the project: they include its dev dependencies, and the production dependencies are
 * separate entries of `dependencies`.
 */
export function getLinkedProjectNodeModules(dependencies: readonly IPackagedDependency[]): string[] {
	return dependencies
		.filter(dependency => dependency.isLinkedProject)
		.map(project => path.join(project.source, 'node_modules'));
}

/**
 * Fails the build when a project that the `package.json` in `folder` links to (`workspace:`) is not in
 * the packaged app's `node_modules.asar`. The app still starts without them, so nothing else notices.
 */
export function checkPackagedProjects(folder: string, asarFile: string): void {
	const { dependencies }: { dependencies: Record<string, string> } = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));
	const files = new Set(asar.listPackage(asarFile).map(file => file.replaceAll('\\', '/')));
	const missing = Object.keys(dependencies).filter(name => dependencies[name].startsWith('workspace:') && !files.has(`/${name}/package.json`));
	if (missing.length > 0) {
		throw new Error(`${asarFile} is missing ${missing.join(', ')}. See build/lib/positronLinkedProjects.ts and posit-dev/positron#17983.`);
	}
}
