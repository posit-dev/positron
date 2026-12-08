/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { groupLanes, isSummaryJob, laneName, type Job } from './lanes.ts';

let nextId = 1;
const job = (name: string, status: Job['status'], conclusion: string | null = null): Job => ({
	id: nextId++, name, status, conclusion, html_url: `https://example.test/job/${nextId}`,
});

test('laneName', () => {
	assert.deepStrictEqual([
		'unit / vscode', 'unit / vitest', 'ext-host / ext-host', 'ext-host / ext-host-logs-scan',
		'e2e / e2e-electron-ubuntu-1', 'e2e / e2e-electron-ubuntu-12', 'e2e / e2e-electron-ubuntu-scan-3',
		'e2e / e2e-electron-ubuntu', 'e2e / e2e-electron-ubuntu-publish', 'e2e / e2e-windows-2', 'resolve PR 17',
	].map(laneName), [
		'unit / vscode', 'unit / vitest', 'ext-host', 'ext-host',
		'e2e / e2e-electron-ubuntu', 'e2e / e2e-electron-ubuntu', 'e2e / e2e-electron-ubuntu',
		'e2e / e2e-electron-ubuntu', 'e2e / e2e-electron-ubuntu', 'e2e / e2e-windows', null,
	]);
});

test('groupLanes rolls shards into one lane', () => {
	const lanes = groupLanes([
		job('e2e / e2e-electron-ubuntu-2', 'completed', 'success'),
		job('e2e / e2e-electron-ubuntu-1', 'completed', 'success'),
		job('e2e / e2e-electron-ubuntu-publish', 'completed', 'success'),
		job('unit / vscode', 'completed', 'success'),
	]);
	assert.deepStrictEqual(lanes.map(l => [l.name, l.jobs.length, l.state]), [
		['e2e / e2e-electron-ubuntu', 2, 'success'],
		['unit / vscode', 1, 'success'],
	]);
});

test('lane in progress while a shard runs', () => {
	const [lane] = groupLanes([
		job('e2e / e2e-windows-1', 'completed', 'failure'),
		job('e2e / e2e-windows-2', 'in_progress'),
	]);
	assert.equal(lane.state, 'in_progress');
});

test('failure wins over cancelled', () => {
	const [lane] = groupLanes([
		job('e2e / e2e-windows-1', 'completed', 'cancelled'),
		job('e2e / e2e-windows-2', 'completed', 'timed_out'),
	]);
	assert.equal(lane.state, 'failure');
});

test('cancelled lane', () => {
	const [lane] = groupLanes([
		job('e2e / e2e-windows-1', 'completed', 'success'),
		job('e2e / e2e-windows-2', 'completed', 'cancelled'),
	]);
	assert.equal(lane.state, 'cancelled');
});

test('all-skipped lane is left out', () => {
	assert.deepStrictEqual(groupLanes([
		job('unit / vitest', 'completed', 'skipped'),
		job('ext-host / ext-host', 'completed', 'success'),
	]).map(l => l.name), ['ext-host']);
});

test('skipped jobs inside a run lane do not fail it', () => {
	const [lane] = groupLanes([
		job('e2e / e2e-electron-ubuntu-1', 'completed', 'success'),
		job('e2e / e2e-electron-ubuntu-publish', 'completed', 'skipped'),
	]);
	assert.equal(lane.state, 'success');
});

test('resolve job is not a lane', () => {
	assert.deepStrictEqual(groupLanes([job('resolve PR 123', 'completed', 'success')]), []);
});

test('lane without its summary job stays in progress while the run is going', () => {
	const jobs = [
		job('e2e / e2e-electron-ubuntu-1', 'completed', 'success'),
		job('e2e / e2e-electron-ubuntu-scan-1', 'completed', 'success'),
	];
	assert.strictEqual(groupLanes(jobs, false)[0].state, 'in_progress');
	assert.strictEqual(groupLanes(jobs, true)[0].state, 'success');
	assert.strictEqual(groupLanes([job('e2e / e2e-windows-1', 'completed', 'failure')], false)[0].state, 'failure');
});

test('lane is done once its summary job is, while the run is going', () => {
	assert.deepStrictEqual(groupLanes([
		job('e2e / e2e-electron-ubuntu-1', 'completed', 'success'),
		job('e2e / e2e-electron-ubuntu', 'completed', 'success'),
		job('ext-host / ext-host', 'completed', 'success'),
		job('unit / vitest', 'completed', 'cancelled'),
	], false).map(l => [l.name, l.state]), [
		['e2e / e2e-electron-ubuntu', 'success'],
		['ext-host', 'success'],
		['unit / vitest', 'cancelled'],
	]);
});

