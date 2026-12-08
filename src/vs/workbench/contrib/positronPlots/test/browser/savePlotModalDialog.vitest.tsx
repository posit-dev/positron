/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, screen } from '@testing-library/react';
import { userEvent, UserEvent } from '@testing-library/user-event';
import { Mock } from 'vitest';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { URI } from '../../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { IntrinsicSize, PlotUnit } from '../../../../services/languageRuntime/common/positronPlotComm.js';
import { IPositronModalDialogsService } from '../../../../services/positronModalDialogs/common/positronModalDialogs.js';
import { PlotRenderFormat } from '../../../../services/positronPlots/common/positronPlots.js';
import { IPlotSize, IPositronPlotSizingPolicy } from '../../../../services/positronPlots/common/sizingPolicy.js';
import { PlotSizingPolicyAuto } from '../../../../services/positronPlots/common/sizingPolicyAuto.js';
import { PlotSizingPolicyIntrinsic } from '../../../../services/positronPlots/common/sizingPolicyIntrinsic.js';
import { showCopyPlotModalDialog } from '../../browser/modalDialogs/copyPlotModalDialog.js';
import { showSavePlotModalDialog } from '../../browser/modalDialogs/savePlotModalDialog.js';
import { PdfSizeChoice } from '../../browser/modalDialogs/pdfPageSize.js';
import { SaveResolutionsConfigKey } from '../../browser/modalDialogs/saveResolution.js';
import { heightInput, pick, rendered, resolutionButton, retype, setupPlotDialog, widthInput } from '../vitest/plotDialogTestUtils.js';

// jsdom can't decode or draw images, so the resize is checked by what it is asked for.
const { resizeRasterImage } = vi.hoisted(() => ({
	resizeRasterImage: vi.fn((uri: string, pixels: IPlotSize) => Promise.resolve(`${uri}@${pixels.width}x${pixels.height}`)),
}));
vi.mock('../../browser/modalDialogs/resizeRasterImage.js', async importOriginal => ({
	...await importOriginal<typeof import('../../browser/modalDialogs/resizeRasterImage.js')>(),
	resizeRasterImage,
}));

const LOCK_NAME = 'Maintain aspect ratio';
const INTRINSIC_NAME = 'Use intrinsic size';

interface OpenOptions {
	policy?: IPositronPlotSizingPolicy;
	intrinsicSize?: IntrinsicSize;
	/** The last render's size; null for a plot that has not rendered at a size. */
	lastRenderSize?: IPlotSize | null;
	format?: PlotRenderFormat;
	suggestedResolution?: number;
	keepRatio?: boolean;
	scale?: number;
	/** The scale the last render was drawn at; defaults to the plot's scale. */
	lastRenderScale?: number;
	suggestedPdfSize?: PdfSizeChoice;
	/** The plot's language; defaults to R. */
	language?: string;
	/** The pixels per inch the kernel reported with the last render. */
	pixelsPerInch?: number;
}

/** Sets up the services and a fake plot client whose one-time renders the tests settle by hand. */
function setupSaveDialog() {
	const notifyError = vi.fn();
	const exists: Mock<(uri: URI) => Promise<boolean>> = vi.fn().mockResolvedValue(false);
	const promptChoice = { value: true };
	const ctx = createTestContainer()
		.withReactServices()
		.stub(IFileService, { exists })
		.stub(INotificationService, { error: notifyError })
		.stub(IPositronModalDialogsService, {
			// Answers the overwrite prompt as soon as the dialog listens.
			showModalDialogPrompt: () => ({
				onChoice: (listener: (choice: boolean) => unknown) => {
					listener(promptChoice.value);
					return { dispose: () => { } };
				},
				close: () => { },
			}),
		})
		.build();

	const { state, createClient } = setupPlotDialog(() => ctx.reactServices);

	beforeEach(() => {
		exists.mockResolvedValue(false);
		promptChoice.value = true;
	});

	afterEach(() => {
		(ctx.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SaveResolutionsConfigKey, undefined);
	});

	async function open(options: OpenOptions = {}) {
		const policy = options.policy ?? new PlotSizingPolicyAuto();
		const lastRenderSize = options.lastRenderSize === undefined ? { width: 700, height: 500 } : options.lastRenderSize;
		const { client, renderOnce } = createClient({ lastRenderSize: lastRenderSize ?? undefined, intrinsicSize: options.intrinsicSize, scale: options.scale, lastRenderScale: options.lastRenderScale, language: options.language, pixelsPerInch: options.pixelsPerInch });
		const onSave = vi.fn();
		const onKeepRatioChange = vi.fn();
		showSavePlotModalDialog({
			sizingPolicy: policy,
			plotClient: client,
			keepRatio: options.keepRatio ?? true,
			onKeepRatioChange,
			onSave,
			suggestedPath: URI.file('/tmp'),
			suggestedFormat: options.format ?? PlotRenderFormat.Svg,
			suggestedResolution: options.suggestedResolution,
			suggestedPdfSize: options.suggestedPdfSize,
		});
		// The modal renderer mounts the dialog asynchronously.
		expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument();
		return { renderOnce, onSave, onKeepRatioChange, user: userEvent.setup() };
	}

	/** Clicks Save, completes the draws it waits on, and waits for the save. */
	async function save(user: UserEvent, onSave: Mock) {
		const before = state.renders.length;
		await user.click(saveButton());
		// Save draws anew, or reuses a preview that is still drawing.
		const pending = state.renders.filter(render => !render.result.isSettled);
		await vi.waitFor(() => expect(state.renders.length > before || pending.length > 0).toBe(true));
		for (const [index, render] of state.renders.entries()) {
			if (!render.result.isSettled) {
				await act(async () => render.result.complete(rendered({ width: 1, height: 1 }, `drawn-${index}`)));
			}
		}
		await vi.waitFor(() => expect(onSave).toHaveBeenCalled());
	}

	return { ctx, state, createClient, notifyError, exists, promptChoice, open, save };
}

