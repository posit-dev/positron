/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, screen } from '@testing-library/react';
import { userEvent, UserEvent } from '@testing-library/user-event';
import { Mock } from 'vitest';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { PositronReactServices } from '../../../../../base/browser/positronReactServices.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { PlotClientInstance } from '../../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { IntrinsicSize, PlotUnit } from '../../../../services/languageRuntime/common/positronPlotComm.js';
import { IPositronModalDialogsService } from '../../../../services/positronModalDialogs/common/positronModalDialogs.js';
import { PlotRenderFormat, ZoomLevel } from '../../../../services/positronPlots/common/positronPlots.js';
import { IPlotSize, IPositronPlotSizingPolicy } from '../../../../services/positronPlots/common/sizingPolicy.js';
import { PlotSizingPolicyAuto } from '../../../../services/positronPlots/common/sizingPolicyAuto.js';
import { PlotSizingPolicyCustom } from '../../../../services/positronPlots/common/sizingPolicyCustom.js';
import { PlotSizingPolicyIntrinsic } from '../../../../services/positronPlots/common/sizingPolicyIntrinsic.js';
import { showCopyPlotModalDialog } from '../../browser/modalDialogs/copyPlotModalDialog.js';
import { showSavePlotModalDialog } from '../../browser/modalDialogs/savePlotModalDialog.js';
import { SaveResolutionsConfigKey } from '../../browser/modalDialogs/saveResolution.js';
import { FakeRender, rendered } from './fakeRender.js';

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

	// The dialog renders itself through its own PositronModalReactRenderer; this only sets up the services.
	setupRTLRenderer(() => ctx.reactServices);

	const state = {
		closeEmitter: new Emitter<void>(),
		renders: [] as FakeRender[],
	};

	beforeEach(() => {
		state.closeEmitter = new Emitter<void>();
		// PositronModalReactRenderer reads the services singleton to find its container.
		PositronReactServices.services = ctx.reactServices;
		state.renders = [];
		exists.mockResolvedValue(false);
		promptChoice.value = true;
	});

	afterEach(() => {
		PositronModalReactRenderer.disposeAll();
		state.closeEmitter.dispose();
	});

	async function open(options: OpenOptions = {}) {
		const policy = options.policy ?? new PlotSizingPolicyAuto();
		const lastRenderSize = options.lastRenderSize === undefined ? { width: 700, height: 500 } : options.lastRenderSize;
		const renderOnce = vi.fn((_size: IPlotSize | undefined, _pixelRatio: number, _format?: PlotRenderFormat) => {
			const render = new FakeRender(vi.fn());
			state.renders.push(render);
			return render;
		});
		const client = stubInterface<PlotClientInstance>({
			metadata: { id: 'plot-1', created: 0, session_id: 'session-1', code: 'plot()', language: 'r', name: 'plot', zoom_level: ZoomLevel.Fit },
			intrinsicSize: options.intrinsicSize,
			lastRender: lastRenderSize ? rendered(lastRenderSize, 'last') : undefined,
			sizingPolicy: policy,
			renderOnce,
			onDidClose: state.closeEmitter.event,
		});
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

	return { ctx, state, notifyError, exists, promptChoice, open, save };
}

const saveButton = () => screen.getByRole('button', { name: 'Save' });
const cancelButton = () => screen.getByRole('button', { name: 'Cancel' });
const widthInput = () => screen.getByRole('spinbutton', { name: 'Width' });
const heightInput = () => screen.getByRole('spinbutton', { name: 'Height' });

async function close(user: UserEvent) {
	await user.click(cancelButton());
}