test('lane stays in progress while a listed job runs, even after its summary job', () => {
	const [lane] = groupLanes([
		job('e2e / e2e-electron-ubuntu', 'completed', 'success'),
		job('e2e / e2e-electron-ubuntu-2', 'in_progress'),
	], false);
	assert.equal(lane.state, 'in_progress');
});

test('skipped summary job means the run was cancelled', () => {
	const jobs = [
		job('e2e / e2e-electron-ubuntu-1', 'completed', 'success'),
		job('e2e / e2e-electron-ubuntu-scan-1', 'completed', 'success'),
		job('e2e / e2e-electron-ubuntu', 'completed', 'skipped'),
	];
	assert.strictEqual(groupLanes(jobs, false)[0].state, 'cancelled');
	assert.strictEqual(groupLanes(jobs, true)[0].state, 'cancelled');
});

test('publish jobs do not decide a lane', () => {
	const jobs = (publish: Job) => [job('e2e / e2e-electron-ubuntu-1', 'completed', 'success'), job('e2e / e2e-electron-ubuntu', 'completed', 'success'), publish];
	assert.strictEqual(groupLanes(jobs(job('e2e / e2e-electron-ubuntu-publish', 'completed', 'failure')), true)[0].state, 'success');
	assert.strictEqual(groupLanes(jobs(job('e2e / e2e-electron-ubuntu-publish', 'in_progress')), false)[0].state, 'success');
});

test('isSummaryJob', () => {
	assert.deepStrictEqual([
		'unit / vitest', 'ext-host / ext-host', 'e2e / electron', 'e2e / electron-win',
		'e2e / electron-1', 'e2e / electron-scan-1', 'e2e / electron-publish', 'ext-host / ext-host-logs-scan', 'resolve PR 17',
	].map(isSummaryJob), [true, true, true, true, false, false, false, false, false]);
});

// The jobs of a real positron-builds PR run (run 47893999373), with their times.
// If the lane job names in positron-builds change shape, refresh this file:
// gh api --paginate "repos/posit-dev/positron-builds/actions/runs/<id>/jobs?per_page=100" --jq '.jobs[]' |
//   jq -s '[.[] | {id, name, status, conclusion, html_url, started_at, completed_at}]'
type TimedJob = Job & { started_at: string; completed_at: string };
const realRun = JSON.parse(readFileSync(new URL('./fixtures/pr-run-jobs.json', import.meta.url), 'utf8')) as TimedJob[];

/** The jobs as the jobs API listed them at time t: started jobs only, completed if they had ended. */
function jobsAt(t: string): Job[] {
	return realRun
		.filter(j => j.started_at <= t || j.completed_at <= t)
		.map(j => j.completed_at <= t ? j : { ...j, status: 'in_progress' as const, conclusion: null });
}

test('replaying a real run: each lane finishes when its summary job does', () => {
	const times = [...new Set(realRun.flatMap(j => [j.started_at, j.completed_at]))].sort();
	const doneAt = new Map<string, [string, string]>();
	for (const t of times) {
		for (const lane of groupLanes(jobsAt(t), false)) {
			if (lane.state !== 'in_progress' && !doneAt.has(lane.name)) {
				doneAt.set(lane.name, [lane.state, t]);
			}
		}
	}
	const summaryEnd = (name: string) => realRun.find(j => j.name === name)!.completed_at;
	assert.deepStrictEqual(Object.fromEntries(doneAt), {
		'e2e / tags': ['success', summaryEnd('e2e / tags')],
		'unit / vitest': ['success', summaryEnd('unit / vitest')],
		'ext-host': ['success', summaryEnd('ext-host / ext-host')],
		'unit / vscode': ['success', summaryEnd('unit / vscode')],
		'e2e / electron': ['success', summaryEnd('e2e / electron')],
	});
	// The early result matches what the finished run reports.
	const end = times[times.length - 1];
	assert.deepStrictEqual(groupLanes(jobsAt(end), true).map(l => [l.name, l.state]), [...doneAt].map(([name, [state]]) => [name, state]).sort());
});

test('jobs with unexpanded template names are ignored', () => {
	const names = [
		'e2e / ${{ (inputs.display_name || \'e2e-linux\') }}-scan-${{ matrix.shard }}',
		'e2e / ${{ (inputs.display_name || \'e2e-linux\') }}-publish',
		'e2e / inputs.display_name || \'e2e-linux\'',
	];
	assert.deepStrictEqual(names.map(laneName), [null, null, null]);
	const real = ['resolve PR 17258', 'unit / vscode', 'ext-host / ext-host', 'ext-host / ext-host-logs-scan', 'e2e / e2e-electron-ubuntu-1', 'unit / vitest'];
	assert.deepStrictEqual(groupLanes([...names, ...real].map(n => job(n, 'queued'))).map(l => l.name), [
		'e2e / e2e-electron-ubuntu', 'ext-host', 'unit / vitest', 'unit / vscode',
	]);
});