const saveButton = () => screen.getByRole('button', { name: 'Save' });
const cancelButton = () => screen.getByRole('button', { name: 'Cancel' });
async function close(user: UserEvent) {
	await user.click(cancelButton());
}

/** Turns the aspect ratio lock off if it is on, so width and height can be typed independently. */
async function unlockAspectRatio(user: UserEvent) {
	const lock = screen.queryByRole('checkbox', { name: LOCK_NAME, checked: true });
	if (lock) {
		await user.click(lock);
	}
}

async function typeSize(user: UserEvent, width: number, height: number) {
	await unlockAspectRatio(user);
	await retype(user, widthInput(), String(width));
	await retype(user, heightInput(), String(height));
}

const intrinsicSize: IntrinsicSize = { width: 6.3, height: 4.7, unit: PlotUnit.Inches, source: 'Matplotlib' };

describe('Save Plot dialog size', () => {
	const { createClient, open, save } = setupSaveDialog();

	describe('scale', () => {
		const scaleGroup = () => screen.getByRole('group', { name: /^Scale / });
		const increase = () => screen.getByRole('button', { name: 'Increase Scale' });

		it('saves an SVG at the plot\'s scale', async () => {
			const { renderOnce, onSave, user } = await open({ scale: 2 });

			expect(scaleGroup()).toHaveTextContent('2x');
			await save(user, onSave);

			expect(renderOnce).toHaveBeenLastCalledWith({ width: 700, height: 500 }, 1, PlotRenderFormat.Svg, { scale: 2 });
		});

		it('turns scale off for PDF, saves at 1, and brings the scale back for another format', async () => {
			const { renderOnce, onSave, user } = await open({ scale: 2, format: PlotRenderFormat.Png });

			await pick(user, 'Format', 'PDF');
			expect(scaleGroup()).toHaveTextContent('1x');
			expect(scaleGroup()).toHaveAccessibleDescription(/Scale doesn.t apply to PDF/);
			expect(increase()).toHaveAttribute('aria-disabled', 'true');

			await pick(user, 'Format', 'PNG');
			expect(scaleGroup()).toHaveTextContent('2x');
			expect(increase()).not.toHaveAttribute('aria-disabled');

			await pick(user, 'Format', 'PDF');
			await save(user, onSave);
			// A PDF page is drawn in inches, which scale doesn't apply to.
			expect(renderOnce).toHaveBeenLastCalledWith(expect.anything(), 1, PlotRenderFormat.Pdf, { unit: PlotUnit.Inches });
		});

		it('saves a scaled PNG at exactly the typed pixel size', async () => {
			const { onSave, user } = await open({ scale: 1.5, format: PlotRenderFormat.Png, suggestedResolution: 2 });

			await typeSize(user, 800, 600);
			await save(user, onSave);

			expect(resizeRasterImage).toHaveBeenCalledWith(expect.stringMatching(/^drawn-/), { width: 1600, height: 1200 }, expect.anything());
			expect(onSave.mock.calls[0][0].uri).toMatch(/@1600x1200$/);
		});

		it('does not resize an image saved at scale 1', async () => {
			const { onSave, user } = await open({ format: PlotRenderFormat.Png });

			await save(user, onSave);

			expect(resizeRasterImage).not.toHaveBeenCalled();
		});

		it('saves a scaled TIFF as drawn and says it can be a few pixels off', async () => {
			const { onSave, user } = await open({ scale: 2, format: PlotRenderFormat.Tiff });

			expect(screen.getByText('At this scale, a TIFF can be a few pixels off the size below.')).toBeInTheDocument();
			await save(user, onSave);

			expect(resizeRasterImage).not.toHaveBeenCalled();
		});

		it('turns scale off for the intrinsic size', async () => {
			const { renderOnce, user } = await open({ scale: 2, policy: new PlotSizingPolicyIntrinsic(), intrinsicSize, format: PlotRenderFormat.Png });

			expect(increase()).toHaveAttribute('aria-disabled', 'true');
			expect(renderOnce).toHaveBeenLastCalledWith(undefined, expect.any(Number), PlotRenderFormat.Png, { scale: 1 });
			await close(user);
		});

		it('starts at the scale the plot is shown at, like Copy, so leaving the intrinsic size keeps 1x', async () => {
			const { user } = await open({ scale: 2, lastRenderScale: 1, policy: new PlotSizingPolicyIntrinsic(), intrinsicSize, format: PlotRenderFormat.Png });

			await user.click(screen.getByRole('checkbox', { name: /intrinsic/i }));

			expect(scaleGroup()).toHaveTextContent('1x');
			await close(user);
		});
	});

	it('honors the typed size under the Auto policy', async () => {
		const { renderOnce, onSave, user } = await open();

		await typeSize(user, 3270, 1772);
		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith({ width: 3270, height: 1772 }, 1, PlotRenderFormat.Svg, { scale: 1 });
	});

	it('honors the typed size under the Intrinsic policy when Use intrinsic size is unticked', async () => {
		const { renderOnce, onSave, user } = await open({ policy: new PlotSizingPolicyIntrinsic(), intrinsicSize });

		await user.click(screen.getByRole('checkbox', { name: INTRINSIC_NAME }));
		await typeSize(user, 600, 400);
		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith({ width: 600, height: 400 }, 1, PlotRenderFormat.Svg, { scale: 1 });
	});

	it('offers no Use intrinsic size when the plot has no intrinsic size', async () => {
		const { user } = await open({ policy: new PlotSizingPolicyIntrinsic() });

		expect(screen.queryByRole('checkbox', { name: INTRINSIC_NAME })).not.toBeInTheDocument();
		expect(widthInput()).toBeEnabled();
		await close(user);
	});

	it('opens at 640 x 480 with keep-ratio off when the plot has no size and it was off last time', async () => {
		const { renderOnce, user } = await open({ lastRenderSize: null, keepRatio: false });

		expect(widthInput()).toHaveValue(640);
		expect(heightInput()).toHaveValue(480);
		expect(screen.getByRole('checkbox', { name: LOCK_NAME, checked: false })).toBeInTheDocument();
		expect(renderOnce).toHaveBeenCalledWith({ width: 640, height: 480 }, 1, PlotRenderFormat.Png, { scale: 1 });
		await close(user);
	});

	it('gives a tall plot a shorter frame than Copy does, so the buttons stay on screen', async () => {
		vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
		vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900);
		const tall = { width: 500, height: 2000 };
		const frameHeight = () => parseFloat(screen.getByTestId('plot-size-frame').style.height);

		await open({ lastRenderSize: tall });
		const saveHeight = frameHeight();
		PositronModalReactRenderer.disposeAll();

		showCopyPlotModalDialog({
			plotClient: createClient({ lastRenderSize: tall }).client,
			keepRatio: true,
			onKeepRatioChange: vi.fn(),
			onResolutionChange: vi.fn(),
			onCopy: vi.fn(),
		});
		expect(await screen.findByRole('button', { name: 'Copy' })).toBeInTheDocument();
		// Save has Directory, Name and Format rows that Copy does not.
		expect(saveHeight).toBeLessThan(frameHeight());
	});

	it('says the plot will be saved at the typed size when the preview is scaled down', async () => {
		const { user } = await open({ keepRatio: false });

		await retype(user, widthInput(), '2200{Enter}');

		expect(screen.getByText('Preview scaled down to fit. The plot will be saved at 2200 x 500.')).toBeInTheDocument();
		await close(user);
	});

	it('names the resolution in the scaled-down note for a raster format', async () => {
		const { user } = await open({ keepRatio: false, format: PlotRenderFormat.Png, suggestedResolution: 2 });

		await retype(user, widthInput(), '2200{Enter}');

		expect(screen.getByText('Preview scaled down to fit. The plot will be saved at 2200 x 500 (2x resolution).')).toBeInTheDocument();
		await close(user);
	});

	describe('aspect ratio lock', () => {
		// The fake plot is 700 x 500, an aspect ratio of 1.4.
		it('saves at the derived size while on', async () => {
			const { renderOnce, onSave, user } = await open();

			await retype(user, widthInput(), '1400');
			await save(user, onSave);

			expect(renderOnce).toHaveBeenCalledWith({ width: 1400, height: 1000 }, 1, PlotRenderFormat.Svg, { scale: 1 });
		});

		it('reports a change to the lock', async () => {
			const { onKeepRatioChange, user } = await open();

			await unlockAspectRatio(user);

			expect(onKeepRatioChange).toHaveBeenCalledWith(false);
			await close(user);
		});

	});
});

