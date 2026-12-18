/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/// <reference types="@testing-library/jest-dom/vitest" />

import { act, cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Emitter } from '../../../../../base/common/event.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { useState } from 'react';
import { PositronDynamicModalDialog, PositronDynamicModalDialogProps } from '../positronDynamicModalDialog.js';

describe('PositronDynamicModalDialog', () => {
	const disposables = ensureNoLeakedDisposables();

	// The dialog renders through a modal renderer in the app; these tests render it directly, so
	// they register the unmount that setupRTLRenderer would otherwise register.
	afterEach(cleanup);

	// restoreMocks undoes vi.spyOn but not vi.stubGlobal, so a stubbed ResizeObserver would
	// otherwise outlive the test that installed it.
	afterEach(() => vi.unstubAllGlobals());

	let resize: Emitter<UIEvent>;
	let keyDown: Emitter<KeyboardEvent>;

	beforeEach(() => {
		resize = disposables.add(new Emitter<UIEvent>());
		keyDown = disposables.add(new Emitter<KeyboardEvent>());
	});

	/**
	 * Renders the dialog with a stand-in for its renderer. The component reaches into the renderer
	 * only for its events, so an emitter is the whole surface it needs.
	 */
	function renderDialog(overrides: Partial<PositronDynamicModalDialogProps> = {}) {
		const renderer = stubInterface<PositronDynamicModalDialogProps['renderer']>({
			onKeyDown: keyDown.event,
			onResize: resize.event
		});
		const element = (props: Partial<PositronDynamicModalDialogProps>) => (
			<PositronDynamicModalDialog
				content={<button>Inside</button>}
				renderer={renderer}
				title='My Dialog'
				width={400}
				{...props}
			/>
		);
		const result = render(element(overrides));
		return {
			...result,
			/** Re-renders the same dialog, with the same renderer, with more props merged in. */
			rerenderWith: (more: Partial<PositronDynamicModalDialogProps>) => result.rerender(element({ ...overrides, ...more }))
		};
	}

	/**
	 * Supplies the widths that happy-dom, which does no layout, cannot compute: the container's
	 * clientWidth (the window) and the box's offsetWidth (the dialog after the CSS cap). Heights are
	 * fixed so the vertical math stays out of the way.
	 */
	function mockLayout(containerWidth: () => number, boxWidth: () => number) {
		vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
		vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
		vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(containerWidth);
		vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(boxWidth);
	}

	it('exposes itself as a modal dialog named by its title', () => {
		renderDialog();

		const dialog = screen.getByRole('dialog');

		expect({
			ariaModal: dialog.getAttribute('aria-modal'),
			namedByTheTitle: dialog.getAttribute('aria-labelledby') === screen.getByText('My Dialog').id,
		}).toEqual({ ariaModal: 'true', namedByTheTitle: true });
	});

	it('moves focus to the dialog box on mount rather than to a control inside it', () => {
		// The dialog opens with no control armed; the first Tab or Shift-Tab picks one. Focusing a
		// control would land on the title bar's close button, arming Enter to close the dialog.
		renderDialog({ onCancel: () => { } });

		expect(screen.getByRole('dialog')).toHaveFocus();
	});

	it('leaves focus where a control inside claimed it with autoFocus', () => {
		// The component leaves an autoFocused control alone rather than moving focus to the box. A
		// dialog whose content opens on a text input relies on this; no footer autoFocuses a button.
		renderDialog({ footer: <button autoFocus>Cancel</button> });

		expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
	});

	it('lets Enter in a text input reach the form\'s submit button', async () => {
		// The content and footer sit inside a <form>, so the browser answers Enter from a control
		// inside it by clicking the first type='submit' button. This is the only way Enter acts on
		// a dialog now that no footer takes the opening focus.
		const onSubmit = vi.fn();
		renderDialog({
			content: <input aria-label='Name' type='text' />,
			footer: <button type='submit' onClick={onSubmit}>OK</button>
		});

		await userEvent.click(screen.getByRole('textbox', { name: 'Name' }));
		await userEvent.keyboard('{Enter}');

		expect(onSubmit).toHaveBeenCalledOnce();
	});

	it('does not mark the only open dialog as nested', () => {
		const { container } = renderDialog();

		// The container is a structural div with no role or text of its own, and the class is the
		// contract the CSS keys off, so there is no semantic query for it.
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- see above
		expect(container.querySelector('.positron-dynamic-modal-dialog-box-container')).not.toHaveClass('nested');
	});

	it('marks a dialog opened while another is already open as nested', () => {
		const first = renderDialog();
		const second = renderDialog();

		// eslint-disable-next-line eslint-js/no-restricted-syntax -- structural div, see above
		expect(first.container.querySelector('.positron-dynamic-modal-dialog-box-container')).not.toHaveClass('nested');
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- structural div, see above
		expect(second.container.querySelector('.positron-dynamic-modal-dialog-box-container')).toHaveClass('nested');
	});

	it('stops marking dialogs nested once the earlier ones have closed', () => {
		const first = renderDialog();
		const second = renderDialog();
		second.unmount();
		first.unmount();

		const third = renderDialog();

		// eslint-disable-next-line eslint-js/no-restricted-syntax -- structural div, see above
		expect(third.container.querySelector('.positron-dynamic-modal-dialog-box-container')).not.toHaveClass('nested');
	});

	it('Escape calls onCancel', () => {
		const onCancel = vi.fn();
		renderDialog({ onCancel });

		keyDown.fire(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

		expect(onCancel).toHaveBeenCalledTimes(1);
	});

	it('leaves Enter to the form rather than to a default button', () => {
		const onDefaultButton = vi.fn();
		renderDialog({ footer: <button className='default' onClick={onDefaultButton}>OK</button> });

		keyDown.fire(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

		expect(onDefaultButton).not.toHaveBeenCalled();
	});

	it('moves up to keep its bottom on screen when its content grows', () => {
		// happy-dom does no layout, so the heights are supplied and the resize is fired by hand.
		let dialogHeight = 300;
		vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
		vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => dialogHeight);
		let onResize: ResizeObserverCallback = () => undefined;
		vi.stubGlobal('ResizeObserver', class {
			constructor(callback: ResizeObserverCallback) { onResize = callback; }
			observe() { }
			disconnect() { }
		});
		renderDialog();
		expect(screen.getByRole('dialog')).toHaveStyle({ top: '250px' });

		dialogHeight = 700;
		act(() => onResize([], stubInterface<ResizeObserver>({})));

		// 800 tall container, 700 tall dialog, 40px gutter: the bottom sits at the gutter.
		expect(screen.getByRole('dialog')).toHaveStyle({ top: '60px' });
	});

	it('caps its width to the window, minus the gutters', () => {
		renderDialog({ width: 700 });

		expect(screen.getByRole('dialog')).toHaveStyle({ width: '700px', maxWidth: 'calc(100% - 80px)' });
	});

	it('keeps a shrunk dialog on screen when its width prop changes', () => {
		mockLayout(() => 600, () => 520);
		const { rerenderWith } = renderDialog({ width: 400 });

		rerenderWith({ width: 700 });

		// Clamping with the width prop, 600 - 700 - 40, would put the dialog at -140px.
		expect(screen.getByRole('dialog')).toHaveStyle({ left: '40px' });
	});

	it('moves the dialog back inside the window when the window narrows', () => {
		let containerWidth = 1200;
		let boxWidth = 700;
		mockLayout(() => containerWidth, () => boxWidth);
		renderDialog({ width: 700 });
		expect(screen.getByRole('dialog')).toHaveStyle({ left: '250px' });

		containerWidth = 600;
		boxWidth = 520;
		act(() => resize.fire(new UIEvent('resize')));

		expect(screen.getByRole('dialog')).toHaveStyle({ left: '40px' });
	});

	it('centers the dialog again when the window widens after narrowing', () => {
		let containerWidth = 1200;
		let boxWidth = 700;
		mockLayout(() => containerWidth, () => boxWidth);
		renderDialog({ width: 700 });

		containerWidth = 600;
		boxWidth = 520;
		act(() => resize.fire(new UIEvent('resize')));
		containerWidth = 1200;
		boxWidth = 700;
		act(() => resize.fire(new UIEvent('resize')));

		expect(screen.getByRole('dialog')).toHaveStyle({ left: '250px', top: '250px' });
	});

	it('centers a dialog dragged in a narrow window again when the window widens', async () => {
		let containerWidth = 600;
		let boxWidth = 520;
		mockLayout(() => containerWidth, () => boxWidth);
		vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockReturnValue(40);
		vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockReturnValue(250);
		renderDialog({ width: 700 });
		await userEvent.pointer([
			{ keys: '[MouseLeft>]', target: screen.getByText('My Dialog'), coords: { clientX: 0, clientY: 0 } },
			{ coords: { clientX: 100, clientY: 50 } },
			{ keys: '[/MouseLeft]' }
		]);

		containerWidth = 1200;
		boxWidth = 700;
		act(() => resize.fire(new UIEvent('resize')));

		expect(screen.getByRole('dialog')).toHaveStyle({ left: '250px', top: '250px' });
	});

	it('drags a shrunk dialog up and down without moving it past the left edge', async () => {
		// A 600 wide window caps the dialog at about 520 (its 1px borders add 2), so it sits at
		// left 40, top 250, and only has room to move vertically.
		mockLayout(() => 600, () => 520);
		vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockReturnValue(40);
		vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockReturnValue(250);
		renderDialog({ width: 700 });

		await userEvent.pointer([
			{ keys: '[MouseLeft>]', target: screen.getByText('My Dialog'), coords: { clientX: 0, clientY: 0 } },
			{ coords: { clientX: 100, clientY: 50 } },
			{ keys: '[/MouseLeft]' }
		]);

		// Clamping with the width prop, 600 - 700 - 40, would put the dialog at -140px, and the
		// "pinned" check would refuse the drag altogether.
		expect(screen.getByRole('dialog')).toHaveStyle({ left: '40px', top: '300px' });
	});

	it('does not mark a dialog nested when it replaces one in the same commit', () => {
		// A multi-step flow renders a different component per step, each with its own dialog, so the
		// incoming dialog mounts and the outgoing one unmounts in the same commit. If the incoming
		// dialog decided its nesting during render it would see the outgoing one still counted, and
		// the workbench would stop being dimmed from step two onward.
		const renderer = stubInterface<PositronDynamicModalDialogProps['renderer']>({
			onKeyDown: keyDown.event,
			onResize: resize.event
		});
		const StepOne = () => (
			<PositronDynamicModalDialog content={<span>First step content</span>} renderer={renderer} title='One' width={400} />
		);
		const StepTwo = () => (
			<PositronDynamicModalDialog content={<span>Second step content</span>} renderer={renderer} title='Two' width={400} />
		);
		function Flow() {
			const [step, setStep] = useState(1);
			return (
				<>
					<button onClick={() => setStep(2)}>Next</button>
					{step === 1 ? <StepOne /> : <StepTwo />}
				</>
			);
		}
		const { container } = render(<Flow />);

		act(() => {
			screen.getByRole('button', { name: 'Next' }).click();
		});

		expect(screen.getByText('Second step content')).toBeInTheDocument();
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- structural div, no semantic query
		expect(container.querySelector('.positron-dynamic-modal-dialog-box-container')).not.toHaveClass('nested');
	});
});
