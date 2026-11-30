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
import { BUSY_SHOW_DELAY_MS, PlotPreviewStatus, PlotSizeEditor, PlotSizeEditorHandle, PlotSizeEditorProps } from '../../browser/modalDialogs/plotSizeEditor.js';

const { ariaStatus } = vi.hoisted(() => ({ ariaStatus: vi.fn<(msg: string) => void>() }));
vi.mock('../../../../../base/browser/ui/aria/aria.js', async importOriginal => ({
	...await importOriginal<typeof import('../../../../../base/browser/ui/aria/aria.js')>(),
	status: ariaStatus,
}));

const WAITING = 'Waiting for the console to finish...';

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

	it('commits a typed width after 300 ms', async () => {
		const { user, onCommit } = renderEditor();

		await retype(user, widthBox(), '640');
		advance(299);
		expect(onCommit).not.toHaveBeenCalled();

		advance(1);
		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith({ width: 640, height: 200 }, 'typed');
	});

	it('commits at once on Enter', async () => {
		const { user, onCommit } = renderEditor();

		await retype(user, widthBox(), '640');
		await user.keyboard('{Enter}');

		expect(onCommit).toHaveBeenCalledWith({ width: 640, height: 200 }, 'typed');
		advance(300);
		expect(onCommit).toHaveBeenCalledTimes(1);
	});

	it('does not commit on Tab from width to height', async () => {
		const { user, onCommit } = renderEditor();

		await retype(user, widthBox(), '640');
		await user.tab();

		expect(heightBox()).toHaveFocus();
		expect(onCommit).not.toHaveBeenCalled();
	});

	it('commits on Tab out of height', async () => {
		const { user, onCommit } = renderEditor();

		await retype(user, heightBox(), '300');
		await user.tab();

		expect(heightBox()).not.toHaveFocus();
		expect(onCommit).toHaveBeenCalledWith({ width: 400, height: 300 }, 'typed');
	});

	it('does not commit the same size twice', async () => {
		const { user, onCommit } = renderEditor();

		await retype(user, widthBox(), '640');
		await user.keyboard('{Enter}');
		await retype(user, widthBox(), '640');
		await user.keyboard('{Enter}');
		advance(300);

		expect(onCommit).toHaveBeenCalledTimes(1);
	});

	it('does not commit the initial size', async () => {
		const { user, onCommit } = renderEditor();

		await retype(user, widthBox(), '400');
		advance(300);

		expect(onCommit).not.toHaveBeenCalled();
	});

	it('keeps the ratio while typing', async () => {
		const { user, onCommit } = renderEditor({ keepRatio: true });

		await retype(user, widthBox(), '800');
		advance(300);

		expect(heightBox()).toHaveValue(400);
		expect(onCommit).toHaveBeenLastCalledWith({ width: 800, height: 400 }, 'typed');
	});

	it('shows an error and keeps the number when the linked box goes out of range', async () => {
		const { user, onCommit, onValidityChange } = renderEditor({ keepRatio: true });

		await retype(user, widthBox(), '100');
		advance(300);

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
		advance(300);

		expect(widthBox()).toHaveAttribute('aria-invalid', 'true');
		expect(widthBox()).toHaveAccessibleDescription('Enter at most 5000 px.');
		expect(onValidityChange).toHaveBeenLastCalledWith(false);
	});

	it('commits a typed size that a larger maxSize makes valid', async () => {
		const { user, onCommit, rerender } = renderEditor({ maxSize: 5000 });
		await retype(user, widthBox(), '6000');
		advance(300);
		expect(onCommit).not.toHaveBeenCalled();

		rerender({ maxSize: 10000 });

		expect(onCommit).toHaveBeenCalledExactlyOnceWith({ width: 6000, height: 200 }, 'typed');
	});

	it('rejects empty and non-numeric input', async () => {
		const { user, onCommit, onValidityChange } = renderEditor();

		await user.clear(widthBox());
		await user.keyboard('{Enter}');
		advance(300);

		expect(widthBox()).toHaveAttribute('aria-invalid', 'true');
		expect(widthBox()).toHaveAccessibleDescription('Enter a number.');
		expect(onValidityChange).toHaveBeenLastCalledWith(false);

		await user.type(widthBox(), 'abc');
		advance(300);
		expect(widthBox()).toHaveAttribute('aria-invalid', 'true');

		await user.type(widthBox(), '640.9');
		await user.keyboard('{Enter}');
		expect(widthBox()).toHaveAttribute('aria-invalid', 'false');
		expect(onValidityChange).toHaveBeenLastCalledWith(true);
		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith({ width: 640, height: 200 }, 'typed');
	});

	it('handle arrow keys resize by 10 and 50 and commit as drag', async () => {
		const { user, onCommit } = renderEditor();

		handle().focus();
		await user.keyboard('{ArrowRight}');
		expect(widthBox()).toHaveValue(410);
		await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
		expect(heightBox()).toHaveValue(250);
		expect(onCommit).not.toHaveBeenCalled();

		advance(300);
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

		advance(300);
		expect(onCommit).toHaveBeenCalledTimes(2);
	});

	it('describes how to resize with the keyboard on the handle', () => {
		renderEditor();
		expect(handle()).toHaveAccessibleDescription('Drag or use the arrow keys to resize');
	});

	it('announces the new size when a handle arrow-key resize commits', async () => {
		const { user } = renderEditor();

		handle().focus();
		await user.keyboard('{ArrowRight}');
		expect(ariaStatus).not.toHaveBeenCalled();

		advance(300);
		expect(ariaStatus).toHaveBeenCalledExactlyOnceWith('410 x 200');
	});

	it('pointer drag commits once on release, as drag', async () => {
		const { user, onCommit } = renderEditor();
		const frame = screen.getByTestId('plot-size-frame');

		await user.pointer([
			{ keys: '[MouseLeft>]', target: handle(), coords: { clientX: 500, clientY: 300 } },
			{ target: handle(), coords: { clientX: 550, clientY: 320 } },
			{ target: handle(), coords: { clientX: 600, clientY: 340 } },
		]);

		// The frame and the boxes follow the pointer during the drag, without a commit.
		expect(frame).toHaveStyle({ width: '500px', height: '240px' });
		expect(widthBox()).toHaveValue(500);
		expect(onCommit).not.toHaveBeenCalled();

		await user.pointer({ keys: '[/MouseLeft]', target: handle(), coords: { clientX: 600, clientY: 340 } });
		advance(300);

		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith({ width: 500, height: 240 }, 'drag');
	});

	it('a drag right after typing starts from the typed size', async () => {
		const { user, onCommit } = renderEditor();
		await retype(user, widthBox(), '300');

		// Grab the handle before the typed size's delay runs out.
		await user.pointer([
			{ keys: '[MouseLeft>]', target: handle(), coords: { clientX: 500, clientY: 300 } },
			{ target: handle(), coords: { clientX: 550, clientY: 300 } },
		]);
		expect(widthBox()).toHaveValue(350);
		await user.pointer({ keys: '[/MouseLeft]', target: handle(), coords: { clientX: 550, clientY: 300 } });
		advance(300);

		expect(onCommit).toHaveBeenLastCalledWith({ width: 350, height: 200 }, 'drag');
	});

	it('a drag that loses the pointer keeps the size last shown', async () => {
		const { user, onCommit } = renderEditor();
		await user.pointer([
			{ keys: '[MouseLeft>]', target: handle(), coords: { clientX: 500, clientY: 300 } },
			{ target: handle(), coords: { clientX: 600, clientY: 340 } },
		]);
		fireEvent.lostPointerCapture(handle());

		expect(widthBox()).toHaveValue(500);
		expect(onCommit).toHaveBeenCalledExactlyOnceWith({ width: 500, height: 240 }, 'drag');
	});

	it('names the resolution in the scaled-down note when it is not 1x', async () => {
		const { user } = renderEditor({ resolution: 2 });
		await retype(user, widthBox(), '2200');
		await user.keyboard('{Enter}');
		expect(screen.getByText('Preview scaled down to fit. The plot will be copied at 2200 x 200 (2x resolution).')).toBeInTheDocument();
	});

	it('fits a typed size into the opening area, at least 600 x 400, scaling it down if needed', async () => {
		const { user, onAreaSizeChange } = renderEditor();
		const frame = screen.getByTestId('plot-size-frame');

		await retype(user, widthBox(), '2200');
		await user.keyboard('{Enter}');
		expect(frame).toHaveStyle({ width: '600px', height: '55px' });
		expect(onAreaSizeChange).toHaveBeenLastCalledWith({ width: 600, height: 55 });
		expect(screen.getByText('Preview scaled down to fit. The plot will be copied at 2200 x 200.')).toBeInTheDocument();

		await retype(user, widthBox(), '200');
		await retype(user, heightBox(), '100');
		await user.keyboard('{Enter}');
		expect(frame).toHaveStyle({ width: '200px', height: '100px' });
		expect(onAreaSizeChange).toHaveBeenLastCalledWith({ width: 200, height: 100 });
		expect(screen.queryByText(/Preview scaled down to fit/)).not.toBeInTheDocument();
	});

	it('hides the scaled-down note while a size box is invalid', async () => {
		const { user } = renderEditor();

		await retype(user, widthBox(), '2200');
		await user.keyboard('{Enter}');
		expect(screen.getByText(/Preview scaled down to fit/)).toBeInTheDocument();

		await user.clear(widthBox());
		expect(screen.queryByText(/Preview scaled down to fit/)).not.toBeInTheDocument();
	});

	it('hides the scaled-down note once the plot is no longer available', async () => {
		const { user, rerender } = renderEditor();
		await retype(user, widthBox(), '2200');
		await user.keyboard('{Enter}');
		expect(screen.getByText(/Preview scaled down to fit/)).toBeInTheDocument();

		rerender({ status: 'unavailable' as PlotPreviewStatus });
		expect(screen.queryByText(/Preview scaled down to fit/)).not.toBeInTheDocument();
	});

	it('fits a typed size into the area the last drag set', async () => {
		const { user } = renderEditor();
		const frame = screen.getByTestId('plot-size-frame');
		await user.pointer([
			{ keys: '[MouseLeft>]', target: handle(), coords: { clientX: 500, clientY: 300 } },
			{ target: handle(), coords: { clientX: 1000, clientY: 600 } },
			{ keys: '[/MouseLeft]', target: handle(), coords: { clientX: 1000, clientY: 600 } },
		]);
		expect(frame).toHaveStyle({ width: '900px', height: '500px' });

		await retype(user, widthBox(), '2200');
		await retype(user, heightBox(), '200');
		await user.keyboard('{Enter}');
		expect(frame).toHaveStyle({ width: '900px', height: '82px' });
	});

	it('shows the preview image, or an empty frame without one', () => {
		const { rerender } = renderEditor();
		expect(screen.queryByRole('img')).not.toBeInTheDocument();

		rerender({ previewUri: 'data:image/png;base64,AA==' });
		expect(screen.getByRole('img', { name: 'plot()' })).toHaveAttribute('src', 'data:image/png;base64,AA==');
	});

	it('shows the waiting note under the frame, in place of the scaled note', async () => {
		const { user, rerender } = renderEditor();
		await retype(user, widthBox(), '2200');
		await user.keyboard('{Enter}');
		expect(screen.getByText(/Preview scaled down to fit/)).toBeInTheDocument();

		rerender({ status: 'waiting' as PlotPreviewStatus });
		advance(BUSY_SHOW_DELAY_MS);
		expect(screen.getByText(WAITING, { selector: '.plot-size-waiting-note' })).toBeInTheDocument();
		// Each size box has its own status region for errors, so find the note by its selector.
		expect(screen.getByText(WAITING, { selector: '[role=status]' })).toBeInTheDocument();
		expect(screen.queryByText(/Preview scaled down to fit/)).not.toBeInTheDocument();
	});

	it('shows the unavailable note under the frame, like a failed draw', () => {
		const { rerender } = renderEditor({ status: 'waiting' });
		advance(BUSY_SHOW_DELAY_MS);

		rerender({ status: 'unavailable' as PlotPreviewStatus });
		expect(screen.getByText('This plot is no longer available.', { selector: '.plot-size-failed-note' })).toBeInTheDocument();
		expect(screen.getByText('This plot is no longer available.', { selector: '[role=status]' })).toBeInTheDocument();
		expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
	});

	it('shows a note and hides the old preview when the draw fails', () => {
		renderEditor({ previewUri: 'data:image/png;base64,AA==', status: 'failed' });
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
		renderEditor({ drawFailed: true, previewUri: 'data:image/png;base64,AA==', status: 'drawing' });
		expect(screen.getByText('The plot could not be drawn at this size.', { selector: '.plot-size-failed-note' })).toBeInTheDocument();
		expect(screen.queryByRole('img')).not.toBeInTheDocument();
	});

	it.each(['waiting', 'drawing'] as const)('shows the progress bar while %s', status => {
		const { rerender } = renderEditor();
		expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();

		rerender({ status });
		expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
		advance(BUSY_SHOW_DELAY_MS);
		expect(screen.getByRole('progressbar')).toBeInTheDocument();
	});

	it('keeps the progress bar when the wait turns into the draw', () => {
		const { rerender } = renderEditor({ status: 'waiting' });
		advance(BUSY_SHOW_DELAY_MS);
		rerender({ status: 'drawing' as PlotPreviewStatus });
		expect(screen.getByRole('progressbar')).toBeInTheDocument();
	});

	it('does not flash the progress bar or waiting note for a quick draw', () => {
		const { rerender } = renderEditor({ status: 'waiting' });
		advance(BUSY_SHOW_DELAY_MS - 1);
		rerender({ status: 'drawing' as PlotPreviewStatus });
		advance(BUSY_SHOW_DELAY_MS - 1);
		expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
		rerender({ status: 'idle' as PlotPreviewStatus });
		advance(BUSY_SHOW_DELAY_MS);
		expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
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

		it('commits a typed size before its delay', async () => {
			const { user, onCommit, commitPending } = renderWithHandle();

			await retype(user, widthBox(), '640');
			commitPending();

			expect(onCommit).toHaveBeenCalledExactlyOnceWith({ width: 640, height: 200 }, 'typed');
		});

		it('commits a pending handle arrow-key resize', async () => {
			const { user, onCommit, commitPending } = renderWithHandle();

			handle().focus();
			await user.keyboard('{ArrowRight}');
			commitPending();

			expect(onCommit).toHaveBeenCalledExactlyOnceWith({ width: 410, height: 200 }, 'drag');
		});

		it('does nothing during a pointer drag', async () => {
			const { user, onCommit, commitPending } = renderWithHandle();

			await user.pointer([
				{ keys: '[MouseLeft>]', target: handle(), coords: { clientX: 500, clientY: 300 } },
				{ target: handle(), coords: { clientX: 550, clientY: 320 } },
			]);
			commitPending();

			expect(onCommit).not.toHaveBeenCalled();
		});
	});

	it('does not let Enter in the size boxes bubble out of the editor', async () => {
		const { user } = renderEditor();
		// React handles events at its root, so listen outside the root, as a host would.
		const hostKeyDown = vi.fn();
		document.body.addEventListener('keydown', hostKeyDown);
		try {
			await retype(user, widthBox(), '640');
			expect(hostKeyDown).toHaveBeenCalled();
			hostKeyDown.mockClear();
			await user.keyboard('{Enter}');

			expect(hostKeyDown).not.toHaveBeenCalled();
		} finally {
			document.body.removeEventListener('keydown', hostKeyDown);
		}
	});

	it('a click on the handle without moving does not commit the scaled frame size', async () => {
		const { user, onCommit } = renderEditor();
		await retype(user, widthBox(), '2200');
		await user.keyboard('{Enter}');
		onCommit.mockClear();

		await user.pointer([
			{ keys: '[MouseLeft>]', target: handle(), coords: { clientX: 500, clientY: 300 } },
			{ keys: '[/MouseLeft]', target: handle(), coords: { clientX: 500, clientY: 300 } },
		]);
		advance(300);

		expect(onCommit).not.toHaveBeenCalled();
		expect(widthBox()).toHaveValue(2200);
	});

	it('a drag on a scaled preview keeps the typed size and its scale', async () => {
		const { user, onCommit } = renderEditor();
		const frame = screen.getByTestId('plot-size-frame');
		await retype(user, widthBox(), '1000');
		await retype(user, heightBox(), '750');
		await user.keyboard('{Enter}');
		expect(frame).toHaveStyle({ width: '533px', height: '400px' });
		onCommit.mockClear();

		// The preview is at 8/15 scale, so 32 px of movement is 60 px of plot.
		await user.pointer([
			{ keys: '[MouseLeft>]', target: handle(), coords: { clientX: 500, clientY: 300 } },
			{ target: handle(), coords: { clientX: 532, clientY: 300 } },
			{ keys: '[/MouseLeft]', target: handle(), coords: { clientX: 532, clientY: 300 } },
		]);

		expect(onCommit).toHaveBeenCalledExactlyOnceWith({ width: 1060, height: 750 }, 'drag');
		expect(widthBox()).toHaveValue(1060);
		expect(frame).toHaveStyle({ width: '565px', height: '400px' });
		expect(screen.getByText('Preview scaled down to fit. The plot will be copied at 1060 x 750.')).toBeInTheDocument();
	});

	it('a click on the handle commits a pending arrow-key resize', async () => {
		const { user, onCommit } = renderEditor();
		handle().focus();
		await user.keyboard('{ArrowRight}');
		await user.pointer({ keys: '[MouseLeft]', target: handle(), coords: { clientX: 500, clientY: 300 } });

		expect(onCommit).toHaveBeenCalledExactlyOnceWith({ width: 410, height: 200 }, 'drag');
		advance(300);
		expect(onCommit).toHaveBeenCalledOnce();
	});

	it('handle arrow keys step from the real size when the frame is scaled', async () => {
		const { user, onCommit } = renderEditor();

		await retype(user, widthBox(), '2200');
		await user.keyboard('{Enter}');
		onCommit.mockClear();

		handle().focus();
		await user.keyboard('{ArrowRight}');
		advance(300);

		expect(onCommit).toHaveBeenCalledWith({ width: 2210, height: 200 }, 'drag');
		expect(screen.getByText('Preview scaled down to fit. The plot will be copied at 2210 x 200.')).toBeInTheDocument();
	});

	it('reports the area size on mount, during a drag, and after a typed size', async () => {
		const { user, onAreaSizeChange } = renderEditor();
		expect(onAreaSizeChange).toHaveBeenLastCalledWith({ width: 400, height: 200 });

		await user.pointer([
			{ keys: '[MouseLeft>]', target: handle(), coords: { clientX: 500, clientY: 300 } },
			{ target: handle(), coords: { clientX: 550, clientY: 320 } },
		]);
		expect(onAreaSizeChange).toHaveBeenLastCalledWith({ width: 450, height: 220 });
		await user.pointer({ keys: '[/MouseLeft]', target: handle(), coords: { clientX: 550, clientY: 320 } });

		expect(onAreaSizeChange).toHaveBeenLastCalledWith({ width: 450, height: 220 });

		await retype(user, widthBox(), '2200');
		await retype(user, heightBox(), '200');
		await user.keyboard('{Enter}');
		expect(onAreaSizeChange).toHaveBeenLastCalledWith({ width: 600, height: 55 });
	});

	it('keeps the status live region rendered and shown while idle', () => {
		const style = document.createElement('style');
		style.textContent = readFileSync(`${import.meta.dirname}/../../browser/modalDialogs/plotSizeEditor.css`, 'utf8');
		document.head.appendChild(style);
		try {
			renderEditor();
			const status = screen.getAllByRole('status').find(e => e.classList.contains('plot-size-status'));
			expect(status).toBeInTheDocument();
			expect(status).toBeEmptyDOMElement();
			expect(mainWindow.getComputedStyle(status!).display).not.toBe('none');
		} finally {
			style.remove();
		}
	});
});
