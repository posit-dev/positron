/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync, readFileSync } from 'fs';
import { resolve as resolvePath } from 'path';
import { BOM, Project } from './types';
import { getRepoRoot } from './utils';

interface LockEntry {
	name?: string;
	version?: string;
	dev?: boolean;
	devOptional?: boolean;
	optional?: boolean;
	peer?: boolean;
	link?: boolean;
	inBundle?: boolean;
	extraneous?: boolean;
}

/**
 * What the SBOM does not have. An empty report means that the SBOM is complete
 * as far as this check can see.
 */
export interface CoverageReport {
	/** Projects that gave no SBOM at all. */
	failedProjects: string[];
	/** For each project, the `name@version` of each production package that its SBOM does not have. */
	uncoveredPackages: Record<string, string[]>;
}

const NODE_MODULES = 'node_modules/';

/**
 * The production packages in the package-lock.json of a project, as `name@version`.
 * Optional and peer packages are left out, because not every install has them.
 */
function productionPackages(project: Project): string[] | undefined {
	const lockPath = resolvePath(getRepoRoot(), project.path, 'package-lock.json');
	if (!existsSync(lockPath)) {
		return undefined;
	}
	const packages: Record<string, LockEntry> = JSON.parse(readFileSync(lockPath, 'utf-8')).packages ?? {};
	const wanted = new Set<string>();
	for (const [key, entry] of Object.entries(packages)) {
		const at = key.lastIndexOf(NODE_MODULES);
		if (at === -1 || !entry.version) {
			continue;
		}
		if (entry.dev || entry.devOptional || entry.optional || entry.peer || entry.link || entry.inBundle || entry.extraneous) {
			continue;
		}
		wanted.add(`${entry.name ?? key.slice(at + NODE_MODULES.length)}@${entry.version}`);
	}
	return [...wanted].sort();
}

/**
 * Compares the SBOM of each project with the lock file of the project.
 * `boms` has one entry for each project, in the same order.
 */
export function checkCoverage(projects: Project[], boms: BOM[]): CoverageReport {
	const report: CoverageReport = { failedProjects: [], uncoveredPackages: {} };
	projects.forEach((project, index) => {
		const components = boms[index].components ?? [];
		if (project.type !== 'npm') {
			if (components.length === 0) {
				report.failedProjects.push(project.name);
			}
			return;
		}
		const wanted = productionPackages(project);
		if (!wanted) {
			// No lock file to compare with (a cloned bootstrap extension can have none).
			return;
		}
		const present = new Set(components.map(component => `${component.name}@${component.version}`));
		const missing = wanted.filter(item => !present.has(item));
		if (missing.length > 0 && missing.length === wanted.length) {
			report.failedProjects.push(project.name);
		} else if (missing.length > 0) {
			report.uncoveredPackages[project.name] = missing;
		}
	});
	return report;
}

export function isComplete(report: CoverageReport): boolean {
	return report.failedProjects.length === 0 && Object.keys(report.uncoveredPackages).length === 0;
}