describe('Save Plot dialog drawing', () => {
	const { ctx, state, notifyError, exists, promptChoice, open, save } = setupSaveDialog();

	it('waits for a busy console and saves when it finishes', async () => {
		const { renderOnce, onSave, user } = await open();

		await user.click(saveButton());
		expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 1, PlotRenderFormat.Svg, { scale: 1 });
		await vi.waitFor(() => expect(screen.getByTestId('plot-size-status')).toHaveTextContent('Waiting for the console to finish...'));

		const render = state.renders[0];
		await act(async () => render.startedDeferred.complete());
		await act(async () => render.result.complete(rendered({ width: 700, height: 500 }, 'saved')));

		await vi.waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
			uri: 'saved',
			path: URI.file('/tmp/plot.svg'),
			format: PlotRenderFormat.Svg,
			resolution: undefined,
		})));
		expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
	});

	it('locks the directory, name and format while a save waits, and unlocks them when it fails', async () => {
		const { user } = await open();
		const directoryInput = () => screen.getByRole('textbox', { name: /Directory/ });
		// The Directory label wraps the Browse button too, so the button's name starts with it.
		const browseButton = () => screen.getByRole('button', { name: /^Directory/ });
		const nameInput = () => screen.getByRole('textbox', { name: 'Name' });
		const formatButton = () => screen.getByRole('button', { name: 'Format' });

		await user.click(saveButton());
		await vi.waitFor(() => expect(state.renders).toHaveLength(1));
		// The text boxes turn read-only rather than disabled, so a focused one keeps focus.
		expect(directoryInput()).toHaveAttribute('readonly');
		expect(browseButton()).toBeDisabled();
		expect(nameInput()).toHaveAttribute('readonly');
		expect(formatButton()).toBeDisabled();

		await act(async () => state.renders[0].result.error(new Error('kernel went away')));
		await vi.waitFor(() => expect(nameInput()).not.toHaveAttribute('readonly'));
		expect(directoryInput()).not.toHaveAttribute('readonly');
		expect(browseButton()).toBeEnabled();
		expect(formatButton()).toBeEnabled();
		await close(user);
	});

	it('holds the size while a save waits, and frees it when the save fails', async () => {
		const { user } = await open();

		// From the keyboard, as a press that drops focus hurts keyboard users most.
		saveButton().focus();
		await user.keyboard('{Enter}');
		await vi.waitFor(() => expect(state.renders).toHaveLength(1));
		expect(widthInput()).toHaveAttribute('readonly');
		// Save stays focusable while busy: a natively disabled button drops focus in a browser,
		// which jsdom does not model, so check the native attribute is absent.
		expect(saveButton()).toHaveAttribute('aria-disabled', 'true');
		expect(saveButton()).toBeEnabled();
		expect(saveButton()).toHaveFocus();

		await act(async () => state.renders[0].result.error(new Error('kernel went away')));
		await vi.waitFor(() => expect(widthInput()).not.toHaveAttribute('readonly'));
		expect(saveButton()).not.toHaveAttribute('aria-disabled');
		expect(saveButton()).toHaveFocus();
		await close(user);
	});

	it('turns Save off while the name is empty', async () => {
		const { user } = await open();

		await user.clear(screen.getByRole('textbox', { name: 'Name' }));

		expect(saveButton()).toBeDisabled();
		await close(user);
	});

	it('Enter does not save while the name is empty', async () => {
		const { renderOnce, user } = await open();

		await user.clear(screen.getByRole('textbox', { name: 'Name' }));
		// Not a button, so the dialog's own Enter handler runs.
		await user.click(screen.getByRole('img', { name: 'Plot preview' }));
		await user.keyboard('{Enter}');

		expect(exists).not.toHaveBeenCalled();
		expect(renderOnce).not.toHaveBeenCalled();
		await close(user);
	});

	it('turns Save off for a directory that does not exist', async () => {
		const { user } = await open();

		await user.type(screen.getByRole('textbox', { name: /Directory/ }), 'x');

		expect(await screen.findByText('Path does not exist.')).toBeInTheDocument();
		expect(saveButton()).toBeDisabled();
		await close(user);
	});

	it('asks to overwrite only once when Save is pressed twice', async () => {
		// Holds the file check open so the second press lands before the first one draws.
		let fileExists!: (value: boolean) => void;
		exists.mockReturnValue(new Promise(resolve => fileExists = resolve));
		const showPrompt = vi.spyOn(ctx.get(IPositronModalDialogsService), 'showModalDialogPrompt');
		const { renderOnce, user } = await open();

		await user.click(saveButton());
		await user.click(saveButton());
		await act(async () => fileExists(true));

		await vi.waitFor(() => expect(renderOnce).toHaveBeenCalledTimes(1));
		expect(showPrompt).toHaveBeenCalledTimes(1);
		await close(user);
	});

	it('cancel stops a waiting save', async () => {
		const { onSave, user } = await open();

		await user.click(saveButton());
		await vi.waitFor(() => expect(state.renders).toHaveLength(1));
		await user.click(cancelButton());

		expect(state.renders[0].cancel).toHaveBeenCalled();
		expect(onSave).not.toHaveBeenCalled();
	});

	it('previews and saves at the intrinsic size with no size', async () => {
		vi.spyOn(mainWindow, 'devicePixelRatio', 'get').mockReturnValue(2);
		const { renderOnce, onSave, user } = await open({
			policy: new PlotSizingPolicyIntrinsic(), intrinsicSize, lastRenderSize: null, format: PlotRenderFormat.Png,
		});

		expect(renderOnce).toHaveBeenCalledWith(undefined, 2, PlotRenderFormat.Png, { scale: 1 });
		expect(screen.getByRole('checkbox', { name: INTRINSIC_NAME, checked: true })).toBeInTheDocument();
		const width = screen.getByRole('textbox', { name: 'Width' });
		const height = screen.getByRole('textbox', { name: 'Height' });
		expect(width).toHaveAttribute('readonly');
		expect(width).toHaveValue('6.3 in');
		expect(height).toHaveAttribute('readonly');
		expect(height).toHaveValue('4.7 in');

		await save(user, onSave);
		// The PNG save reuses the intrinsic preview, already drawn at the save resolution.
		expect(renderOnce).toHaveBeenCalledTimes(1);
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ resolution: 2 }));
	});

	// The frame shows the intrinsic size in pixels. The test container caps the frame at 100 px,
	// so the plot is 0.4 x 0.3 in to show unscaled.
	it.each([
		['the reported pixels per inch', 'python', 200, '80px', '60px'],
		['R\'s 96 without a reported value', 'r', undefined, '38px', '29px'],
	])('Use intrinsic size shows pixels at %s', async (_name, language, pixelsPerInch, width, height) => {
		const { user } = await open({
			policy: new PlotSizingPolicyIntrinsic(), lastRenderSize: null, format: PlotRenderFormat.Png, language, pixelsPerInch,
			intrinsicSize: { width: 0.4, height: 0.3, unit: PlotUnit.Inches, source: 'Matplotlib' },
		});

		expect(screen.getByTestId('plot-size-frame')).toHaveStyle({ width, height });
		await close(user);
	});

	it('Enter in a fixed intrinsic size box saves', async () => {
		const { onSave, user } = await open({ policy: new PlotSizingPolicyIntrinsic(), intrinsicSize, format: PlotRenderFormat.Png });
		await act(async () => state.renders[0].result.complete(rendered({ width: 1, height: 1 }, 'drawn')));

		await user.click(screen.getByRole('textbox', { name: 'Width' }));
		await user.keyboard('{Enter}');

		await vi.waitFor(() => expect(onSave).toHaveBeenCalled());
	});

	it('turns Save off when the plot fails to draw at its intrinsic size', async () => {
		const { user } = await open({ policy: new PlotSizingPolicyIntrinsic(), intrinsicSize });

		await act(async () => state.renders[0].result.error(new Error('bad size')));

		await vi.waitFor(() => expect(saveButton()).toBeDisabled());
		await close(user);
	});

	it('ticking Use intrinsic size cancels a sized preview that is still drawing', async () => {
		const { renderOnce, user } = await open({ policy: new PlotSizingPolicyIntrinsic(), intrinsicSize });
		expect(renderOnce).toHaveBeenLastCalledWith(undefined, 1, PlotRenderFormat.Png, { scale: 1 });

		await user.click(screen.getByRole('checkbox', { name: INTRINSIC_NAME }));
		expect(renderOnce).toHaveBeenLastCalledWith({ width: 700, height: 500 }, 1, PlotRenderFormat.Png, { scale: 1 });
		const sized = state.renders[1];
		await act(async () => sized.startedDeferred.complete());

		await user.click(screen.getByRole('checkbox', { name: INTRINSIC_NAME }));
		expect(sized.cancel).toHaveBeenCalled();
		expect(renderOnce).toHaveBeenLastCalledWith(undefined, 1, PlotRenderFormat.Png, { scale: 1 });
		expect(renderOnce).toHaveBeenCalledTimes(3);
		await close(user);
	});

	it('does not preview a size over the limit when Use intrinsic size is unticked', async () => {
		(ctx.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SaveResolutionsConfigKey, [1, 4]);
		const { renderOnce, user } = await open({
			policy: new PlotSizingPolicyIntrinsic(), intrinsicSize, lastRenderSize: { width: 3000, height: 2000 }, format: PlotRenderFormat.Png,
		});

		// At 4x the largest size is 2500, so the committed 3000 x 2000 is now over it.
		await pick(user, 'Resolution', '4x');
		await user.click(screen.getByRole('checkbox', { name: INTRINSIC_NAME }));

		expect(renderOnce).not.toHaveBeenCalledWith({ width: 3000, height: 2000 }, expect.anything());
		expect(widthInput()).toHaveAccessibleDescription('Enter at most 2500 px.');
		expect(saveButton()).toBeDisabled();
		await close(user);
	});

	it('draws again for SVG instead of reusing a preview of the same size', async () => {
		const { renderOnce, onSave, user } = await open({ keepRatio: false });

		await retype(user, widthInput(), '800{Enter}');
		expect(renderOnce).toHaveBeenLastCalledWith({ width: 800, height: 500 }, 1, PlotRenderFormat.Png, { scale: 1 });
		await act(async () => state.renders[0].result.complete(rendered({ width: 800, height: 500 }, 'preview')));

		await save(user, onSave);
		expect(renderOnce).toHaveBeenLastCalledWith({ width: 800, height: 500 }, 1, PlotRenderFormat.Svg, { scale: 1 });
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ uri: 'drawn-1' }));
	});

	it('does not draw when the overwrite prompt is cancelled', async () => {
		exists.mockResolvedValue(true);
		promptChoice.value = false;
		const { renderOnce, onSave, user } = await open();

		await user.click(saveButton());

		await vi.waitFor(() => expect(exists).toHaveBeenCalledWith(URI.file('/tmp/plot.svg')));
		expect(renderOnce).not.toHaveBeenCalled();
		expect(onSave).not.toHaveBeenCalled();
		expect(saveButton()).toBeInTheDocument();
		await close(user);
	});

	it('shows a failed draw in a toast', async () => {
		const { onSave, user } = await open();

		await user.click(saveButton());
		await vi.waitFor(() => expect(state.renders).toHaveLength(1));
		await act(async () => state.renders[0].result.error(new Error('kernel went away')));

		await vi.waitFor(() => expect(notifyError).toHaveBeenCalledWith('Error saving plot: The plot could not be drawn at 700 x 500.'));
		expect(onSave).not.toHaveBeenCalled();
		await close(user);
	});

	it('stays open and reports a file that could not be written', async () => {
		const { onSave, user } = await open();
		onSave.mockRejectedValueOnce(new Error('disk full'));

		await save(user, onSave);

		await vi.waitFor(() => expect(notifyError).toHaveBeenCalledWith('Error saving plot: disk full'));
		expect(saveButton()).toBeEnabled();
		await close(user);
	});
});