async function retype(user: UserEvent, input: HTMLElement, text: string) {
	await user.clear(input);
	await user.type(input, text);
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

/** Picks an entry from the drop down list box with the given label. */
async function pick(user: UserEvent, label: string, entry: string) {
	await user.click(screen.getByRole('button', { name: label }));
	await user.click(await screen.findByRole('button', { name: entry }));
}

const intrinsicSize: IntrinsicSize = { width: 6.3, height: 4.7, unit: PlotUnit.Inches, source: 'Matplotlib' };

describe('Save Plot dialog size', () => {
	const { open, save } = setupSaveDialog();

	it('honors the typed size under the Auto policy', async () => {
		const { renderOnce, onSave, user } = await open();

		await typeSize(user, 3270, 1772);
		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith({ width: 3270, height: 1772 }, 1, PlotRenderFormat.Svg);
	});

	it('honors the typed size under a Custom policy', async () => {
		const { renderOnce, onSave, user } = await open({ policy: new PlotSizingPolicyCustom({ width: 500, height: 500 }) });

		await typeSize(user, 800, 600);
		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith({ width: 800, height: 600 }, 1, PlotRenderFormat.Svg);
	});

	it('honors the typed size under the Intrinsic policy when Use intrinsic size is unticked', async () => {
		const { renderOnce, onSave, user } = await open({ policy: new PlotSizingPolicyIntrinsic(), intrinsicSize });

		await user.click(screen.getByRole('checkbox', { name: INTRINSIC_NAME }));
		await typeSize(user, 600, 400);
		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith({ width: 600, height: 400 }, 1, PlotRenderFormat.Svg);
	});

	it('renders at the intrinsic size when Use intrinsic size is ticked', async () => {
		const { renderOnce, onSave, user } = await open({ policy: new PlotSizingPolicyIntrinsic(), intrinsicSize });

		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith(undefined, 1, PlotRenderFormat.Svg);
	});

	it('redraws the preview when the size changes', async () => {
		const { renderOnce, user } = await open();

		await retype(user, widthInput(), '800{Enter}');

		expect(renderOnce).toHaveBeenCalledWith({ width: 800, height: 571 }, 1);
		await close(user);
	});

	it('opens at 640 x 480 with keep-ratio off when the plot has no size and it was off last time', async () => {
		const { renderOnce, user } = await open({ lastRenderSize: null, keepRatio: false });

		expect(widthInput()).toHaveValue(640);
		expect(heightInput()).toHaveValue(480);
		expect(screen.getByRole('checkbox', { name: LOCK_NAME, checked: false })).toBeInTheDocument();
		expect(renderOnce).toHaveBeenCalledWith({ width: 640, height: 480 }, 1);
		await close(user);
	});

	it('leaves Copy\'s frame room minus its extra rows, so a tall plot keeps the buttons on screen', async () => {
		vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
		vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900);
		const tall = { width: 500, height: 2000 };

		await open({ lastRenderSize: tall });
		const saveFrame = screen.getByTestId('plot-size-frame');
		expect(saveFrame).toHaveStyle({ height: '390px' });
		PositronModalReactRenderer.disposeAll();

		showCopyPlotModalDialog({
			plotClient: stubInterface<PlotClientInstance>({
				metadata: { id: 'plot-2', created: 0, session_id: 'session-1', code: 'plot()', language: 'r', zoom_level: ZoomLevel.Fit },
				intrinsicSize: undefined,
				lastRender: rendered(tall, 'last'),
				renderOnce: () => new FakeRender(vi.fn()),
				onDidClose: Event.None,
			}),
			keepRatio: true,
			onKeepRatioChange: vi.fn(),
			onResolutionChange: vi.fn(),
			onCopy: vi.fn(),
		});
		// Save's frame is 150 px shorter than Copy's: the height of its Directory, Name and Format rows.
		expect(await screen.findByTestId('plot-size-frame')).toHaveStyle({ height: '540px' });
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
		it('is on by default and derives Height from a typed Width', async () => {
			const { user } = await open();

			await retype(user, widthInput(), '1400');

			expect(screen.getByRole('checkbox', { name: LOCK_NAME, checked: true })).toBeInTheDocument();
			expect(heightInput()).toHaveValue(1000);
			await close(user);
		});

		it('derives Width from a typed Height', async () => {
			const { user } = await open();

			await retype(user, heightInput(), '250');

			expect(widthInput()).toHaveValue(350);
			await close(user);
		});

		it('saves at the derived size while on', async () => {
			const { renderOnce, onSave, user } = await open();

			await retype(user, widthInput(), '1400');
			await save(user, onSave);

			expect(renderOnce).toHaveBeenCalledWith({ width: 1400, height: 1000 }, 1, PlotRenderFormat.Svg);
		});

		it('reports a change to the lock', async () => {
			const { onKeepRatioChange, user } = await open();

			await unlockAspectRatio(user);

			expect(onKeepRatioChange).toHaveBeenCalledWith(false);
			await close(user);
		});

		it('keeps the fields independent when turned off', async () => {
			const { user } = await open();

			await unlockAspectRatio(user);
			await retype(user, widthInput(), '1400');

			expect(heightInput()).toHaveValue(500);
			await close(user);
		});

		it('leaves the other field alone while one is cleared', async () => {
			const { user } = await open();

			await user.clear(widthInput());

			expect(heightInput()).toHaveValue(500);
			await close(user);
		});

		it('captures a new ratio from the current size when turned back on', async () => {
			const { user } = await open();

			await typeSize(user, 800, 400);
			await user.click(screen.getByRole('checkbox', { name: LOCK_NAME, checked: false }));
			await retype(user, widthInput(), '1200');

			expect(heightInput()).toHaveValue(600);
			await close(user);
		});

		it('cannot be turned on while a size field is empty', async () => {
			const { user } = await open();

			await unlockAspectRatio(user);
			await user.clear(widthInput());

			expect(screen.getByRole('checkbox', { name: LOCK_NAME, checked: false })).toBeDisabled();
			await close(user);
		});

		it('is disabled while Use intrinsic size is ticked', async () => {
			const { user } = await open({ policy: new PlotSizingPolicyIntrinsic(), intrinsicSize });

			expect(screen.getByRole('checkbox', { name: LOCK_NAME })).toBeDisabled();
			await close(user);
		});

		it('is enabled again, still on, when Use intrinsic size is unticked', async () => {
			// Under the Intrinsic policy the last render has no size, so the lock comes from the intrinsic size.
			const { user } = await open({ policy: new PlotSizingPolicyIntrinsic(), intrinsicSize, lastRenderSize: null });

			await user.click(screen.getByRole('checkbox', { name: INTRINSIC_NAME }));

			expect(screen.getByRole('checkbox', { name: LOCK_NAME, checked: true })).toBeEnabled();
			await close(user);
		});

		it('takes the size from the intrinsic size when the plot has no last render', async () => {
			const { user } = await open({ policy: new PlotSizingPolicyIntrinsic(), intrinsicSize, lastRenderSize: null });

			await user.click(screen.getByRole('checkbox', { name: INTRINSIC_NAME }));
			await retype(user, widthInput(), '1260');

			// 6.3in x 4.7in at 100 DPI.
			expect(widthInput()).toHaveValue(1260);
			expect(heightInput()).toHaveValue(940);
			await close(user);
		});
	});
});

