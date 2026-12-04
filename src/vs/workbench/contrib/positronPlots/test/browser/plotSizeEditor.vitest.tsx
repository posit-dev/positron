/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync } from 'fs';
import { createRef } from 'react';
import { act, configure, fireEvent, getConfig, screen } from '@testing-library/react';
import { userEvent, UserEvent } from '@testing-library/user-event';
import { mainWindow } from '../../../../../base/browser/window.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { BUSY_SHOW_DELAY_MS, PlotSizeEditor, PlotSizeEditorHandle, PlotSizeEditorProps } from '../../browser/modalDialogs/plotSizeEditor.js';
import { PlotSizeUnit, TYPED_SIZE_DELAY_MS } from '../../browser/modalDialogs/plotSizeLimits.js';

const { ariaStatus } = vi.hoisted(() => ({ ariaStatus: vi.fn<(msg: string) => void>() }));
vi.mock('../../../../../base/browser/ui/aria/aria.js', async importOriginal => ({
	...await importOriginal<typeof import('../../../../../base/browser/ui/aria/aria.js')>(),
	status: ariaStatus,
}));

const WAITING = 'Waiting for the console to finish...';
const PREVIEW = 'data:image/png;base64,AA==';
const FIXED = { width: 6, height: 4, unit: 'in', pixels: { width: 576, height: 384 } };