describe('Save Plot dialog resolution', () => {
	const { ctx, open, save } = setupSaveDialog();

	beforeEach(() => {
		// A Windows-style fractional screen density, which rounds up to 2x.
		vi.spyOn(mainWindow, 'devicePixelRatio', 'get').mockReturnValue(1.25);
	});

	it('starts at the screen density rounded up and saves at it without remembering it', async () => {
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Png });

		// The fake plot is 700 x 500.
		expect(resolutionButton()).toHaveTextContent('2x');
		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 2, PlotRenderFormat.Png, { scale: 1 });
		// Saved at the default, which is reported as not picked, so it isn't remembered: a 1x
		// default on a 1x monitor must not stick when the window moves to a 2x screen.
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ resolution: 2, resolutionPicked: false }));
	});

	it('saves at a picked resolution and reports it', async () => {
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Jpeg });

		await pick(user, 'Resolution', '3x');
		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 3, PlotRenderFormat.Jpeg, { scale: 1 });
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ resolution: 3, resolutionPicked: true }));
	});

	it('starts at the remembered resolution', async () => {
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Png, suggestedResolution: 3 });

		expect(resolutionButton()).toHaveTextContent('3x');
		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 3, PlotRenderFormat.Png, { scale: 1 });
	});

	it('ignores a remembered resolution that the setting no longer offers', async () => {
		(ctx.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SaveResolutionsConfigKey, [1, 2, 6]);
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Png, suggestedResolution: 4 });

		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 2, PlotRenderFormat.Png, { scale: 1 });
	});

	it('offers the resolutions from the setting', async () => {
		(ctx.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SaveResolutionsConfigKey, [1.5, 6]);
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Png });

		expect(resolutionButton()).toHaveTextContent('1.5x');
		await pick(user, 'Resolution', '6x');
		await save(user, onSave);

		// The PNG save reuses the preview drawn at 6x for the new resolution.
		expect(renderOnce.mock.calls.filter(call => call[1] === 6)).toEqual([
			[{ width: 700, height: 500 }, 6, PlotRenderFormat.Png, { scale: 1 }],
		]);
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ resolution: 6 }));
	});

	it('is hidden for vector formats', async () => {
		const { user } = await open({ format: PlotRenderFormat.Svg });

		expect(screen.queryByRole('button', { name: 'Resolution' })).not.toBeInTheDocument();
		await close(user);
	});

	it('saves a vector format at 1 without reporting a resolution', async () => {
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Png });

		await pick(user, 'Resolution', '3x');
		await pick(user, 'Format', 'SVG');
		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 1, PlotRenderFormat.Svg, { scale: 1 });
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ resolution: undefined }));
	});
});