describe('Save Plot dialog drawing', () => {
	const { ctx, state, notifyError, exists, promptChoice, open, save } = setupSaveDialog();

	afterEach(() => {
		vi.unstubAllGlobals();
		(ctx.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SaveResolutionsConfigKey, undefined);
	});

	it('waits for a busy console and saves when it finishes', async () => {
		const { renderOnce, onSave, user } = await open();

		await user.click(saveButton());
		expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 1, PlotRenderFormat.Svg);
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
		const { renderOnce, user } = await open({ keepRatio: false });
		const handle = () => screen.getByRole('button', { name: 'Resize plot' });

		await user.click(saveButton());
		await vi.waitFor(() => expect(state.renders).toHaveLength(1));
		await user.type(widthInput(), '9');

		expect(widthInput()).toHaveAttribute('readonly');
		expect(widthInput()).toHaveValue(700);
		expect(handle()).toBeDisabled();
		expect(renderOnce).toHaveBeenCalledTimes(1);

		await act(async () => state.renders[0].result.error(new Error('kernel went away')));
		await vi.waitFor(() => expect(widthInput()).not.toHaveAttribute('readonly'));
		expect(handle()).toBeEnabled();
		expect(screen.getByRole('checkbox', { name: LOCK_NAME })).toBeEnabled();
		await close(user);
	});

	it('turns Save off while the name is empty', async () => {
		const { user } = await open();

		await user.clear(screen.getByRole('textbox', { name: 'Name' }));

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
		vi.stubGlobal('devicePixelRatio', 2);
		const { renderOnce, onSave, user } = await open({
			policy: new PlotSizingPolicyIntrinsic(), intrinsicSize, lastRenderSize: null, format: PlotRenderFormat.Png,
		});

		expect(renderOnce).toHaveBeenCalledWith(undefined, 1);
		const width = screen.getByRole('textbox', { name: 'Width' });
		const height = screen.getByRole('textbox', { name: 'Height' });
		expect(width).toBeDisabled();
		expect(width).toHaveValue('6.3in');
		expect(height).toBeDisabled();
		expect(height).toHaveValue('4.7in');
		expect(width).toHaveAccessibleDescription('Using the figure\'s own size');

		await save(user, onSave);
		expect(renderOnce).toHaveBeenCalledWith(undefined, 2, PlotRenderFormat.Png);
	});

	it('toggling intrinsic size cancels a sized preview that is still drawing', async () => {
		const { renderOnce, user } = await open({ policy: new PlotSizingPolicyIntrinsic(), intrinsicSize });
		expect(renderOnce).toHaveBeenLastCalledWith(undefined, 1);

		await user.click(screen.getByRole('checkbox', { name: INTRINSIC_NAME }));
		expect(renderOnce).toHaveBeenLastCalledWith({ width: 700, height: 500 }, 1);
		const sized = state.renders[1];
		await act(async () => sized.startedDeferred.complete());

		await user.click(screen.getByRole('checkbox', { name: INTRINSIC_NAME }));
		expect(sized.cancel).toHaveBeenCalled();
		expect(renderOnce).toHaveBeenLastCalledWith(undefined, 1);
		expect(renderOnce).toHaveBeenCalledTimes(3);
		await close(user);
	});

	it('does not preview a size over the limit when intrinsic size is turned off', async () => {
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

	it('shows unavailable without a toast when the plot closes during an intrinsic save', async () => {
		const { onSave, user } = await open({ policy: new PlotSizingPolicyIntrinsic(), intrinsicSize });

		await user.click(saveButton());
		await vi.waitFor(() => expect(state.renders).toHaveLength(2));
		act(() => state.closeEmitter.fire());
		await act(async () => state.renders[1].result.error(new CancellationError()));

		await vi.waitFor(() => expect(saveButton()).toBeDisabled());
		expect(notifyError).not.toHaveBeenCalled();
		expect(onSave).not.toHaveBeenCalled();
	});

	it('draws again for SVG instead of reusing a PNG preview', async () => {
		vi.stubGlobal('devicePixelRatio', 2);
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Png, keepRatio: false });

		await retype(user, widthInput(), '800{Enter}');
		expect(renderOnce).toHaveBeenLastCalledWith({ width: 800, height: 500 }, 2);
		await act(async () => state.renders[0].result.complete({ ...rendered({ width: 800, height: 500 }, 'png-2x'), pixel_ratio: 2 }));

		await pick(user, 'Format', 'SVG');
		expect(renderOnce).toHaveBeenLastCalledWith({ width: 800, height: 500 }, 1);
		await act(async () => state.renders[1].result.complete(rendered({ width: 800, height: 500 }, 'png-1x')));

		await save(user, onSave);
		expect(renderOnce).toHaveBeenLastCalledWith({ width: 800, height: 500 }, 1, PlotRenderFormat.Svg);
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
});

describe('Save Plot dialog resolution', () => {
	const { ctx, open, save } = setupSaveDialog();

	beforeEach(() => {
		// A Windows-style fractional screen density, which rounds up to 2x.
		vi.stubGlobal('devicePixelRatio', 1.25);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		(ctx.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SaveResolutionsConfigKey, undefined);
	});

	const resolutionButton = () => screen.getByRole('button', { name: 'Resolution' });

	it('starts at the screen density rounded up and saves at it without remembering it', async () => {
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Png });

		// The fake plot is 700 x 500.
		expect(resolutionButton()).toHaveTextContent('2x');
		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 2, PlotRenderFormat.Png);
		// Saved at the default, which is reported as not picked, so it isn't remembered: a 1x
		// default on a 1x monitor must not stick when the window moves to a 2x screen.
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ resolution: 2, resolutionPicked: false }));
	});

	it('saves at a picked resolution and reports it', async () => {
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Jpeg });

		await pick(user, 'Resolution', '3x');
		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 3, PlotRenderFormat.Jpeg);
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ resolution: 3, resolutionPicked: true }));
	});

	it('starts at the remembered resolution', async () => {
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Png, suggestedResolution: 3 });

		expect(resolutionButton()).toHaveTextContent('3x');
		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 3, PlotRenderFormat.Png);
	});

	it('ignores a remembered resolution that the setting no longer offers', async () => {
		(ctx.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SaveResolutionsConfigKey, [1, 2, 6]);
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Png, suggestedResolution: 4 });

		await save(user, onSave);

		expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 2, PlotRenderFormat.Png);
	});

	it('offers the resolutions from the setting', async () => {
		(ctx.get(IConfigurationService) as TestConfigurationService).setUserConfiguration(SaveResolutionsConfigKey, [1.5, 6]);
		const { renderOnce, onSave, user } = await open({ format: PlotRenderFormat.Png });

		expect(resolutionButton()).toHaveTextContent('1.5x');
		await pick(user, 'Resolution', '6x');
		await save(user, onSave);

		// The PNG save reuses the preview drawn at 6x for the new resolution.
		expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 6);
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

		expect(renderOnce).toHaveBeenCalledWith({ width: 700, height: 500 }, 1, PlotRenderFormat.Svg);
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ resolution: undefined }));
	});
});
