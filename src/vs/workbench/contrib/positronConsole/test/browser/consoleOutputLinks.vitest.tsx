/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, fireEvent, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { ANSIOutput, ANSIOutputLine } from '../../../../../base/common/ansiOutput.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { ConsoleLinkProviderFn, IConsoleLink } from '../../../../services/positronConsole/common/consoleLinkProviderRegistry.js';
import { IPositronConsoleService } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { ConsoleOutputLines } from '../../browser/components/consoleOutputLines.js';

const TARGET = URI.file('/p/_targets.R');
const LINK_SOURCE = { sessionId: 's1', languageId: 'r' };

function outputLine(text: string, id = 'line1'): ANSIOutputLine {
	return { id, outputRuns: [{ id: `${id}-run`, text }] };
}

/** Links the first `alpha` in the line, as an extension for `{targets}` might. */
function alphaProvider(target: URI = TARGET): ConsoleLinkProviderFn {
	return async context => {
		const startIndex = context.line.indexOf('alpha');
		return startIndex < 0 ? [] : [{ startIndex, length: 5, target, line: 12, column: 3, tooltip: 'Go to alpha' }];
	};
}

describe('Console output links', () => {
	const ctx = createTestContainer()
		.withReactServices()
		.stub(IOpenerService, { open: vi.fn().mockResolvedValue(true) })
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	let registrations: DisposableStore;
	beforeEach(() => {
		registrations = new DisposableStore();
	});
	afterEach(() => {
		registrations.dispose();
	});

	function registry() {
		return ctx.get(IPositronConsoleService).consoleLinkProviders;
	}

	function register(provider: ConsoleLinkProviderFn, languageId = 'r') {
		return registrations.add(registry().register(languageId, provider));
	}

	/** The URI the opener was last asked to open. */
	function openedUri() {
		const calls = vi.mocked(ctx.get(IOpenerService).open).mock.calls;
		return URI.parse(String(calls[calls.length - 1][0]));
	}

	function renderLines(text: string) {
		return rtl.render(<ConsoleOutputLines linkSource={LINK_SOURCE} outputLines={[outputLine(text)]} />);
	}

	it('makes no resolve call until a line is hovered', () => {
		register(alphaProvider());
		const resolve = vi.spyOn(registry(), 'resolve');

		renderLines('tar_target(alpha)');

		expect(resolve).not.toHaveBeenCalled();
		expect(screen.queryByRole('link')).not.toBeInTheDocument();
	});

	it('links a line that appeared under a still mouse when the mouse moves', async () => {
		register(alphaProvider());

		renderLines('tar_target(alpha)');
		const text = screen.getByText('tar_target(alpha)');
		// When a new line replaces the element under a still mouse, the browser sends a mouseover
		// from the old element with no mouseout. React does not turn that into a mouseenter.
		// eslint-disable-next-line testing-library/prefer-user-event -- user-event cannot send a mouseover with no mouseout
		fireEvent.mouseOver(text, { relatedTarget: text.parentElement });
		expect(screen.queryByRole('link')).not.toBeInTheDocument();
		// eslint-disable-next-line testing-library/prefer-user-event -- user-event would send the mouseenter that this test leaves out
		fireEvent.mouseMove(text);

		expect(await screen.findByRole('link')).toHaveTextContent(/^alpha$/);
	});

	it('makes no resolve call on hover without a provider', async () => {
		const resolve = vi.spyOn(registry(), 'resolve');
		const user = userEvent.setup();

		renderLines('tar_target(alpha)');
		await user.hover(screen.getByText('tar_target(alpha)'));

		expect(resolve).not.toHaveBeenCalled();
		expect(screen.queryByRole('link')).not.toBeInTheDocument();
	});

	it('links the provider range when the line is hovered', async () => {
		register(alphaProvider());
		const user = userEvent.setup();

		renderLines('tar_target(alpha)');
		await user.hover(screen.getByText('tar_target(alpha)'));

		expect(await screen.findByRole('link')).toHaveTextContent(/^alpha$/);
	});

	it('keeps the ANSI format of every run in a linked line', async () => {
		register(alphaProvider());
		const user = userEvent.setup();

		rtl.render(<ConsoleOutputLines
			linkSource={LINK_SOURCE}
			outputLines={ANSIOutput.processOutput('\x1b[38;2;205;49;49mERROR\x1b[0m \x1b[1mtar_target(alpha)\x1b[0m')}
		/>);
		const red = { color: '#cd3131' };
		const bold = { fontWeight: 'bold' };
		expect(screen.getByText('ERROR')).toHaveStyle(red);
		expect(screen.getByText('tar_target(alpha)')).toHaveStyle(bold);

		await user.hover(screen.getByText('ERROR'));
		const anchor = await screen.findByRole('link');

		expect(screen.getByText('ERROR')).toHaveStyle(red);
		const splitRun = anchor.closest('.output-run-split');
		expect(splitRun).toHaveTextContent(/^tar_target\(alpha\)$/);
		expect(splitRun).toHaveStyle(bold);
	});

	it('styles a provider link to keep the text color and underline only on hover', async () => {
		register(alphaProvider());
		const user = userEvent.setup();

		renderLines('tar_target(alpha)');
		await user.hover(screen.getByText('tar_target(alpha)'));

		expect(await screen.findByRole('link')).toHaveClass('output-run-hyperlink', 'output-run-hyperlink-subtle');
	});

	it('asks once per line while its text is unchanged', async () => {
		const provider = vi.fn(alphaProvider());
		register(provider);
		const user = userEvent.setup();

		renderLines('tar_target(alpha)');
		await user.hover(screen.getByText('tar_target(alpha)'));
		const anchor = await screen.findByRole('link');
		await user.unhover(anchor);
		await user.hover(anchor);

		expect(provider).toHaveBeenCalledTimes(1);
	});

	it('clicking opens the target at line and column', async () => {
		register(alphaProvider());
		const user = userEvent.setup();

		renderLines('tar_target(alpha)');
		await user.hover(screen.getByText('tar_target(alpha)'));
		await user.click(await screen.findByRole('link'));

		expect(openedUri().toString()).toBe(TARGET.with({ fragment: '12,3' }).toString());
	});

	it('lets a drag select the link text without opening the link', async () => {
		register(alphaProvider());
		const user = userEvent.setup();

		renderLines('tar_target(alpha)');
		await user.hover(screen.getByText('tar_target(alpha)'));
		const anchor = await screen.findByRole('link');
		expect(anchor).toHaveAttribute('draggable', 'false');
		const open = vi.mocked(ctx.get(IOpenerService).open);
		const openCalls = open.mock.calls.length;

		// Press at the start of the link's text, drag to its end, and release.
		await user.pointer([
			{ keys: '[MouseLeft>]', target: anchor, offset: 0 },
			{ offset: 5 },
			{ keys: '[/MouseLeft]' },
		]);

		expect(document.getSelection()?.toString()).toBe('alpha');
		expect(open).toHaveBeenCalledTimes(openCalls);
		document.getSelection()?.removeAllRanges();
	});

	it('opens a target whose path has a percent sign', async () => {
		const target = URI.file('/p/report%20final.R');
		register(alphaProvider(target));
		const user = userEvent.setup();

		renderLines('tar_target(alpha)');
		await user.hover(screen.getByText('tar_target(alpha)'));
		await user.click(await screen.findByRole('link'));

		expect(openedUri().path).toBe('/p/report%20final.R');
	});

	// The opener passes a web URL string to the browser as is, so check the string itself.
	it.each([
		'https://example.com/search?q=x&page=2',
		'https://example.com/a%20b?color=%23fff&rate=100%25+1',
		'https://example.com/a%23b#/route?x=1',
	])('opens the web target %s unchanged', async url => {
		register(async () => [{ startIndex: 11, length: 5, target: URI.parse(url) }]);
		const user = userEvent.setup();

		renderLines('tar_target(alpha)');
		await user.hover(screen.getByText('tar_target(alpha)'));
		await user.click(await screen.findByRole('link'));

		expect(ctx.get(IOpenerService).open).toHaveBeenLastCalledWith(url);
	});

	it('keeps line and column for a remote target', async () => {
		register(alphaProvider(URI.from({ scheme: 'vscode-remote', authority: 'host', path: '/p/_targets.R' })));
		const user = userEvent.setup();

		renderLines('tar_target(alpha)');
		await user.hover(screen.getByText('tar_target(alpha)'));
		await user.click(await screen.findByRole('link'));

		expect(openedUri().toString()).toBe('vscode-remote://host/p/_targets.R#12%2C3');
	});

	it('gives the link its tooltip as a hover and a screen reader description', async () => {
		register(alphaProvider());
		const setupDelayedHover = vi.spyOn(ctx.get(IHoverService), 'setupDelayedHover').mockReturnValue(Disposable.None);
		const user = userEvent.setup();

		renderLines('tar_target(alpha)');
		await user.hover(screen.getByText('tar_target(alpha)'));
		const anchor = await screen.findByRole('link');

		expect(setupDelayedHover).toHaveBeenCalledWith(anchor, { content: 'Go to alpha' });
		expect(anchor).toHaveAccessibleDescription('Go to alpha');
	});

	it('shows the tooltip on keyboard focus', async () => {
		register(alphaProvider());
		const showDelayedHover = vi.spyOn(ctx.get(IHoverService), 'showDelayedHover').mockReturnValue(undefined);
		const user = userEvent.setup();

		renderLines('tar_target(alpha)');
		await user.hover(screen.getByText('tar_target(alpha)'));
		const anchor = await screen.findByRole('link');
		fireEvent.focus(anchor);

		expect(showDelayedHover).toHaveBeenCalledWith({ content: 'Go to alpha', target: anchor }, {});
	});

	/** Focuses a link and returns it with the stub hover that the focus showed. */
	async function focusLink() {
		register(alphaProvider());
		const hover = { isDisposed: false, dispose: vi.fn() };
		vi.spyOn(ctx.get(IHoverService), 'showDelayedHover').mockReturnValue(hover);
		const user = userEvent.setup();

		const { unmount } = renderLines('tar_target(alpha)');
		await user.hover(screen.getByText('tar_target(alpha)'));
		const anchor = await screen.findByRole('link');
		fireEvent.focus(anchor);
		expect(hover.dispose).not.toHaveBeenCalled();
		return { anchor, hover, unmount };
	}

	it('hides the tooltip when keyboard focus leaves the link', async () => {
		const { anchor, hover } = await focusLink();

		fireEvent.blur(anchor);

		expect(hover.dispose).toHaveBeenCalled();
	});

	it('hides the tooltip when the focused link goes away', async () => {
		const { hover, unmount } = await focusLink();

		unmount();

		expect(hover.dispose).toHaveBeenCalled();
	});

	it('asks again after the line text changes', async () => {
		register(alphaProvider());
		const user = userEvent.setup();

		const { rerender } = renderLines('alpha 1');
		await user.hover(screen.getByText('alpha 1'));
		expect(await screen.findByRole('link')).toBeInTheDocument();

		rerender(<ConsoleOutputLines linkSource={LINK_SOURCE} outputLines={[outputLine('alpha 12')]} />);
		expect(screen.queryByRole('link')).not.toBeInTheDocument();

		await user.hover(screen.getByText('alpha 12'));
		expect(await screen.findByRole('link')).toHaveTextContent(/^alpha$/);
	});

	it('asks again when the text of the hovered line changes', async () => {
		register(alphaProvider());
		const user = userEvent.setup();

		const { rerender } = renderLines('Progress 20%');
		await user.hover(screen.getByText('Progress 20%'));
		rerender(<ConsoleOutputLines linkSource={LINK_SOURCE} outputLines={[outputLine('Progress 100% alpha')]} />);

		expect(await screen.findByRole('link')).toHaveTextContent(/^alpha$/);
	});

	it('does not ask about a changed line after the mouse leaves it', async () => {
		const provider = vi.fn(alphaProvider());
		register(provider);
		const user = userEvent.setup();

		const { rerender } = renderLines('Progress 20%');
		await user.hover(screen.getByText('Progress 20%'));
		await user.unhover(screen.getByText('Progress 20%'));
		rerender(<ConsoleOutputLines linkSource={LINK_SOURCE} outputLines={[outputLine('Progress 100% alpha')]} />);

		expect(provider).toHaveBeenCalledTimes(1);
	});

	it('drops a response that arrives after the line text changed', async () => {
		const pending = new DeferredPromise<readonly IConsoleLink[]>();
		register(() => pending.p);
		const user = userEvent.setup();

		const { rerender } = renderLines('alpha 1');
		await user.hover(screen.getByText('alpha 1'));
		await user.unhover(screen.getByText('alpha 1'));
		rerender(<ConsoleOutputLines linkSource={LINK_SOURCE} outputLines={[outputLine('alpha 12')]} />);
		await act(async () => {
			await pending.complete([{ startIndex: 0, length: 5, target: TARGET }]);
		});

		expect(screen.getByText('alpha 12')).toBeInTheDocument();
		expect(screen.queryByRole('link')).not.toBeInTheDocument();
	});

	it('keeps a newer response when an older one arrives after it', async () => {
		const responses = [new DeferredPromise<readonly IConsoleLink[]>(), new DeferredPromise<readonly IConsoleLink[]>()];
		let call = 0;
		register(() => responses[call++].p);
		const user = userEvent.setup();

		const { rerender } = renderLines('alpha 1');
		await user.hover(screen.getByText('alpha 1'));
		await user.unhover(screen.getByText('alpha 1'));
		rerender(<ConsoleOutputLines linkSource={LINK_SOURCE} outputLines={[outputLine('alpha 12')]} />);
		await user.hover(screen.getByText('alpha 12'));
		expect(call).toBe(2);
		await act(async () => {
			await responses[1].complete([{ startIndex: 0, length: 5, target: TARGET }]);
			await responses[0].complete([{ startIndex: 0, length: 5, target: TARGET }]);
		});

		expect(screen.getByRole('link')).toHaveTextContent(/^alpha$/);
	});

	it('does not link part of a detected URL', async () => {
		const text = 'see https://example.test/docs#42';
		register(async () => [{ startIndex: text.indexOf('#42'), length: 3, target: TARGET }]);
		const resolve = vi.spyOn(registry(), 'resolve');
		const user = userEvent.setup();

		renderLines(text);
		await user.hover(screen.getByText(/^see/));
		// The detected URL is a link before the provider answers, so wait for the answer.
		await act(() => resolve.mock.results[0].value);

		expect(screen.getByRole('link')).toHaveTextContent(/^https:\/\/example\.test\/docs#42$/);
	});

	it('removes links when the provider is removed', async () => {
		const registration = register(alphaProvider());
		const user = userEvent.setup();

		renderLines('tar_target(alpha)');
		await user.hover(screen.getByText('tar_target(alpha)'));
		expect(await screen.findByRole('link')).toBeInTheDocument();

		act(() => registration.dispose());

		expect(screen.queryByRole('link')).not.toBeInTheDocument();
	});
});
