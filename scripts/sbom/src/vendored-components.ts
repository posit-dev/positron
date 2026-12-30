/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync } from 'fs';
import { resolve as resolvePath } from 'path';
import { Component } from './types';
import { getRepoRoot } from './utils';

function readPackageJson(extension: string) {
	return JSON.parse(readFileSync(resolvePath(getRepoRoot(), 'extensions', extension, 'package.json'), 'utf-8'));
}

export interface VendoredComponents {
	components: Component[];
	/** Components whose version is no longer where this file reads it. */
	missing: string[];
}

/**
 * Components that an install script downloads into an extension. No lock file
 * lists them as a production package, so no scanner finds them. Each version
 * comes from the same place that the install script reads.
 */
export function getVendoredComponents(): VendoredComponents {
	const components: Component[] = [];
	const missing: string[] = [];

	// extensions/positron-duckdb/scripts/install-excel-extension.ts
	const excelVersion: string | undefined = readPackageJson('positron-duckdb').positron?.binaryDependencies?.duckdbExcelExtension;
	if (excelVersion) {
		components.push({
			'bom-ref': `vendored-duckdb-excel-extension@${excelVersion}`,
			type: 'library',
			name: 'duckdb-excel-extension',
			version: excelVersion,
			description: 'DuckDB excel extension (native), downloaded into extensions/positron-duckdb/resources',
			externalReferences: [{ type: 'distribution', url: `https://extensions.duckdb.org/${excelVersion}/` }]
		});
	} else {
		missing.push('duckdb-excel-extension');
	}

	return { components, missing };
}
