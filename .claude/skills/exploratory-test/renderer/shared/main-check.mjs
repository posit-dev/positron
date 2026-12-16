/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// A finding's Origin, from its replay on a build of main: inherited when users
// on main can hit it, introduced when they cannot, and no label, with the
// reason, when the replay does not settle it. Nothing guessed from the diff
// fills the label.

/**
 * Whether `mainTries` on main are enough to say a finding does not happen
 * there: as many as the PR build took, and twice as many when the PR build
 * saw it in under half its tries.
 */
export function enoughTries(pr, mainTries) {
	if (!(pr?.m >= 1)) {
		return false;
	}
	const needed = pr.n / pr.m < 0.5 ? 2 * pr.m : pr.m;
	return mainTries >= needed;
}

/** The rules a label can name in `rule`: each one is only as good as the explorer's `same` on a main failure. */
export const ORIGIN_RULES = ['same failure despite drift', 'clean tries'];

const none = (reason, detail = '') => ({ origin: '', reason, detail });
const label = (origin, rule = '') => ({ origin, reason: '', detail: '', ...(rule ? { rule } : {}) });

/**
 * A finding's Origin from its `main` field: `{ origin, reason, detail, rule }`, with
 * `origin` '' and a `reason` when the replay does not settle it. `rule` names
 * the rule a label rests on, only when it is one of ORIGIN_RULES, so the
 * labels those newer rules give can be checked by hand. `drift` says
 * whether the files of the fix differ between the main build and the base:
 * 'none', 'drift', or 'unchecked' when there were no files to compare. An
 * unchecked drift leaves Inherited standing, since main showed the bug, but
 * not Introduced, since main may have fixed it after the base. `newCode` says
 * every file of the fix is new in the change, so a replay that could not run
 * on main could not have: the finding is Introduced. `testTools` says every
 * file of the fix is in the test tools, which the replay runs from the change
 * on main's build too, so a replay cannot tell whether the bug is new.
 */
export function originFromMain({ main, reproduced, drift, hasMainBuild, newCode = false, testTools = false }) {
	if (!hasMainBuild) {
		return none('no main build');
	}
	if (!main) {
		return none('not replayed');
	}
	// The ID is new in the change, so what main did since does not matter.
	if (main.missing?.length) {
		return label('introduced');
	}
	if (main.couldNotRun || !main.steps?.length) {
		// Main cannot run what the change added: the code the fix is in is new.
		return newCode ? label('introduced') : none('could not run', main.couldNotRun ?? '');
	}
	if (testTools) {
		return newCode ? label('introduced') : none('test tools');
	}
	// Failing on main counts only when it fails the same way; a different failure may be a different bug.
	// Main showing the bug settles it whatever changed since the base, so this comes before drift.
	const failed = main.steps.filter(s => s.n > 0);
	if (failed.some(s => s.same !== false)) {
		return label('inherited', drift === true || drift === 'drift' ? 'same failure despite drift' : '');
	}
	if (drift === true || drift === 'drift') {
		return none('drift');
	}
	// The tries with no failure: a different failure on some tries (a race at startup) leaves the rest as clean passes.
	const tries = Math.min(...main.steps.map(s => s.m - s.n));
	if (failed.length && !enoughTries(reproduced, tries)) {
		return none('fails differently');
	}
	if (!enoughTries(reproduced, tries)) {
		return none('too few tries', `not seen in ${tries} tries on main`);
	}
	return drift === 'unchecked' ? none('drift unchecked') : label('introduced', failed.length ? 'clean tries' : '');
}

/** The main counts as the page shows them: `step 5 0/2, step 9 2/2`. */
export function formatCounts(main) {
	return [...(main?.steps ?? [])].sort((a, b) => a.step - b.step).map(s => `step ${s.step} ${s.n}/${s.m}`).join(', ');
}

/**
 * Milliseconds the explorer spent on main replays: each run of consecutive
 * action log lines from a `-main` session, first line to last.
 */
export function mainReplayMs(actionsLog) {
	let total = 0;
	let first = null;
	let last = null;
	const close = () => {
		if (first !== null) {
			total += last - first;
		}
		first = last = null;
	};
	for (const line of String(actionsLog ?? '').split('\n')) {
		const m = /^(\S+) \S+ -s=(\S+?):/.exec(line);
		if (!m) {
			continue;
		}
		if (!m[2].endsWith('-main')) {
			close();
			continue;
		}
		const at = Date.parse(m[1]);
		first ??= at;
		last = at;
	}
	close();
	return total;
}
