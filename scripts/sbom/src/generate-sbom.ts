/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { writeFileSync } from 'fs';
import { resolve as resolvePath } from 'path';
import { BOM, Component, Dependency } from './types';
import { getProjects } from './projects';
import {
	createEmptyBom,
	checkForSnyk,
	checkForCargoCyclonedx,
	getPositronVersion,
	findRootComponent,
	mapWithLimit
} from './utils';
import { generateNpmSbom, generateRustSbom } from './generators';
import { getBinaryDependencyProjects } from './binary-dependencies';
import { getBootstrapExtensions } from './bootstrap-extensions';
import { addPackagesFromLock, checkCoverage, isComplete } from './coverage';
import { getVendoredComponents } from './vendored-components';

// Each npm project is one request to the Snyk API.
const MAX_PARALLEL_PROJECTS = 4;

async function main() {
	console.log('=== Positron SBOM Generator ===\n');

	// Check for required tools
	console.log('Checking for required tools...');
	try {
		await checkForSnyk();
		console.log('[OK] Snyk CLI found');
	} catch (error) {
		console.error(`[ERROR] ${error}`);
		process.exit(1);
	}

	try {
		await checkForCargoCyclonedx();
		console.log('[OK] cargo-cyclonedx found');
	} catch (error) {
		console.error(`[ERROR] ${error}`);
		process.exit(1);
	}

	console.log('');

	// Create the root BOM
	const completeBom = createEmptyBom();
	const version = getPositronVersion();

	console.log(`Positron version: ${version}\n`);

	// Add binary dependencies that should be scanned from source
	const binaryProjects = getBinaryDependencyProjects();

	// Add bootstrap extensions from product.json
	const bootstrapProjects = getBootstrapExtensions();

	const repoProjects = [...getProjects(), ...binaryProjects];
	const allProjects = [...repoProjects, ...bootstrapProjects];

	console.log(`Generating SBOMs for ${allProjects.length} projects...\n`);
	if (binaryProjects.length > 0) {
		console.log(`  (includes ${binaryProjects.length} binary dependencies scanned from source)`);
	}
	if (bootstrapProjects.length > 0) {
		console.log(`  (includes ${bootstrapProjects.length} bootstrap extensions from product.json)`);
	}
	console.log('');

	const projectBoms: BOM[] = await mapWithLimit(allProjects, MAX_PARALLEL_PROJECTS, (project) => {
		if (project.type === 'npm') {
			return generateNpmSbom(project);
		} else if (project.type === 'rust') {
			return generateRustSbom(project);
		} else {
			console.error(`Unknown project type: ${project.type}`);
			return Promise.resolve(createEmptyBom());
		}
	});

	console.log('\n=== Packages that the scanner left out ===\n');
	const filledFromLock: Record<string, string[]> = {};
	repoProjects.forEach((project, index) => {
		const added = addPackagesFromLock(project, projectBoms[index]);
		if (added.length > 0) {
			filledFromLock[project.name] = added;
			console.log(`[LOCK] ${project.name}: added ${added.length} packages from its lock file: ${added.join(', ')}`);
		}
	});

	console.log('\n=== Merging SBOMs ===\n');

	// Create root dependency node
	const rootDependency: Required<Dependency> = {
		ref: completeBom.metadata.component['bom-ref'],
		dependsOn: []
	};
	completeBom.dependencies.push(rootDependency);

	// Merge each project BOM into the complete BOM
	let depIndex = 1;

	for (let i = 0; i < projectBoms.length; i++) {
		const bom = projectBoms[i];
		const project = allProjects[i];

		console.log(`Merging: ${project.name}`);

		// Find the root component for this project
		const rootComponent = findRootComponent(bom, project.name);
		if (!rootComponent) {
			console.warn(`  [WARN] No root component found for ${project.name}, skipping`);
			continue;
		}

		const bomRef = `${depIndex}-${rootComponent['bom-ref']}`;

		// Add to root dependencies
		rootDependency.dependsOn.push(bomRef);

		// Add project as a component
		const projectComponent: Component = {
			...rootComponent,
			'bom-ref': bomRef,
			name: project.name,
			type: 'application'
		};

		completeBom.components.unshift(projectComponent);

		// Add all components from this project
		if (bom.components?.length) {
			for (const component of bom.components) {
				completeBom.components.push({
					...component,
					'bom-ref': `${depIndex}-${component['bom-ref']}`
				});
			}
			console.log(`  Added ${bom.components.length} components`);
		}

		// Add all dependencies from this project
		if (bom.dependencies?.length) {
			for (const dep of bom.dependencies) {
				const newDep: Dependency = {
					ref: `${depIndex}-${dep.ref}`,
					dependsOn: dep.dependsOn?.map(d => `${depIndex}-${d}`) || []
				};
				completeBom.dependencies.push(newDep);
			}
			console.log(`  Added ${bom.dependencies.length} dependencies`);
		}

		depIndex++;
	}

	const vendored = getVendoredComponents();
	for (const component of vendored.components) {
		completeBom.components.push(component);
		rootDependency.dependsOn.push(component['bom-ref']);
	}
	console.log(`Added ${vendored.components.length} components that install scripts download`);

	// Write the complete SBOM to disk
	const outputPath = resolvePath(__dirname, '../SBOM.json');
	writeFileSync(outputPath, JSON.stringify(completeBom, null, 2));

	// Bootstrap extensions are not checked: they are clones of other repositories,
	// and an extension with no dependencies looks the same as one that failed.
	const coverage = checkCoverage(repoProjects, projectBoms.slice(0, repoProjects.length));
	coverage.filledFromLock = filledFromLock;
	coverage.failedProjects.push(...vendored.missing.map(name => `Downloaded component: ${name}`));
	const coveragePath = resolvePath(__dirname, '../SBOM-coverage.json');
	writeFileSync(coveragePath, JSON.stringify(coverage, null, 2));

	console.log('\n=== Coverage Check ===\n');
	if (isComplete(coverage)) {
		console.log(`[OK] The SBOM has each production package of the ${repoProjects.length} projects in this repository`);
		const filled = Object.values(filledFromLock).reduce((count, names) => count + names.length, 0);
		if (filled > 0) {
			console.log(`     ${filled} of them came from a lock file, not from the scanner (see filledFromLock in the report)`);
		}
	} else {
		for (const name of coverage.failedProjects) {
			console.error(`[INCOMPLETE] Not in the SBOM: ${name}`);
		}
		for (const [name, missing] of Object.entries(coverage.uncoveredPackages)) {
			console.error(`[INCOMPLETE] ${name}: ${missing.length} packages of its lock file are not in the SBOM: ${missing.slice(0, 20).join(', ')}`);
		}
		console.error(`Detail: ${coveragePath}`);
	}

	console.log('\n=== SBOM Generation Complete ===\n');
	console.log(`Output: ${outputPath}`);
	console.log(`Total components: ${completeBom.components.length}`);
	console.log(`Total dependencies: ${completeBom.dependencies.length}`);
	console.log('');
}

main().catch((error) => {
	console.error('Fatal error:', error);
	process.exit(1);
});
