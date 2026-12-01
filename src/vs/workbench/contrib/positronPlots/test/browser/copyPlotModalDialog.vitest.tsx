/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, screen } from '@testing-library/react';
import { userEvent, UserEvent } from '@testing-library/user-event';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { PositronReactServices } from '../../../../../base/browser/positronReactServices.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter } from '../../../../../base/common/event.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { PlotClientInstance } from '../../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { IntrinsicSize, PlotUnit } from '../../../../services/languageRuntime/common/positronPlotComm.js';
import { PlotRenderFormat, ZoomLevel } from '../../../../services/positronPlots/common/positronPlots.js';
import { IPlotSize } from '../../../../services/positronPlots/common/sizingPolicy.js';
import { showCopyPlotModalDialog } from '../../browser/modalDialogs/copyPlotModalDialog.js';
import { FakeRender, rendered } from './fakeRender.js';

describe('Copy Plot dialog', () => {
	const notifyError = vi.fn();
	const ctx = createTestContainer()
		.withReactServices()
		.stub(INotificationService, { error: notifyError })
		.build();

	// The dialog renders through its own PositronModalReactRenderer; this only sets up the services.
	setupRTLRenderer(() => ctx.reactServices);

	let closeEmitter: Emitter<void>;
	let renders: FakeRender[];

	beforeEach(() => {
		closeEmitter = new Emitter<void>();
		// PositronModalReactRenderer reads the services singleton to find its container.
		PositronReactServices.services = ctx.reactServices;
		renders = [];
	});

	afterEach(() => {
		PositronModalReactRenderer.disposeAll();
		closeEmitter.dispose();
	});

	function createClient(lastRenderSize: IPlotSize | undefined, intrinsicSize?: IntrinsicSize) {
		const renderOnce = vi.fn((_size: IPlotSize, _pixelRatio: number) => {
			const render = new FakeRender(vi.fn());
			renders.push(render);
			return render;
		});
		const client = stubInterface<PlotClientInstance>({
			metadata: { id: 'plot-1', created: 0, session_id: 'session-1', code: 'plot()', language: 'r', zoom_level: ZoomLevel.Fit },
			lastRender: lastRenderSize ? rendered(lastRenderSize, 'last') : undefined,
			intrinsicSize,
			renderOnce,
			onDidClose: closeEmitter.event,
		});
		return { client, renderOnce };
	}

	async function open(options: { lastRenderSize?: IPlotSize; intrinsicSize?: IntrinsicSize; resolution?: number } = {}) {
		const { client, renderOnce } = createClient('lastRenderSize' in options ? options.lastRenderSize : { width: 700, height: 500 }, options.intrinsicSize);
		const onCopy = vi.fn(async (_uri: string) => { });
		const onResolutionChange = vi.fn();
		showCopyPlotModalDialog({ plotClient: client, keepRatio: false, onKeepRatioChange: vi.fn(), resolution: options.resolution, onResolutionChange, onCopy });
		// The modal renderer mounts the dialog asynchronously.
		expect(await screen.findByRole('button', { name: 'Copy' })).toBeInTheDocument();
		return { renderOnce, onCopy, onResolutionChange, user: userEvent.setup() };
	}

	const copyButton = () => screen.getByRole('button', { name: 'Copy' });
	const widthInput = () => screen.getByRole('spinbutton', { name: 'Width' });
	const heightInput = () => screen.getByRole('spinbutton', { name: 'Height' });
	const resolutionButton = () => screen.getByRole('button', { name: 'Resolution' });

	async function retype(user: UserEvent, input: HTMLElement, text: string) {
		await user.clear(input);
		await user.type(input, text);
	}

	async function pickResolution(user: UserEvent, entry: string) {
		await user.click(resolutionButton());
		await user.click(await screen.findByRole('button', { name: entry }));
	}

	it('opens at the last render size without drawing', async () => {
		const { renderOnce } = await open();
		expect(widthInput()).toHaveValue(700);
		expect(heightInput()).toHaveValue(500);
		expect(renderOnce).not.toHaveBeenCalled();
	});

	it('opens at the intrinsic size without a last render', async () => {
		await open({ lastRenderSize: undefined, intrinsicSize: { width: 6, height: 4, unit: PlotUnit.Inches, source: 'Matplotlib' } });
		expect(widthInput()).toHaveValue(600);
		expect(heightInput()).toHaveValue(400);
	});

	it('opens at 640 x 480 without any known size and draws a preview', async () => {
		const { renderOnce } = await open({ lastRenderSize: undefined });
		expect(widthInput()).toHaveValue(640);
		expect(heightInput()).toHaveValue(480);
		expect(renderOnce).toHaveBeenCalledWith({ width: 640, height: 480 }, 1);
	});

	it('opens at 640 x 480 for a last render below the minimum', async () => {
		await open({ lastRenderSize: { width: 50, height: 400 } });
		expect(widthInput()).toHaveValue(640);
		expect(heightInput()).toHaveValue(480);
		expect(copyButton()).toBeEnabled();
	});

	it.each([
		['an intrinsic size above the maximum', { lastRenderSize: undefined, intrinsicSize: { width: 200, height: 4, unit: PlotUnit.Inches, source: 'Matplotlib' } }, 10000, 200],
		['a last render above the cap at 2x', { lastRenderSize: { width: 6000, height: 4000 }, resolution: 2 }, 5000, 3333],
	])('opens scaled down to fit, keeping the shape, for %s', async (_name, options, width, height) => {
		await open(options);
		expect(widthInput()).toHaveValue(width);
		expect(heightInput()).toHaveValue(height);
		expect(copyButton()).toBeEnabled();
	});

	describe('on a 2x screen', () => {
		beforeEach(() => {
			vi.spyOn(mainWindow, 'devicePixelRatio', 'get').mockReturnValue(2);
		});

		it('starts at 2x and copies at it', async () => {
			const { renderOnce, onResolutionChange, user } = await open();
			expect(resolutionButton()).toHaveTextContent('2x');
			await user.click(copyButton());
			expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 2, PlotRenderFormat.Png);
			expect(onResolutionChange).not.toHaveBeenCalled();
			expect(resolutionButton()).toBeDisabled();
		});

		it('a new resolution redraws the preview, and Copy reuses that redraw', async () => {
			const { renderOnce, onCopy, onResolutionChange, user } = await open();
			await retype(user, widthInput(), '800{Enter}');
			await act(async () => renders[0].result.complete({ ...rendered({ width: 800, height: 500 }, 'preview-2x'), pixel_ratio: 2 }));

			await pickResolution(user, '1x');
			expect(onResolutionChange).toHaveBeenCalledWith(1);
			await user.click(copyButton());

			expect(renderOnce).toHaveBeenLastCalledWith({ width: 800, height: 500 }, 1);
			expect(renders).toHaveLength(2);
			const previewRedraw = renders[1];
			await act(async () => previewRedraw.result.complete(rendered({ width: 800, height: 500 }, 'redraw-1x')));
			await vi.waitFor(() => expect(onCopy).toHaveBeenCalledWith('redraw-1x'));
		});

		it('a new resolution redraws a size that failed at the old one', async () => {
			const { renderOnce, user } = await open();
			await retype(user, widthInput(), '800{Enter}');
			await act(async () => renders[0].result.error(new Error('too big')));
			await vi.waitFor(() => expect(copyButton()).toBeDisabled());

			await pickResolution(user, '1x');
			expect(renderOnce).toHaveBeenLastCalledWith({ width: 800, height: 500 }, 1);
			await act(async () => renders[1].result.complete(rendered({ width: 800, height: 500 }, 'preview-1x')));
			await vi.waitFor(() => expect(copyButton()).toBeEnabled());
		});
	});

	it('copy uses the preview when it matches', async () => {
		const { renderOnce, onCopy, user } = await open();
		await retype(user, widthInput(), '800{Enter}');
		expect(renderOnce).toHaveBeenCalledWith({ width: 800, height: 500 }, 1);
		await act(async () => renders[0].result.complete(rendered({ width: 800, height: 500 }, 'preview')));

		await user.click(copyButton());

		await vi.waitFor(() => expect(onCopy).toHaveBeenCalledWith('preview'));
		expect(renderOnce).toHaveBeenCalledOnce();
		expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
	});

	it('copy reuses an in-flight preview of the same size', async () => {
		const { renderOnce, onCopy, user } = await open();
		await retype(user, widthInput(), '800{Enter}');

		await user.click(copyButton());
		await act(async () => renders[0].result.complete(rendered({ width: 800, height: 500 }, 'in-flight')));

		await vi.waitFor(() => expect(onCopy).toHaveBeenCalledWith('in-flight'));
		expect(renderOnce).toHaveBeenCalledOnce();
	});

	it('copy right after typing copies the typed size', async () => {
		const { renderOnce, onCopy, user } = await open();
		await retype(user, widthInput(), '500');
		await retype(user, heightInput(), '400');

		// Clicking Copy does not take focus from the size box, so no blur commits the size.
		await user.click(copyButton());

		expect(renderOnce).toHaveBeenCalledOnce();
		expect(renderOnce).toHaveBeenCalledWith({ width: 500, height: 400 }, 1, PlotRenderFormat.Png);
		await act(async () => renders[0].result.complete(rendered({ width: 500, height: 400 }, 'typed')));
		await vi.waitFor(() => expect(onCopy).toHaveBeenCalledWith('typed'));
	});

	it('copy draws at the chosen size when no preview matches', async () => {
		const { renderOnce, onCopy, user } = await open();

		await user.click(copyButton());
		expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 1, PlotRenderFormat.Png);
		await act(async () => renders[0].result.complete(rendered({ width: 700, height: 500 }, 'drawn')));

		await vi.waitFor(() => expect(onCopy).toHaveBeenCalledWith('drawn'));
		expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
	});

	it('a failed draw shows an error, keeps the dialog open and redraws the preview', async () => {
		const { renderOnce, onCopy, user } = await open();

		await user.click(copyButton());
		await act(async () => renders[0].result.error(new Error('kernel went away')));

		// The runtime's error (often a backtrace) stays out of the toast.
		await vi.waitFor(() => expect(notifyError).toHaveBeenCalledWith('Error copying plot: The plot could not be drawn at 700 x 500.'));
		expect(onCopy).not.toHaveBeenCalled();
		expect(copyButton()).toBeEnabled();
		expect(renderOnce).toHaveBeenCalledTimes(2);
		expect(renderOnce).toHaveBeenLastCalledWith({ width: 700, height: 500 }, 1);
	});

	it('a failed clipboard write shows its error and keeps the dialog open', async () => {
		const { onCopy, user } = await open();
		onCopy.mockRejectedValueOnce(new Error('clipboard denied'));

		await user.click(copyButton());
		await act(async () => renders[0].result.complete(rendered({ width: 700, height: 500 }, 'drawn')));

		await vi.waitFor(() => expect(notifyError).toHaveBeenCalledWith('Error copying plot: clipboard denied'));
		expect(copyButton()).toBeEnabled();
	});

	it('Cancel during a copy cancels the draw', async () => {
		const { onCopy, user } = await open();
		await user.click(copyButton());
		await user.click(screen.getByRole('button', { name: 'Cancel' }));

		expect(renders[0].cancel).toHaveBeenCalled();
		expect(onCopy).not.toHaveBeenCalled();
	});

	it('a failed copy of an in-flight preview does not draw that size again', async () => {
		const { renderOnce, user } = await open();
		await retype(user, widthInput(), '800{Enter}');

		await user.click(copyButton());
		await act(async () => renders[0].result.error(new Error('too big')));

		await vi.waitFor(() => expect(notifyError).toHaveBeenCalled());
		expect(renderOnce).toHaveBeenCalledOnce();
	});

	it('a draw cancelled because the plot closed shows no error', async () => {
		const { onCopy, user } = await open();

		await user.click(copyButton());
		act(() => closeEmitter.fire());
		await act(async () => renders[0].result.error(new CancellationError()));

		await vi.waitFor(() => expect(copyButton()).toBeDisabled());
		expect(notifyError).not.toHaveBeenCalled();
		expect(onCopy).not.toHaveBeenCalled();
	});

	it('a draw cancelled while the plot stays open, e.g. the console exited, shows an error', async () => {
		const { onCopy, user } = await open();

		await user.click(copyButton());
		await act(async () => renders[0].result.error(new CancellationError()));

		await vi.waitFor(() => expect(notifyError).toHaveBeenCalledWith('Error copying plot: The plot was not drawn because the draw was cancelled.'));
		expect(onCopy).not.toHaveBeenCalled();
		expect(copyButton()).toBeEnabled();
	});

	it('starts at the remembered resolution and caps the size by it', async () => {
		const { user } = await open({ resolution: 3 });
		expect(resolutionButton()).toHaveTextContent('3x');
		await retype(user, widthInput(), '3334{Enter}');
		expect(widthInput()).toHaveAccessibleDescription('Enter at most 3333 px.');
		expect(copyButton()).toBeDisabled();
	});

	it('Enter in a size box redraws and does not copy', async () => {
		const { renderOnce, onCopy, user } = await open();
		await retype(user, widthInput(), '800{Enter}');

		expect(renderOnce).toHaveBeenCalledWith({ width: 800, height: 500 }, 1);
		expect(onCopy).not.toHaveBeenCalled();
		expect(copyButton()).toBeInTheDocument();
	});

	it('Enter on the handle right after an arrow-key resize copies the new size', async () => {
		const { renderOnce, onCopy, user } = await open();
		screen.getByRole('button', { name: 'Resize plot' }).focus();
		await user.keyboard('{ArrowRight}{Enter}');

		await vi.waitFor(() => expect(renderOnce).toHaveBeenCalledWith({ width: 710, height: 500 }, 1));
		await act(async () => renders[0].result.complete(rendered({ width: 710, height: 500 }, 'resized')));

		await vi.waitFor(() => expect(onCopy).toHaveBeenCalledWith('resized'));
		expect(renderOnce).toHaveBeenCalledOnce();
	});

	it('Enter on Cancel closes without copying', async () => {
		const { renderOnce, onCopy, user } = await open();
		screen.getByRole('button', { name: 'Cancel' }).focus();
		await user.keyboard('{Enter}');

		await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument());
		expect(renderOnce).not.toHaveBeenCalled();
		expect(onCopy).not.toHaveBeenCalled();
	});

	it('Enter outside the size boxes copies', async () => {
		const { onCopy, user } = await open();
		// Not a button, so the dialog's own Enter handler copies rather than a button's.
		await user.click(screen.getByRole('img', { name: 'Plot preview' }));
		await user.keyboard('{Enter}');
		await act(async () => renders[0].result.complete(rendered({ width: 700, height: 500 }, 'drawn')));

		await vi.waitFor(() => expect(onCopy).toHaveBeenCalledOnce());
		expect(renders).toHaveLength(1);
	});
});
