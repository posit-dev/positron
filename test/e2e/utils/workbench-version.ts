/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { runDockerCommand } from '../fixtures/test-setup/docker-utils';
import { CalendarVersion } from './calendar-version';

/**
 * Represents a Workbench version in YYYY.MM.PATCH format
 */
export class WorkbenchVersion extends CalendarVersion {
	/**
	 * Parse a version string in format "YYYY.MM.PATCH+BUILD.TYPE"
	 * Example: "2026.05.0+218.pro2" -> WorkbenchVersion(2026, 5, 0)
	 */
	static override parse(versionString: string): WorkbenchVersion {
		const { year, month, patch } = CalendarVersion.parse(versionString);
		return new WorkbenchVersion(year, month, patch);
	}

	/**
	 * Fetch the Workbench version from the Docker container
	 */
	static async fetchFromContainer(containerName: string = 'test'): Promise<WorkbenchVersion> {
		const result = await runDockerCommand(
			`docker exec ${containerName} rstudio-server version`,
			'Get Workbench version'
		);

		return WorkbenchVersion.fromVersionOutput(result.stdout);
	}

	/**
	 * Parse the output of `rstudio-server version`, like
	 * "2026.05.0+218.pro2 Workbench (Golden Wattle) for Ubuntu Jammy" or
	 * "2026.06.0-daily+90.pro5 Workbench (Blue Plumbago) for Ubuntu Jammy"
	 */
	static fromVersionOutput(output: string): WorkbenchVersion {
		const firstLine = output.trim().split('\n')[0];
		const versionMatch = firstLine.match(/^(\d+\.\d+\.\d+)/);

		if (!versionMatch) {
			throw new Error(`Could not parse version from: ${firstLine}`);
		}

		return WorkbenchVersion.parse(versionMatch[1]);
	}
}