// Frame sizes below come from fitting a typed size into the larger of the last
// drag area and 600 x 400, e.g. 2200 x 200 into 600 wide is 600 x 55.
describe('PlotSizeEditor', () => {
	const rtl = setupRTLRenderer();

	// RTL's default async wrapper only advances Jest timers, so advance Vitest's clock instead.
	const asyncWrapper = getConfig().asyncWrapper;
	beforeEach(() => {
		vi.useFakeTimers();
		configure({
			asyncWrapper: async callback => {
				const result = await callback();
				await vi.advanceTimersByTimeAsync(0);
				return result;
			}
		});
	});

	afterEach(() => {
		configure({ asyncWrapper });
		vi.useRealTimers();
	});

	const advance = (ms: number) => act(() => {
		vi.advanceTimersByTime(ms);
	});

	function renderEditor(overrides: Partial<PlotSizeEditorProps> = {}) {
		const onCommit = vi.fn();
		const onValidityChange = vi.fn();
		const onKeepRatioChange = vi.fn();
		const onAreaSizeChange = vi.fn();
		const props: PlotSizeEditorProps = {
			initialSize: { width: 400, height: 200 },
			keepRatio: false,
			onKeepRatioChange,
			maxDragSize: { width: 1100, height: 700 },
			previewAlt: 'plot()',
			status: 'idle',
			onCommit,
			onValidityChange,
			onAreaSizeChange,
			...overrides,
		};
		const result = rtl.render(<PlotSizeEditor {...props} />);
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		const rerender = (next: Partial<PlotSizeEditorProps>) =>
			result.rerender(<PlotSizeEditor {...props} {...next} />);
		return { user, onCommit, onValidityChange, onKeepRatioChange, onAreaSizeChange, rerender };
	}

	const widthBox = () => screen.getByRole('spinbutton', { name: 'Width' });
	const heightBox = () => screen.getByRole('spinbutton', { name: 'Height' });
	const handle = () => screen.getByRole('button', { name: 'Resize plot' });

	async function retype(user: UserEvent, input: HTMLElement, text: string) {
		await user.clear(input);
		await user.type(input, text);
	}

	async function commitTyped(user: UserEvent, input: HTMLElement, text: string) {
		await retype(user, input, text);
		await user.keyboard('{Enter}');
	}

	/** Presses the handle at (500, 300) and moves it by (dx, dy). Releases unless `hold`; returns the release. */
	async function drag(user: UserEvent, dx: number, dy: number, hold = false) {
		const coords = { clientX: 500 + dx, clientY: 300 + dy };
		const release = () => user.pointer({ keys: '[/MouseLeft]', target: handle(), coords });
		await user.pointer([
			{ keys: '[MouseLeft>]', target: handle(), coords: { clientX: 500, clientY: 300 } },
			{ target: handle(), coords },
		]);
		if (!hold) {
			await release();
		}
		return release;
	}

	it('commits a typed width after the typing delay', async () => {
		const { user, onCommit } = renderEditor();

		await retype(user, widthBox(), '640');
		advance(TYPED_SIZE_DELAY_MS - 1);
		expect(onCommit).not.toHaveBeenCalled();

		advance(1);
		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith({ width: 640, height: 200 }, 'typed');
	});

	it('commits at once on Enter', async () => {
		const { user, onCommit } = renderEditor();

		await commitTyped(user, widthBox(), '640');

		expect(onCommit).toHaveBeenCalledWith({ width: 640, height: 200 }, 'typed');
		advance(TYPED_SIZE_DELAY_MS);
		expect(onCommit).toHaveBeenCalledTimes(1);
	});

	it('does not commit on Tab from width to height, but does on Tab out of height', async () => {
		const { user, onCommit } = renderEditor();

		await retype(user, widthBox(), '640');
		await user.tab();
		expect(heightBox()).toHaveFocus();
		expect(onCommit).not.toHaveBeenCalled();

		await retype(user, heightBox(), '300');
		await user.tab();
		expect(heightBox()).not.toHaveFocus();
		expect(onCommit).toHaveBeenCalledExactlyOnceWith({ width: 640, height: 300 }, 'typed');
	});

	it('does not commit the initial size or the same size twice', async () => {
		const { user, onCommit } = renderEditor();

		await retype(user, widthBox(), '400');
		advance(TYPED_SIZE_DELAY_MS);
		expect(onCommit).not.toHaveBeenCalled();

		await commitTyped(user, widthBox(), '640');
		await commitTyped(user, widthBox(), '640');
		advance(TYPED_SIZE_DELAY_MS);
		expect(onCommit).toHaveBeenCalledTimes(1);
	});

	it('keeps the ratio while typing', async () => {
		const { user, onCommit } = renderEditor({ keepRatio: true });

		await retype(user, widthBox(), '800');
		advance(TYPED_SIZE_DELAY_MS);

		expect(heightBox()).toHaveValue(400);
		expect(onCommit).toHaveBeenLastCalledWith({ width: 800, height: 400 }, 'typed');
	});

	it('keeps the ratio when typing a height', async () => {
		const { user } = renderEditor({ keepRatio: true });

		await retype(user, heightBox(), '100');

		expect(widthBox()).toHaveValue(200);
	});

	it('leaves the other box alone while one is cleared', async () => {
		const { user } = renderEditor({ keepRatio: true });

		await user.clear(widthBox());

		expect(heightBox()).toHaveValue(200);
	});

	it('cannot turn keep-ratio on while a box is empty', async () => {
		const { user } = renderEditor();

		await user.clear(widthBox());

		expect(screen.getByRole('checkbox', { name: 'Maintain aspect ratio' })).toBeDisabled();
	});

	it('shows an error and keeps the number when the linked box goes out of range', async () => {
		const { user, onCommit, onValidityChange } = renderEditor({ keepRatio: true });

		await retype(user, widthBox(), '100');
		advance(TYPED_SIZE_DELAY_MS);

		expect(widthBox()).toHaveValue(100);
		expect(heightBox()).toHaveValue(50);
		expect(heightBox()).toHaveAttribute('aria-invalid', 'true');
		expect(heightBox()).toHaveAccessibleDescription('Enter at least 100 px.');
		expect(widthBox()).toHaveAttribute('aria-invalid', 'false');
		expect(onValidityChange).toHaveBeenLastCalledWith(false);
		expect(onCommit).not.toHaveBeenCalledWith({ width: 100, height: 50 }, 'typed');
	});

	it('rejects a size above maxSize', async () => {
		const { user, onValidityChange } = renderEditor({ maxSize: 5000 });

		await retype(user, widthBox(), '5001');
		advance(TYPED_SIZE_DELAY_MS);

		expect(widthBox()).toHaveAttribute('aria-invalid', 'true');
		expect(widthBox()).toHaveAccessibleDescription('Enter at most 5000 px.');
		expect(onValidityChange).toHaveBeenLastCalledWith(false);
	});

	it('commits a typed size that a larger maxSize makes valid', async () => {
		const { user, onCommit, rerender } = renderEditor({ maxSize: 5000 });
		await retype(user, widthBox(), '6000');
		advance(TYPED_SIZE_DELAY_MS);
		expect(onCommit).not.toHaveBeenCalled();

		rerender({ maxSize: 10000 });

		expect(onCommit).toHaveBeenCalledExactlyOnceWith({ width: 6000, height: 200 }, 'typed');
	});

	it('rejects empty input', async () => {
		const { user, onCommit, onValidityChange } = renderEditor();

		await user.clear(widthBox());
		await user.keyboard('{Enter}');
		advance(TYPED_SIZE_DELAY_MS);

		expect(widthBox()).toHaveAttribute('aria-invalid', 'true');
		expect(widthBox()).toHaveAccessibleDescription('Enter a number.');
		expect(onValidityChange).toHaveBeenLastCalledWith(false);
		expect(onCommit).not.toHaveBeenCalled();
	});

	it('handle arrow keys resize by 10 and 50 and commit as drag', async () => {
		const { user, onCommit } = renderEditor();

		handle().focus();
		await user.keyboard('{ArrowRight}');
		expect(widthBox()).toHaveValue(410);
		await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
		expect(heightBox()).toHaveValue(250);
		expect(onCommit).not.toHaveBeenCalled();

		advance(TYPED_SIZE_DELAY_MS);
		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith({ width: 410, height: 250 }, 'drag');
	});

	it('commits a handle arrow-key resize at once when the handle loses focus or gets Enter', async () => {
		const { user, onCommit } = renderEditor();

		handle().focus();
		await user.keyboard('{ArrowRight}');
		await user.tab();
		expect(onCommit).toHaveBeenCalledExactlyOnceWith({ width: 410, height: 200 }, 'drag');

		handle().focus();
		await user.keyboard('{ArrowRight}{Enter}');
		expect(onCommit).toHaveBeenLastCalledWith({ width: 420, height: 200 }, 'drag');

		advance(TYPED_SIZE_DELAY_MS);
		expect(onCommit).toHaveBeenCalledTimes(2);
	});

	it('announces the new size when a handle arrow-key resize commits', async () => {
		const { user } = renderEditor();

		handle().focus();
		await user.keyboard('{ArrowRight}');
		expect(ariaStatus).not.toHaveBeenCalled();

		advance(TYPED_SIZE_DELAY_MS);
		expect(ariaStatus).toHaveBeenCalledExactlyOnceWith('410 x 200');
	});

	it('pointer drag commits once on release, as drag', async () => {
		const { user, onCommit } = renderEditor();
		const frame = screen.getByTestId('plot-size-frame');

		const release = await drag(user, 100, 40, true);

		// The frame and the boxes follow the pointer during the drag, without a commit.
		expect(frame).toHaveStyle({ width: '500px', height: '240px' });
		expect(widthBox()).toHaveValue(500);
		expect(onCommit).not.toHaveBeenCalled();

		await release();
		advance(TYPED_SIZE_DELAY_MS);

		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith({ width: 500, height: 240 }, 'drag');
	});

	it('a drag right after typing starts from the typed size', async () => {
		const { user, onCommit } = renderEditor();
		await retype(user, widthBox(), '300');

		// Grab the handle before the typed size's delay runs out.
		const release = await drag(user, 50, 0, true);
		expect(widthBox()).toHaveValue(350);
		await release();
		advance(TYPED_SIZE_DELAY_MS);

		expect(onCommit).toHaveBeenLastCalledWith({ width: 350, height: 200 }, 'drag');
	});

	it('a drag that loses the pointer keeps the size last shown', async () => {
		const { user, onCommit } = renderEditor();
		await drag(user, 100, 40, true);
		fireEvent.lostPointerCapture(handle());

		expect(widthBox()).toHaveValue(500);
		expect(onCommit).toHaveBeenCalledExactlyOnceWith({ width: 500, height: 240 }, 'drag');
	});

	it('names the resolution in the scaled-down note when it is not 1x', async () => {
		const { user } = renderEditor({ resolution: 2 });
		await commitTyped(user, widthBox(), '2200');
		expect(screen.getByText('Preview scaled down to fit. The plot will be copied at 2200 x 200 (2x resolution).')).toBeInTheDocument();
	});

	it('fits a typed size into the opening area, at least 600 x 400, scaling it down if needed', async () => {
		const { user, onAreaSizeChange } = renderEditor();
		const frame = screen.getByTestId('plot-size-frame');

		await commitTyped(user, widthBox(), '2200');
		expect(frame).toHaveStyle({ width: '600px', height: '55px' });
		expect(onAreaSizeChange).toHaveBeenLastCalledWith({ width: 600, height: 55 });
		expect(screen.getByText('Preview scaled down to fit. The plot will be copied at 2200 x 200.')).toBeInTheDocument();

		// The note hides while a size box is invalid.
		await user.clear(widthBox());
		expect(screen.queryByText(/Preview scaled down to fit/)).not.toBeInTheDocument();

		await retype(user, widthBox(), '200');
		await commitTyped(user, heightBox(), '100');
		expect(frame).toHaveStyle({ width: '200px', height: '100px' });
		expect(onAreaSizeChange).toHaveBeenLastCalledWith({ width: 200, height: 100 });
		expect(screen.queryByText(/Preview scaled down to fit/)).not.toBeInTheDocument();
	});

	it('fits a typed size into the area the last drag set', async () => {
		const { user } = renderEditor();
		const frame = screen.getByTestId('plot-size-frame');
		await drag(user, 500, 300);
		expect(frame).toHaveStyle({ width: '900px', height: '500px' });

		await retype(user, widthBox(), '2200');
		await commitTyped(user, heightBox(), '200');
		expect(frame).toHaveStyle({ width: '900px', height: '82px' });
	});

	it('shows the waiting note under the frame, in place of the scaled note', async () => {
		const { user, rerender } = renderEditor();
		await commitTyped(user, widthBox(), '2200');
		expect(screen.getByText(/Preview scaled down to fit/)).toBeInTheDocument();

		rerender({ status: 'waiting' });
		advance(BUSY_SHOW_DELAY_MS);
		expect(screen.getByText(WAITING, { selector: '.plot-size-waiting-note' })).toBeInTheDocument();
		// Each size box has its own status region for errors, so find the note by its selector.
		expect(screen.getByText(WAITING, { selector: '[role=status]' })).toBeInTheDocument();
		expect(screen.queryByText(/Preview scaled down to fit/)).not.toBeInTheDocument();
	});

	it('shows the unavailable note under the frame, in place of the waiting and scaled notes', async () => {
		const { user, rerender } = renderEditor({ previewUri: PREVIEW });
		await commitTyped(user, widthBox(), '2200');
		rerender({ status: 'waiting' });
		advance(BUSY_SHOW_DELAY_MS);
		expect(screen.getByText(WAITING, { selector: '.plot-size-waiting-note' })).toBeInTheDocument();

		rerender({ status: 'unavailable' });
		// Unlike a failed draw, the old preview stays, faded, so the user sees which plot is gone.
		expect(screen.getByRole('img', { name: 'plot()' })).toHaveClass('plot-size-stale');
		expect(screen.getByText('This plot is no longer available.', { selector: '.plot-size-failed-note' })).toBeInTheDocument();
		expect(screen.getByText('This plot is no longer available.', { selector: '[role=status]' })).toBeInTheDocument();
		expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
		expect(screen.queryByText(/Preview scaled down to fit/)).not.toBeInTheDocument();
	});

	it('shows the preview, then a note in its place when the draw fails', () => {
		const { rerender } = renderEditor();
		expect(screen.queryByRole('img')).not.toBeInTheDocument();

		rerender({ previewUri: PREVIEW });
		expect(screen.getByRole('img', { name: 'plot()' })).toHaveAttribute('src', PREVIEW);

		rerender({ previewUri: PREVIEW, status: 'failed' });
		// Shown under the frame, with only an icon in it, and announced by the (offscreen) status region.
		expect(screen.getByText('The plot could not be drawn at this size.', { selector: '.plot-size-failed-note' })).toBeInTheDocument();
		expect(screen.getByTestId('plot-size-frame')).not.toHaveTextContent('could not be drawn');
		expect(screen.getByText('The plot could not be drawn at this size.', { selector: '[role=status]' })).toBeInTheDocument();
		expect(screen.queryByRole('img')).not.toBeInTheDocument();
	});

	it('reports the size that failed to draw as not copyable until another size is typed', async () => {
		const { user, onValidityChange, rerender } = renderEditor();
		expect(onValidityChange).toHaveBeenLastCalledWith(true);

		rerender({ status: 'failed' });
		expect(onValidityChange).toHaveBeenLastCalledWith(false);

		await retype(user, widthBox(), '640');
		expect(onValidityChange).toHaveBeenLastCalledWith(true);
	});

	it('keeps the failure note, not the old preview, while redrawing after a failure', () => {
		renderEditor({ drawFailed: true, previewUri: PREVIEW, status: 'drawing' });
		expect(screen.getByText('The plot could not be drawn at this size.', { selector: '.plot-size-failed-note' })).toBeInTheDocument();
		expect(screen.queryByRole('img')).not.toBeInTheDocument();
	});

	it.each(['waiting', 'drawing'] as const)('shows the progress bar while %s, after a delay', status => {
		const { rerender } = renderEditor();
		expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();

		rerender({ status });
		advance(BUSY_SHOW_DELAY_MS - 1);
		expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
		expect(screen.queryByText(WAITING)).not.toBeInTheDocument();

		advance(1);
		expect(screen.getByRole('progressbar')).toBeInTheDocument();
	});

	it('keeps the progress bar when the wait turns into the draw', () => {
		const { rerender } = renderEditor({ status: 'waiting' });
		advance(BUSY_SHOW_DELAY_MS);
		rerender({ status: 'drawing' });
		expect(screen.getByRole('progressbar')).toBeInTheDocument();
	});

	it('unchecking keep-ratio reports it and lets the sides change on their own', async () => {
		const { user, onKeepRatioChange } = renderEditor({ keepRatio: true });

		await user.click(screen.getByRole('checkbox', { name: 'Maintain aspect ratio' }));
		await retype(user, widthBox(), '800');

		expect(onKeepRatioChange).toHaveBeenCalledWith(false);
		expect(heightBox()).toHaveValue(200);
	});

	it('checking keep-ratio locks the current ratio', async () => {
		const { user, onKeepRatioChange } = renderEditor();

		await retype(user, widthBox(), '800');
		await retype(user, heightBox(), '100');
		await user.click(screen.getByRole('checkbox', { name: 'Maintain aspect ratio' }));
		await retype(user, widthBox(), '400');

		expect(onKeepRatioChange).toHaveBeenCalledWith(true);
		expect(heightBox()).toHaveValue(50);
	});

	describe('commitPending', () => {
		function renderWithHandle() {
			const ref = createRef<PlotSizeEditorHandle>();
			const rendered = renderEditor({ ref });
			const commitPending = () => act(() => ref.current!.commitPending());
			return { ...rendered, commitPending };
		}

		it('commits a pending handle arrow-key resize', async () => {
			const { user, onCommit, commitPending } = renderWithHandle();

			handle().focus();
			await user.keyboard('{ArrowRight}');
			commitPending();

			expect(onCommit).toHaveBeenCalledExactlyOnceWith({ width: 410, height: 200 }, 'drag');
		});

		it('does nothing during a pointer drag', async () => {
			const { user, onCommit, commitPending } = renderWithHandle();

			await drag(user, 50, 20, true);
			commitPending();

			expect(onCommit).not.toHaveBeenCalled();
		});
	});

	it('a click on the handle without moving does not commit the scaled frame size', async () => {
		const { user, onCommit } = renderEditor();
		await commitTyped(user, widthBox(), '2200');
		onCommit.mockClear();

		await user.pointer([
			{ keys: '[MouseLeft>]', target: handle(), coords: { clientX: 500, clientY: 300 } },
			{ keys: '[/MouseLeft]', target: handle(), coords: { clientX: 500, clientY: 300 } },
		]);
		advance(TYPED_SIZE_DELAY_MS);

		expect(onCommit).not.toHaveBeenCalled();
		expect(widthBox()).toHaveValue(2200);
	});

	it('a drag on a scaled preview keeps the typed size and its scale', async () => {
		const { user, onCommit } = renderEditor();
		const frame = screen.getByTestId('plot-size-frame');
		await retype(user, widthBox(), '1000');
		await commitTyped(user, heightBox(), '750');
		expect(frame).toHaveStyle({ width: '533px', height: '400px' });
		onCommit.mockClear();

		// The preview is at 8/15 scale, so 32 px of movement is 60 px of plot.
		await drag(user, 32, 0);

		expect(onCommit).toHaveBeenCalledExactlyOnceWith({ width: 1060, height: 750 }, 'drag');
		expect(widthBox()).toHaveValue(1060);
		expect(frame).toHaveStyle({ width: '565px', height: '400px' });
		expect(screen.getByText('Preview scaled down to fit. The plot will be copied at 1060 x 750.')).toBeInTheDocument();
	});

	it('handle arrow keys step from the real size when the frame is scaled', async () => {
		const { user, onCommit } = renderEditor();

		await commitTyped(user, widthBox(), '2200');
		onCommit.mockClear();

		handle().focus();
		await user.keyboard('{ArrowRight}');
		advance(TYPED_SIZE_DELAY_MS);

		expect(onCommit).toHaveBeenCalledWith({ width: 2210, height: 200 }, 'drag');
		expect(screen.getByText('Preview scaled down to fit. The plot will be copied at 2210 x 200.')).toBeInTheDocument();
	});

	it('reports the area size on mount and during a drag', async () => {
		const { user, onAreaSizeChange } = renderEditor();
		expect(onAreaSizeChange).toHaveBeenLastCalledWith({ width: 400, height: 200 });

		await drag(user, 50, 20, true);
		expect(onAreaSizeChange).toHaveBeenLastCalledWith({ width: 450, height: 220 });
	});

	it('keeps the status live region rendered and shown while idle', () => {
		const style = document.createElement('style');
		style.textContent = readFileSync(`${import.meta.dirname}/../../browser/modalDialogs/plotSizeEditor.css`, 'utf8');
		document.head.appendChild(style);
		try {
			renderEditor();
			const status = screen.getByTestId('plot-size-status');
			expect(status).toBeEmptyDOMElement();
			expect(mainWindow.getComputedStyle(status).display).not.toBe('none');
		} finally {
			style.remove();
		}
	});

	it('holds the size while locked: read-only boxes, no drag or keep-ratio change', async () => {
		const { user, onCommit } = renderEditor({ keepRatio: true, locked: true });

		await user.type(widthBox(), '9');
		handle().focus();
		await user.keyboard('{ArrowRight}');
		advance(TYPED_SIZE_DELAY_MS);

		expect(widthBox()).toHaveAttribute('readonly');
		expect(heightBox()).toHaveAttribute('readonly');
		expect(widthBox()).toHaveValue(400);
		// The handle stays focusable, so a keyboard user does not lose focus when it locks.
		expect(handle()).toHaveAttribute('aria-disabled', 'true');
		expect(handle()).toBeEnabled();
		expect(handle()).toHaveFocus();
		expect(screen.getByRole('checkbox', { name: 'Maintain aspect ratio' })).toBeDisabled();
		expect(onCommit).not.toHaveBeenCalled();
	});

	it('shows a fixed size read-only in its unit, with keep-ratio checked but off, and no handle', () => {
		const { onCommit } = renderEditor({ keepRatio: false, fixed: FIXED });

		expect(screen.getByRole('textbox', { name: 'Width' })).toHaveAttribute('readonly');
		expect(screen.getByRole('textbox', { name: 'Width' })).toHaveValue('6 in');
		expect(screen.getByRole('textbox', { name: 'Height' })).toHaveAttribute('readonly');
		expect(screen.getByRole('textbox', { name: 'Height' })).toHaveValue('4 in');
		expect(screen.getByRole('checkbox', { name: 'Maintain aspect ratio' })).toBeDisabled();
		expect(screen.getByRole('checkbox', { name: 'Maintain aspect ratio' })).toBeChecked();
		expect(screen.queryByRole('button', { name: 'Resize plot' })).not.toBeInTheDocument();
		expect(onCommit).not.toHaveBeenCalled();
	});

	it.each([true, false])('restores the committed size and keep-ratio %s when the size is no longer fixed', keepRatio => {
		const { rerender, onValidityChange } = renderEditor({ keepRatio, fixed: FIXED });
		rerender({ fixed: undefined });

		expect(screen.getByRole('checkbox', { name: 'Maintain aspect ratio', checked: keepRatio })).toBeEnabled();
		expect(widthBox()).toBeEnabled();
		expect(widthBox()).toHaveValue(400);
		expect(heightBox()).toHaveValue(200);
		expect(handle()).toBeInTheDocument();
		expect(onValidityChange).not.toHaveBeenCalledWith(false);
	});

	it('draws the frame at the fixed size, not the last committed one', async () => {
		const { user, rerender } = renderEditor();
		await commitTyped(user, widthBox(), '100');
		rerender({ fixed: FIXED });

		expect(screen.getByTestId('plot-size-frame')).toHaveStyle({ width: '576px', height: '384px' });
	});

	it('drops a pending typed commit when the size becomes fixed', async () => {
		const { user, rerender, onCommit } = renderEditor();
		await retype(user, widthBox(), '500');
		rerender({ fixed: FIXED });
		advance(TYPED_SIZE_DELAY_MS);

		expect(onCommit).not.toHaveBeenCalled();
	});

	describe('in a unit', () => {
		// Hundredths of an inch, from 1 to 100 in.
		const INCHES: PlotSizeUnit = { stepsPerUnit: 100, label: 'in', min: 100, max: 10000 };

		function renderInInches(overrides: Partial<PlotSizeEditorProps> = {}) {
			const ref = createRef<PlotSizeEditorHandle>();
			const rendered = renderEditor({ unit: INCHES, maxSize: INCHES.max, initialSize: { width: 1100, height: 850 }, ref, ...overrides });
			const setSize = (width: number, height: number) => act(() => ref.current!.setSize({ width, height }));
			return { ...rendered, setSize };
		}

		it('shows sizes in the unit and commits typed decimals as steps', async () => {
			const { user, onCommit } = renderInInches();
			expect(widthBox()).toHaveValue(11);
			expect(heightBox()).toHaveValue(8.5);
			expect(screen.getByText('in')).toBeInTheDocument();

			await commitTyped(user, widthBox(), '8.27');

			expect(onCommit).toHaveBeenCalledExactlyOnceWith({ width: 827, height: 850 }, 'typed');
		});

		it('names the unit in a range error', async () => {
			const { user } = renderInInches();

			await retype(user, widthBox(), '0.5');

			expect(screen.getByText('Enter at least 1 in.')).toBeInTheDocument();
		});

		it('keeps the ratio in steps while typing', async () => {
			const { user } = renderInInches({ keepRatio: true });

			await retype(user, widthBox(), '5.5');

			expect(heightBox()).toHaveValue(4.25);
		});

		it('shows and commits a size the host sets, as set', async () => {
			const { onCommit, setSize } = renderInInches();

			setSize(850, 1100);

			expect(widthBox()).toHaveValue(8.5);
			expect(heightBox()).toHaveValue(11);
			expect(onCommit).toHaveBeenCalledExactlyOnceWith({ width: 850, height: 1100 }, 'set');
		});

		it('keeps the ratio of a size the host sets', async () => {
			const { user, setSize } = renderInInches({ keepRatio: true });

			setSize(850, 1100);
			await retype(user, widthBox(), '4.25');

			expect(heightBox()).toHaveValue(5.5);
		});
	});
});
