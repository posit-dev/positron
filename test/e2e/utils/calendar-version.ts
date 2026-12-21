/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * A version in YYYY.MM.PATCH format, as Positron and Workbench releases are numbered.
 */
export class CalendarVersion {
	constructor(
		public readonly year: number,
		public readonly month: number,
		public readonly patch: number
	) { }

	/**
	 * Parse a version string in format "YYYY.MM.PATCH", ignoring anything after a "+".
	 * A missing patch means 0, so "2026.04" is 2026.04.0.
	 * Example: "2026.05.0+218.pro2" -> CalendarVersion(2026, 5, 0)
	 */
	static parse(versionString: string): CalendarVersion {
		// Extract just the version part before the + sign
		const versionPart = versionString.split('+')[0].trim();
		const parts = versionPart.split('.');

		if (parts.length < 2) {
			throw new Error(`Invalid version format: ${versionString}. Expected format: YYYY.MM.PATCH`);
		}

		const year = parseInt(parts[0], 10);
		const month = parseInt(parts[1], 10);
		const patch = parts.length >= 3 ? parseInt(parts[2], 10) : 0;

		if (isNaN(year) || isNaN(month) || isNaN(patch)) {
			throw new Error(`Invalid version numbers in: ${versionString}`);
		}

		return new CalendarVersion(year, month, patch);
	}

	/**
	 * Check if this version is greater than another version
	 */
	isGreaterThan(other: CalendarVersion | string): boolean {
		const otherVersion = typeof other === 'string' ? CalendarVersion.parse(other) : other;

		if (this.year !== otherVersion.year) {
			return this.year > otherVersion.year;
		}
		if (this.month !== otherVersion.month) {
			return this.month > otherVersion.month;
		}
		return this.patch > otherVersion.patch;
	}

	/**
	 * Check if this version is greater than or equal to another version
	 */
	isGreaterThanOrEqualTo(other: CalendarVersion | string): boolean {
		return this.equals(other) || this.isGreaterThan(other);
	}

	/**
	 * Check if this version is less than another version
	 */
	isLessThan(other: CalendarVersion | string): boolean {
		return !this.isGreaterThanOrEqualTo(other);
	}

	/**
	 * Check if this version is less than or equal to another version
	 */
	isLessThanOrEqualTo(other: CalendarVersion | string): boolean {
		return this.equals(other) || this.isLessThan(other);
	}

	/**
	 * Check if this version equals another version
	 */
	equals(other: CalendarVersion | string): boolean {
		const otherVersion = typeof other === 'string' ? CalendarVersion.parse(other) : other;
		return this.year === otherVersion.year &&
			this.month === otherVersion.month &&
			this.patch === otherVersion.patch;
	}

	/**
	 * Return string representation in YYYY.MM.PATCH format
	 */
	toString(): string {
		return `${this.year}.${this.month.toString().padStart(2, '0')}.${this.patch}`;
	}
}
