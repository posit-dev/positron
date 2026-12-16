/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { getPositronVersion } from '../infra/test-runner/positron-version';
import { CalendarVersion } from './calendar-version';

/**
 * Whether the Positron under test is a release older than `version` ("YYYY.MM" or "YYYY.MM.PATCH").
 *
 * For tests of something an older Positron doesn't have, when a suite runs against an
 * installed older release (`BUILD`) to check that a newer extension still works there:
 *
 *     // Edit review in the editor first shipped in 2026.12 (#17329).
 *     test.skip(positronOlderThan('2026.12'), 'Needs Positron 2026.12 or later');
 *
 * Without `BUILD` the tests run the checkout's own build, which is never older than what
 * the tests were written for, so this is false. It is also false when the build's version
 * can't be read: the test then runs and fails visibly, where a skip would hide it.
 *
 * Skip only for a capability the older release lacks. A flow that exists in both but looks
 * different belongs in the page object, chosen by what the app shows.
 */
export function positronOlderThan(version: string, build = process.env.BUILD): boolean {
	if (!build) {
		return false;
	}
	const underTest = getPositronVersion(build)?.positronVersion;
	if (underTest === undefined) {
		return false;
	}
	let installed: CalendarVersion;
	try {
		installed = CalendarVersion.parse(underTest);
	} catch {
		return false;
	}
	return installed.isLessThan(version);
}
