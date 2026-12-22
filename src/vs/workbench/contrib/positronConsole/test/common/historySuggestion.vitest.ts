/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { IInputHistoryEntry } from '../../../../services/positronHistory/common/executionHistoryService.js';
import { findHistorySuggestions, findNextInput } from '../../common/historySuggestion.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1000 * DAY;

const MINUTE = 60 * 1000;

function entry(input: string, daysAgo: number) {
	return { input, when: NOW - daysAgo * DAY };
}

/**
 * Marks entries as run in a session.
 */
function inSession<T extends IInputHistoryEntry | IInputHistoryEntry[]>(entries: T, sessionId: string): T {
	return (Array.isArray(entries) ? entries.map(e => ({ ...e, sessionId })) : { ...entries, sessionId }) as T;
}

/**
 * Builds entries for runs of the given inputs in session `s`, a minute apart,
 * ending now.
 */
function runs(...inputs: string[]): IInputHistoryEntry[] {
	return inputs.map((input, i) => ({ input, when: NOW - (inputs.length - 1 - i) * MINUTE, sessionId: 's' }));
}

describe('findHistorySuggestions', () => {
	test('returns the entry that extends the prefix', () => {
		expect(findHistorySuggestions([entry('library(dplyr)', 1)], 'lib', NOW, 3)[0]).toBe('library(dplyr)');
	});

	test('returns every entry that extends the prefix, best first', () => {
		const entries = [entry('plot(a)', 3), entry('plot(b)', 1), entry('plot(b)', 2), entry('plot(c)', 0)];
		expect(findHistorySuggestions(entries, 'plot(', NOW, 3)).toEqual(['plot(b)', 'plot(c)', 'plot(a)']);
	});

	test('ignores entries that do not extend the prefix', () => {
		const entries = [entry('lib', 0), entry('plot(x)', 0), entry('lib  \n', 0)];
		expect(findHistorySuggestions(entries, 'lib', NOW, 3)).toEqual([]);
	});

	test('prefers frequent entries over a single slightly newer one', () => {
		const entries = [
			entry('print(a)', 3),
			entry('print(a)', 2),
			entry('print(a)', 2),
			entry('print(b)', 1),
		];
		expect(findHistorySuggestions(entries, 'print(', NOW, 3)[0]).toBe('print(a)');
	});

	test('prefers entries run in the session over more frequent older ones', () => {
		const entries = [
			inSession(entry('View(a)', 1), 'old'),
			inSession(entry('View(a)', 1), 'old'),
			inSession(entry('View(b)', 0), 'now'),
		];
		expect(findHistorySuggestions(entries, 'View(', NOW, 3, 'now')).toEqual(['View(b)', 'View(a)']);
	});

	test('puts last an input the session has run that earlier sessions ran once', () => {
		const entries = [
			...inSession(runs('library(dplyr)', 'library(ggplot2)'), 'a'),
			...inSession(runs('library(dplyr)'), 'b'),
			...inSession(runs('library(dplyr)'), 'now'),
		];
		expect(findHistorySuggestions(entries, 'library(', NOW, 3, 'now')).toEqual(['library(ggplot2)', 'library(dplyr)']);
	});

	test('keeps first an input the session has run that earlier sessions ran repeatedly', () => {
		const entries = [
			...inSession(runs('head(df)', 'head(df)', 'hist(x)'), 'a'),
			...inSession(runs('head(df)', 'head(df)'), 'b'),
			...inSession(runs('head(df)'), 'now'),
		];
		expect(findHistorySuggestions(entries, 'h', NOW, 3, 'now')).toEqual(['head(df)', 'hist(x)']);
	});

	test('puts last a spent input only if the session ran it since it last restarted', () => {
		const entries = [
			...inSession(runs('library(dplyr)', 'library(ggplot2)'), 'a'),
			...inSession(runs('library(dplyr)'), 'b'),
			{ ...entry('library(dplyr)', 0), sessionId: 'now', started: 1 },
		];
		expect([findHistorySuggestions(entries, 'library(', NOW, 3, 'now', 1), findHistorySuggestions(entries, 'library(', NOW, 3, 'now', 2)])
			.toEqual([['library(ggplot2)', 'library(dplyr)'], ['library(dplyr)', 'library(ggplot2)']]);
	});

	test('prefers recent entries over many stale ones', () => {
		const entries = [
			entry('print(a)', 365),
			entry('print(a)', 365),
			entry('print(a)', 365),
			entry('print(b)', 0),
		];
		expect(findHistorySuggestions(entries, 'print(', NOW, 3)[0]).toBe('print(b)');
	});

	test('breaks ties in favor of the most recently first-seen entry', () => {
		const entries = [entry('x <- 1', 0), entry('x <- 2', 0)];
		expect(findHistorySuggestions(entries, 'x <- ', NOW, 3)[0]).toBe('x <- 2');
	});

	test('does not suggest an entry whose run raised an error', () => {
		const entries = [{ ...entry('summry(m)', 0), failed: true }, entry('summary(m)', 1)];
		expect(findHistorySuggestions(entries, 'sum', NOW, 3)[0]).toBe('summary(m)');
	});

	test('suggests a shorter entry over a better one with too many lines', () => {
		const entries = [entry('f <- function(x) {\n\tx\n}', 0), entry('f <- function(x) {\n\tx\n}', 0), entry('f <- 1', 1)];
		expect([findHistorySuggestions(entries, 'f <-', NOW, 3)[0], findHistorySuggestions(entries, 'f <-', NOW, 2)[0]])
			.toEqual(['f <- function(x) {\n\tx\n}', 'f <- 1']);
	});

	test('prefers an entry that has followed the most recent input', () => {
		const entries = runs('plot(y)', 'plot(y)', 'plot(y)', 'fit()', 'plot(x)', 'fit()');
		expect(findHistorySuggestions(entries, 'plot(', NOW, 3, 's')[0]).toBe('plot(x)');
	});
});

