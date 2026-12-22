/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { ConsoleLinkProviderRegistry, IConsoleLink, IConsoleLinkContext, MAX_CONSOLE_LINK_LINE_LENGTH, normalizeConsoleLinks } from '../../common/consoleLinkProviderRegistry.js';

const TARGET = URI.file('/p/_targets.R');

function link(startIndex: number, length: number): IConsoleLink {
	return { startIndex, length, target: TARGET };
}

function context(overrides: Partial<IConsoleLinkContext> = {}): IConsoleLinkContext {
	return { sessionId: 's1', languageId: 'r', line: 'tar_target(alpha)', ...overrides };
}

function ranges(links: readonly IConsoleLink[]) {
	return links.map(l => [l.startIndex, l.length]);
}

describe('normalizeConsoleLinks', () => {
	it('clamps and drops invalid ranges', () => {
		const result = normalizeConsoleLinks(10, [link(-1, 3), link(1.5, 2), link(8, 5), link(2, 0)]);
		expect(ranges(result)).toEqual([[8, 2]]);
		expect(result[0].target).toBe(TARGET);
	});

	it('keeps the longer of two links at one start and drops overlaps', () => {
		const result = normalizeConsoleLinks(20, [link(0, 3), link(0, 5), link(4, 2), link(5, 2)]);
		expect(ranges(result)).toEqual([[0, 5], [5, 2]]);
	});
});

describe('ConsoleLinkProviderRegistry', () => {
	const disposables = ensureNoLeakedDisposables();

	function createRegistry() {
		return disposables.add(new ConsoleLinkProviderRegistry());
	}

	it('does not call anything when no provider matches the language', async () => {
		const registry = createRegistry();
		const provider = vi.fn().mockResolvedValue([link(0, 3)]);
		disposables.add(registry.register('r', provider));

		const result = await registry.resolve(context({ languageId: 'python' }), CancellationToken.None);

		expect(result).toEqual([]);
		expect(provider).not.toHaveBeenCalled();
	});

	it('skips lines over the max length', async () => {
		const registry = createRegistry();
		const provider = vi.fn().mockResolvedValue([link(0, 3)]);
		disposables.add(registry.register('r', provider));

		const result = await registry.resolve(context({ line: 'x'.repeat(MAX_CONSOLE_LINK_LINE_LENGTH + 1) }), CancellationToken.None);

		expect(result).toEqual([]);
		expect(provider).not.toHaveBeenCalled();
	});

	it('merges links from two providers for one language', async () => {
		const registry = createRegistry();
		disposables.add(registry.register('r', async () => [link(11, 5)]));
		disposables.add(registry.register('r', async () => [link(0, 10)]));

		const result = await registry.resolve(context(), CancellationToken.None);

		expect(ranges(result)).toEqual([[0, 10], [11, 5]]);
	});

	it('one throwing provider does not hide another\'s links', async () => {
		const registry = createRegistry();
		disposables.add(registry.register('r', async () => { throw new Error('boom'); }));
		disposables.add(registry.register('r', async () => [link(11, 5)]));

		const result = await registry.resolve(context(), CancellationToken.None);

		expect(ranges(result)).toEqual([[11, 5]]);
	});

	it('asks the providers again for the same line', async () => {
		const registry = createRegistry();
		const provider = vi.fn().mockResolvedValue([link(11, 5)]);
		disposables.add(registry.register('r', provider));

		await registry.resolve(context(), CancellationToken.None);
		await registry.resolve(context(), CancellationToken.None);

		expect(provider).toHaveBeenCalledTimes(2);
	});

	it('passes the caller\'s token to the providers', async () => {
		const registry = createRegistry();
		const provider = vi.fn().mockResolvedValue([]);
		disposables.add(registry.register('r', provider));
		const cts = disposables.add(new CancellationTokenSource());

		await registry.resolve(context(), cts.token);

		expect(provider).toHaveBeenCalledWith(context(), cts.token);
	});

	it('bumps the version on register and dispose', () => {
		const registry = createRegistry();
		const start = registry.version.get();

		const registration = registry.register('r', vi.fn());
		expect(registry.version.get()).toBe(start + 1);
		expect(registry.hasProvider('r')).toBe(true);

		registration.dispose();
		expect(registry.version.get()).toBe(start + 2);
		expect(registry.hasProvider('r')).toBe(false);

		// Disposing twice changes nothing.
		registration.dispose();
		expect(registry.version.get()).toBe(start + 2);
	});
});
