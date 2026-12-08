/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { mainWindow } from '../../../../../base/browser/window.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { IntrinsicSize, PlotUnit } from '../../../../services/languageRuntime/common/positronPlotComm.js';
import { PlotRenderFormat } from '../../../../services/positronPlots/common/positronPlots.js';
import { IPlotSize } from '../../../../services/positronPlots/common/sizingPolicy.js';
import { showCopyPlotModalDialog } from '../../browser/modalDialogs/copyPlotModalDialog.js';
import { heightInput, pick, rendered, resolutionButton, retype, setupPlotDialog, widthInput } from '../vitest/plotDialogTestUtils.js';

// jsdom can't decode or draw images, so the resize is checked by what it is asked for.
const { resizeRasterImage } = vi.hoisted(() => ({
	resizeRasterImage: vi.fn((uri: string, pixels: IPlotSize) => Promise.resolve(`${uri}@${pixels.width}x${pixels.height}`)),
}));
vi.mock('../../browser/modalDialogs/resizeRasterImage.js', async importOriginal => ({
	...await importOriginal<typeof import('../../browser/modalDialogs/resizeRasterImage.js')>(),
	resizeRasterImage,
}));

describe('Copy Plot dialog', () => {
	const notifyError = vi.fn();
	const ctx = createTestContainer()
		.withReactServices()
		.stub(INotificationService, { error: notifyError })
		.build();

	const { state, createClient } = setupPlotDialog(() => ctx.reactServices);

	async function open(options: { lastRenderSize?: IPlotSize; intrinsicSize?: IntrinsicSize; resolution?: number; language?: string; pixelsPerInch?: number; scale?: number; lastRenderScale?: number } = {}) {
		const { client, renderOnce } = createClient({
			lastRenderSize: 'lastRenderSize' in options ? options.lastRenderSize : { width: 700, height: 500 },
			intrinsicSize: options.intrinsicSize,
			language: options.language,
			pixelsPerInch: options.pixelsPerInch,
			scale: options.scale,
			lastRenderScale: options.lastRenderScale,
		});
		const onCopy = vi.fn(async (_uri: string) => { });
		const onResolutionChange = vi.fn();
		showCopyPlotModalDialog({ plotClient: client, keepRatio: false, onKeepRatioChange: vi.fn(), resolution: options.resolution, onResolutionChange, onCopy });
		// The modal renderer mounts the dialog asynchronously.
		expect(await screen.findByRole('button', { name: 'Copy' })).toBeInTheDocument();
		return { renderOnce, onCopy, onResolutionChange, user: userEvent.setup() };
	}

	const copyButton = () => screen.getByRole('button', { name: 'Copy' });
	describe('scale', () => {
		it('starts at the scale the plot is shown at, and copies at a new one at the exact size', async () => {
			const { renderOnce, onCopy, user } = await open({ scale: 1.5 });
			// The last render is the plot at its size and scale, so it is the preview.
			expect(screen.getByRole('group', { name: /^Scale / })).toHaveAccessibleName('Scale 1.5x');
			expect(renderOnce).not.toHaveBeenCalled();

			await user.click(screen.getByRole('button', { name: 'Increase Scale' }));
			expect(renderOnce).toHaveBeenLastCalledWith({ width: 700, height: 500 }, 1, PlotRenderFormat.Png, { scale: 1.75 });

			await user.click(copyButton());
			await act(async () => state.renders.at(-1)!.result.complete(rendered({ width: 700, height: 500 }, 'scaled', 1.75)));
			await vi.waitFor(() => expect(onCopy).toHaveBeenCalledWith('scaled@700x500'));
			// Copy reused the preview's draw.
			expect(renderOnce).toHaveBeenCalledTimes(1);
		});

		it('starts at 1x for a scaled plot shown unscaled at its intrinsic size', async () => {
			await open({ scale: 1.5, lastRenderScale: 1 });

			expect(screen.getByRole('group', { name: /^Scale / })).toHaveAccessibleName('Scale 1x');
		});

		it('stops at the smallest and largest scale, keeping focus on the button', async () => {
			const { user } = await open({ scale: 0.25 });
			const increase = screen.getByRole('button', { name: 'Increase Scale' });
			expect(screen.getByRole('button', { name: 'Decrease Scale' })).toHaveAttribute('aria-disabled', 'true');
			increase.focus();
			for (let i = 0; i < 16; i++) {
				await user.keyboard('{Enter}');
			}
			expect(screen.getByRole('group', { name: /^Scale / })).toHaveAccessibleName('Scale 4x');
			// A natively disabled button would drop the focus in a browser (jsdom keeps it).
			expect(increase).toHaveAttribute('aria-disabled', 'true');
			expect(increase).toBeEnabled();
		});
	});

	it('opens at the last render size without drawing', async () => {
		const { renderOnce } = await open();
		expect(widthInput()).toHaveValue(700);
		expect(heightInput()).toHaveValue(500);
		expect(renderOnce).not.toHaveBeenCalled();
	});

	it('opens at the intrinsic size without a last render', async () => {
		// A Python plot with no reported pixels per inch falls back to matplotlib's 100.
		await open({ lastRenderSize: undefined, language: 'python', intrinsicSize: { width: 6, height: 4, unit: PlotUnit.Inches, source: 'Matplotlib' } });
		expect(widthInput()).toHaveValue(600);
		expect(heightInput()).toHaveValue(400);
	});

	it('opens at the intrinsic size at the reported pixels per inch', async () => {
		await open({ lastRenderSize: undefined, language: 'python', pixelsPerInch: 200, intrinsicSize: { width: 6, height: 4, unit: PlotUnit.Inches, source: 'Matplotlib' } });
		expect(widthInput()).toHaveValue(1200);
		expect(heightInput()).toHaveValue(800);
	});

	it('opens an R intrinsic size at 96 px per inch without a reported value', async () => {
		await open({ lastRenderSize: undefined, language: 'r', intrinsicSize: { width: 6, height: 4, unit: PlotUnit.Inches, source: 'Quarto' } });
		expect(widthInput()).toHaveValue(576);
		expect(heightInput()).toHaveValue(384);
	});

	it('opens at 640 x 480 without any known size and draws a preview', async () => {
		const { renderOnce } = await open({ lastRenderSize: undefined });
		expect(widthInput()).toHaveValue(640);
		expect(heightInput()).toHaveValue(480);
		expect(renderOnce).toHaveBeenCalledWith({ width: 640, height: 480 }, 1, PlotRenderFormat.Png, { scale: 1 });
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
			expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 2, PlotRenderFormat.Png, { scale: 1 });
			expect(onResolutionChange).not.toHaveBeenCalled();
			expect(resolutionButton()).toBeDisabled();
		});

		it('a new resolution redraws the preview, and Copy reuses that redraw', async () => {
			const { renderOnce, onCopy, onResolutionChange, user } = await open();
			await retype(user, widthInput(), '800{Enter}');
			await act(async () => state.renders[0].result.complete({ ...rendered({ width: 800, height: 500 }, 'preview-2x'), pixel_ratio: 2 }));

			await pick(user, 'Resolution', '1x');
			expect(onResolutionChange).toHaveBeenCalledWith(1);
			await user.click(copyButton());

			expect(renderOnce).toHaveBeenLastCalledWith({ width: 800, height: 500 }, 1, PlotRenderFormat.Png, { scale: 1 });
			expect(state.renders).toHaveLength(2);
			const previewRedraw = state.renders[1];
			await act(async () => previewRedraw.result.complete(rendered({ width: 800, height: 500 }, 'redraw-1x')));
			await vi.waitFor(() => expect(onCopy).toHaveBeenCalledWith('redraw-1x'));
		});

		it('a new resolution redraws a size that failed at the old one', async () => {
			const { renderOnce, user } = await open();
			await retype(user, widthInput(), '800{Enter}');
			await act(async () => state.renders[0].result.error(new Error('too big')));
			await vi.waitFor(() => expect(copyButton()).toBeDisabled());

			await pick(user, 'Resolution', '1x');
			expect(renderOnce).toHaveBeenLastCalledWith({ width: 800, height: 500 }, 1, PlotRenderFormat.Png, { scale: 1 });
			await act(async () => state.renders[1].result.complete(rendered({ width: 800, height: 500 }, 'preview-1x')));
			await vi.waitFor(() => expect(copyButton()).toBeEnabled());
		});
	});

	it('copy uses the preview when it matches', async () => {
		const { renderOnce, onCopy, user } = await open();
		await retype(user, widthInput(), '800{Enter}');
		expect(renderOnce).toHaveBeenCalledWith({ width: 800, height: 500 }, 1, PlotRenderFormat.Png, { scale: 1 });
		await act(async () => state.renders[0].result.complete(rendered({ width: 800, height: 500 }, 'preview')));

		await user.click(copyButton());

		await vi.waitFor(() => expect(onCopy).toHaveBeenCalledWith('preview'));
		expect(renderOnce).toHaveBeenCalledOnce();
		expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
	});

	it('copy reuses an in-flight preview of the same size', async () => {
		const { renderOnce, onCopy, user } = await open();
		await retype(user, widthInput(), '800{Enter}');

		await user.click(copyButton());
		await act(async () => state.renders[0].result.complete(rendered({ width: 800, height: 500 }, 'in-flight')));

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
		expect(renderOnce).toHaveBeenCalledWith({ width: 500, height: 400 }, 1, PlotRenderFormat.Png, { scale: 1 });
		await act(async () => state.renders[0].result.complete(rendered({ width: 500, height: 400 }, 'typed')));
		await vi.waitFor(() => expect(onCopy).toHaveBeenCalledWith('typed'));
	});

	it('copy draws at the chosen size when no preview matches', async () => {
		const { renderOnce, onCopy, user } = await open();

		await user.click(copyButton());
		expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 1, PlotRenderFormat.Png, { scale: 1 });
		await act(async () => state.renders[0].result.complete(rendered({ width: 700, height: 500 }, 'drawn')));

		await vi.waitFor(() => expect(onCopy).toHaveBeenCalledWith('drawn'));
		expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
	});

	it('a failed draw shows an error, keeps the dialog open and redraws the preview', async () => {
		const { renderOnce, onCopy, user } = await open();

		await user.click(copyButton());
		await act(async () => state.renders[0].result.error(new Error('kernel went away')));

		// The runtime's error (often a backtrace) stays out of the toast.
		await vi.waitFor(() => expect(notifyError).toHaveBeenCalledWith('Error copying plot: The plot could not be drawn at 700 x 500.'));
		expect(onCopy).not.toHaveBeenCalled();
		expect(copyButton()).toBeEnabled();
		expect(renderOnce).toHaveBeenCalledTimes(2);
		expect(renderOnce).toHaveBeenLastCalledWith({ width: 700, height: 500 }, 1, PlotRenderFormat.Png, { scale: 1 });
	});

	it('a failed clipboard write shows its error and keeps the dialog open', async () => {
		const { onCopy, user } = await open();
		onCopy.mockRejectedValueOnce(new Error('clipboard denied'));

		await user.click(copyButton());
		await act(async () => state.renders[0].result.complete(rendered({ width: 700, height: 500 }, 'drawn')));

		await vi.waitFor(() => expect(notifyError).toHaveBeenCalledWith('Error copying plot: clipboard denied'));
		expect(copyButton()).toBeEnabled();
	});

	it('Cancel during a copy cancels the draw', async () => {
		const { onCopy, user } = await open();
		await user.click(copyButton());
		await user.click(screen.getByRole('button', { name: 'Cancel' }));

		expect(state.renders[0].cancel).toHaveBeenCalled();
		expect(onCopy).not.toHaveBeenCalled();
	});

	it('a failed copy of an in-flight preview does not draw that size again', async () => {
		const { renderOnce, user } = await open();
		await retype(user, widthInput(), '800{Enter}');

		await user.click(copyButton());
		await act(async () => state.renders[0].result.error(new Error('too big')));

		await vi.waitFor(() => expect(notifyError).toHaveBeenCalled());
		expect(renderOnce).toHaveBeenCalledOnce();
	});

	it('a draw cancelled because the plot closed shows no error', async () => {
		const { onCopy, user } = await open();

		await user.click(copyButton());
		act(() => state.closeEmitter.fire());
		await act(async () => state.renders[0].result.error(new CancellationError()));

		await vi.waitFor(() => expect(copyButton()).toBeDisabled());
		expect(notifyError).not.toHaveBeenCalled();
		expect(onCopy).not.toHaveBeenCalled();
	});

	it('a draw cancelled while the plot stays open, e.g. the console exited, shows an error', async () => {
		const { onCopy, user } = await open();

		await user.click(copyButton());
		await act(async () => state.renders[0].result.error(new CancellationError()));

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

		expect(renderOnce).toHaveBeenCalledWith({ width: 800, height: 500 }, 1, PlotRenderFormat.Png, { scale: 1 });
		expect(onCopy).not.toHaveBeenCalled();
		expect(copyButton()).toBeInTheDocument();
	});

	it('Enter on the handle right after an arrow-key resize copies the new size', async () => {
		const { renderOnce, onCopy, user } = await open();
		screen.getByRole('button', { name: 'Resize plot' }).focus();
		await user.keyboard('{ArrowRight}{Enter}');

		await vi.waitFor(() => expect(renderOnce).toHaveBeenCalledWith({ width: 710, height: 500 }, 1, PlotRenderFormat.Png, { scale: 1 }));
		await act(async () => state.renders[0].result.complete(rendered({ width: 710, height: 500 }, 'resized')));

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
		await act(async () => state.renders[0].result.complete(rendered({ width: 700, height: 500 }, 'drawn')));

		await vi.waitFor(() => expect(onCopy).toHaveBeenCalledOnce());
		expect(state.renders).toHaveLength(1);
	});
});