describe('findNextInput', () => {
	test('suggests the input that usually follows the most recent one', () => {
		const entries = runs('load()', 'test()', 'load()', 'test()', 'load()', 'check()', 'load()', 'test()', 'load()');
		expect(findNextInput(entries, NOW, 3, 's')).toBe('test()');
	});

	test('does not suggest an input the session has run since it last restarted that earlier sessions ran once', () => {
		const entries = runs('setwd(d)', 'library(dplyr)', 'setwd(d)', 'library(dplyr)', 'setwd(d)', 'library(dplyr)', 'library(dplyr)', 'setwd(d)')
			.map((e, i) => ({ ...e, sessionId: ['a', 'a', 'b', 'b', 'c', 'c', 'now', 'now'][i], started: [0, 0, 0, 0, 0, 0, 1, 2][i] }));
		const notRestarted = entries.map((e, i) => i === 6 ? { ...e, started: 2 } : e);
		expect([findNextInput(entries, NOW, 3, 'now', 2), findNextInput(notRestarted, NOW, 3, 'now', 2)]).toEqual(['library(dplyr)', undefined]);
	});

	test('suggests what follows the session\'s own most recent input, not another session\'s', () => {
		const entries = [...runs('load()', 'test()', 'load()', 'test()', 'load()', 'test()', 'load()'), ...inSession(runs('test()'), 'other')];
		expect(findNextInput(entries, NOW, 3, 's')).toBe('test()');
	});

	test('suggests nothing in a session that has run nothing since it last restarted', () => {
		const entries = runs('load()', 'test()', 'load()', 'test()', 'load()', 'test()', 'load()');
		expect([findNextInput(entries, NOW, 3, 's'), findNextInput(entries, NOW, 3, 's', 1)]).toEqual(['test()', undefined]);
	});

	test('suggests what follows the most recent inputs when the last one has no usual follower', () => {
		const loops = ['load()', 'plot(df)', 'fit()', 'clean()', 'plot(df)', 'summary(df)'];
		const history = [...loops, ...loops, ...loops];
		expect([
			findNextInput(runs(...history, 'load()', 'plot(df)'), NOW, 3, 's'),
			findNextInput(runs(...history, 'clean()', 'plot(df)'), NOW, 3, 's'),
		]).toEqual(['fit()', 'summary(df)']);
	});

	test('matches the most recent inputs in sequence when another session runs inputs between them', () => {
		const loops = ['load()', 'plot(df)', 'fit()', 'clean()', 'plot(df)', 'summary(df)'];
		const interleave = (entries: IInputHistoryEntry[]) => entries.flatMap(e => [e, { input: 'other()', when: e.when + 1, sessionId: 'other' }]);
		const history = [...loops, ...loops, ...loops];
		expect([
			findNextInput(interleave(runs(...history, 'load()', 'plot(df)')), NOW, 3, 's'),
			findNextInput(interleave(runs(...history, 'clean()', 'plot(df)')), NOW, 3, 's'),
		]).toEqual(['fit()', 'summary(df)']);
	});

	test('falls back to the last input when the most recent inputs have not run in sequence', () => {
		const entries = runs('a()', 'plot(df)', 'fit()', 'b()', 'plot(df)', 'fit()', 'c()', 'plot(df)', 'fit()', 'd()', 'plot(df)');
		expect(findNextInput(entries, NOW, 3, 's')).toBe('fit()');
	});

	test('does not suggest an input that has followed fewer than three times', () => {
		expect(findNextInput(runs('load()', 'test()', 'load()', 'test()', 'load()'), NOW, 3, 's')).toBeUndefined();
	});

	test('does not suggest when no input follows most of the time', () => {
		const entries = runs('load()', 'test()', 'load()', 'test()', 'load()', 'test()', 'load()', 'a()', 'load()', 'b()', 'load()', 'c()', 'load()');
		expect(findNextInput(entries, NOW, 3, 's')).toBeUndefined();
	});

	test('does not suggest the most recent input itself', () => {
		expect(findNextInput(runs('load()', 'load()', 'load()', 'load()', 'load()'), NOW, 3, 's')).toBeUndefined();
	});

	test('counts rerunning the most recent input as running it once', () => {
		const entries = runs('load()', 'load()', 'load()', 'test()', 'load()', 'load()', 'test()', 'load()', 'test()', 'load()');
		expect(findNextInput(entries, NOW, 3, 's')).toBe('test()');
	});

	test('suggests nothing after a run that raised an error', () => {
		const entries = runs('load()', 'test()', 'load()', 'test()', 'load()', 'test()', 'load()');
		entries[entries.length - 1] = { ...entries[entries.length - 1], failed: true };
		expect(findNextInput(entries, NOW, 3, 's')).toBeUndefined();
	});

	test('skips runs that raised an error between an input and the one that followed it', () => {
		const entries = runs('load()', 'tset()', 'test()', 'load()', 'tset()', 'test()', 'load()', 'test()', 'load()')
			.map(e => e.input === 'tset()' ? { ...e, failed: true } : e);
		expect(findNextInput(entries, NOW, 3, 's')).toBe('test()');
	});

	test('does not suggest a next input with too many lines', () => {
		const tall = 'for (i in 1:3) {\n\tprint(i)\n}';
		const entries = runs('load()', tall, 'load()', tall, 'load()', tall, 'load()');
		expect([findNextInput(entries, NOW, 3, 's'), findNextInput(entries, NOW, 2, 's')]).toEqual([tall, undefined]);
	});

	test('does not count an input that came long after', () => {
		const entries = [
			...inSession([0, 1, 2].flatMap(day => [entry('load()', day + 0.5), entry('test()', day + 0.1)]), 's'),
			...runs('load()'),
		];
		expect(findNextInput(entries, NOW, 3, 's')).toBeUndefined();
	});
});