describe('Save Plot dialog PDF page', () => {
	const { open, save } = setupSaveDialog();

	const sizeButton = () => screen.getByRole('button', { name: 'Size' });
	const radio = (name: string) => screen.getByRole('radio', { name });

	// The fake plot last rendered at 700 x 500 px. R draws at 96 px per inch, so the Plot Pane
	// page is 7.29 x 5.21 in; Python draws at 100 px per inch, so it is 7 x 5 in.
	it('opens on the Plot Pane page in inches at the kernel\'s pixels per inch', async () => {
		const { user } = await open({ format: PlotRenderFormat.Pdf });

		expect(sizeButton()).toHaveTextContent('Plot Pane');
		expect(radio('Landscape')).toBeChecked();
		expect(widthInput()).toHaveValue(7.29);
		expect(heightInput()).toHaveValue(5.21);
		await close(user);
	});

	it('opens a Python plot at 7 x 5 in', async () => {
		const { user } = await open({ format: PlotRenderFormat.Pdf, language: 'python' });

		expect(widthInput()).toHaveValue(7);
		expect(heightInput()).toHaveValue(5);
		await close(user);
	});

	// Letter landscape is 11 x 8.5 in: 1056 x 816 px at R's 96 px per inch.
	it('previews a preset as a PNG at the kernel\'s pixels per inch and saves it in inches', async () => {
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Pdf });

		await pick(user, 'Size', 'Letter');

		expect(widthInput()).toHaveValue(11);
		expect(heightInput()).toHaveValue(8.5);
		await vi.waitFor(() => expect(renderOnce).toHaveBeenCalledWith({ width: 1056, height: 816 }, 1, PlotRenderFormat.Png, { scale: 1 }));
		await save(user, onSave);
		expect(renderOnce).toHaveBeenCalledWith({ width: 11, height: 8.5 }, 1, PlotRenderFormat.Pdf, { unit: PlotUnit.Inches });
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ pdfSize: { preset: 'letter', orientation: 'landscape' } }));
	});

	it('PDF Plot Pane preset uses the kernel-reported pixels per inch', async () => {
		const { user } = await open({ format: PlotRenderFormat.Pdf, language: 'python', pixelsPerInch: 200 });

		expect(widthInput()).toHaveValue(3.5);
		expect(heightInput()).toHaveValue(2.5);
		await close(user);
	});

	// Letter landscape is 11 x 8.5 in: 2200 x 1700 px at 200 px per inch.
	it('PDF preview renders at inches x reported pixels per inch', async () => {
		const { renderOnce, user } = await open({ format: PlotRenderFormat.Pdf, language: 'python', pixelsPerInch: 200 });

		await pick(user, 'Size', 'Letter');

		await vi.waitFor(() => expect(renderOnce).toHaveBeenCalledWith({ width: 2200, height: 1700 }, 1, PlotRenderFormat.Png, { scale: 1 }));
		await close(user);
	});

	// Letter landscape is 1100 x 850 px at Python's 100 px per inch.
	it('previews a Python preset at 100 px per inch', async () => {
		const { renderOnce, user } = await open({ format: PlotRenderFormat.Pdf, language: 'python' });

		await pick(user, 'Size', 'Letter');

		await vi.waitFor(() => expect(renderOnce).toHaveBeenCalledWith({ width: 1100, height: 850 }, 1, PlotRenderFormat.Png, { scale: 1 }));
		await close(user);
	});

	it('turns a preset page with the orientation', async () => {
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Pdf });

		await pick(user, 'Size', 'Letter');
		await user.click(radio('Portrait'));

		expect(widthInput()).toHaveValue(8.5);
		expect(heightInput()).toHaveValue(11);
		await save(user, onSave);
		expect(renderOnce).toHaveBeenCalledWith({ width: 8.5, height: 11 }, 1, PlotRenderFormat.Pdf, { unit: PlotUnit.Inches });
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ pdfSize: { preset: 'letter', orientation: 'portrait' } }));
	});

	it('switches Size to Custom when a size is typed', async () => {
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Pdf, keepRatio: false });

		await pick(user, 'Size', 'A5');
		await retype(user, widthInput(), '3.5{Enter}');

		expect(sizeButton()).toHaveTextContent('Custom');
		await save(user, onSave);
		// A5 landscape is 8.27 x 5.83 in.
		expect(renderOnce).toHaveBeenCalledWith({ width: 3.5, height: 5.83 }, 1, PlotRenderFormat.Pdf, { unit: PlotUnit.Inches });
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
			pdfSize: { preset: 'custom', orientation: 'portrait', width: 3.5, height: 5.83 },
		}));
	});

	// A page has no on-screen size to be scaled down from: the preview is always a picture of it.
	it('never says the preview of a page is scaled', async () => {
		const { user } = await open({ format: PlotRenderFormat.Pdf });

		await pick(user, 'Size', 'Letter');

		expect(widthInput()).toHaveValue(11);
		expect(screen.queryByText(/Preview scaled/)).not.toBeInTheDocument();
		await close(user);
	});

	// Save commits a size still being typed, so the page it remembers is that custom size.
	it('remembers a custom page when Save is pressed while a size is being typed', async () => {
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Pdf, keepRatio: false });

		await pick(user, 'Size', 'Letter');
		await retype(user, widthInput(), '3.5');
		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith({ width: 3.5, height: 8.5 }, 1, PlotRenderFormat.Pdf, { unit: PlotUnit.Inches });
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
			pdfSize: { preset: 'custom', orientation: 'portrait', width: 3.5, height: 8.5 },
		}));
	});

	it('opens on a remembered page', async () => {
		const { user } = await open({ format: PlotRenderFormat.Pdf, suggestedPdfSize: { preset: 'a4', orientation: 'portrait' } });

		expect(sizeButton()).toHaveTextContent('A4');
		expect(radio('Portrait')).toBeChecked();
		expect(widthInput()).toHaveValue(8.27);
		expect(heightInput()).toHaveValue(11.69);
		await close(user);
	});

	it('keeps the pixel size when switching through PDF and back', async () => {
		const { user } = await open({ format: PlotRenderFormat.Png, keepRatio: false });

		await retype(user, widthInput(), '900{Enter}');
		await pick(user, 'Format', 'PDF');
		await pick(user, 'Format', 'PNG');

		expect(widthInput()).toHaveValue(900);
		expect(heightInput()).toHaveValue(500);
		await close(user);
	});

	it('turns the page controls off and saves at the intrinsic size', async () => {
		const { renderOnce, onSave, user } = await open({
			policy: new PlotSizingPolicyIntrinsic(), intrinsicSize, format: PlotRenderFormat.Pdf,
		});

		expect(sizeButton()).toBeDisabled();
		expect(radio('Portrait')).toBeDisabled();
		await save(user, onSave);
		expect(renderOnce).toHaveBeenCalledWith(undefined, 1, PlotRenderFormat.Pdf, { scale: 1 });
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ pdfSize: undefined }));
	});
});
