/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './positronDynamicModalDialog.css';
import '../../../../base/browser/ui/positronComponents/positronScrollbar.css';

// React.
import { ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

// Other dependencies.
import * as DOM from '../../../../base/browser/dom.js';
import { TitleBar } from './components/titleBar.js';
import { positronClassNames } from '../../../../base/common/positronUtilities.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { PositronModalReactRenderer } from '../../../../base/browser/positronModalReactRenderer.js';
import { useModalDialogKeyboard } from '../positronModalDialog/useModalDialogKeyboard.js';

/**
 * The gutter where the dialog box cannot be moved.
 */
const kGutter = 40;

/**
 * The number of dynamic modal dialogs currently mounted. A dialog that opens while another is
 * already open dims nothing of its own, so the two backdrops do not compound into twice the
 * darkness.
 */
let openDialogCount = 0;

/**
 * PositronDynamicModalDialogProps interface.
 */
export interface PositronDynamicModalDialogProps {
	renderer: PositronModalReactRenderer;
	title: string;
	titleDescription?: string;
	width: number;
	content: ReactNode;
	contentMinHeight?: number;
	contentMaxHeight?: number;
	footer?: ReactNode;
	onCancel?: () => void;
}

/**
 * DialogBoxState interface.
 */
interface DialogBoxState {
	dragging: boolean;
	dragOffsetLeft: number;
	dragOffsetTop: number;
	left: number;
	top: number;
}

/**
 * The initial dialog box state.
 */
const kInitialDialogBoxState: DialogBoxState = {
	dragging: false,
	dragOffsetLeft: 0,
	dragOffsetTop: 0,
	left: 0,
	top: 0
};

/**
 * Clamps a dialog box position on one axis so the box stays inside the gutters.
 * @param position The wanted left or top.
 * @param containerSize The container's width or height.
 * @param boxSize The box's measured width or height.
 * @returns The position, moved inside the gutters. The leading gutter wins when the box does not fit.
 */
function clampToGutter(position: number, containerSize: number, boxSize: number) {
	return Math.max(Math.min(Math.max(position, kGutter), containerSize - boxSize - kGutter), kGutter);
}

/**
 * Centers a dialog box on one axis, but no closer to the leading edge than the gutter.
 * @param containerSize The container's width or height.
 * @param boxSize The box's measured width or height.
 * @returns The left or top that centers the box.
 */
function centerInGutter(containerSize: number, boxSize: number) {
	return Math.max(containerSize / 2 - boxSize / 2, kGutter);
}

/**
 * PositronDynamicModalDialog component. A modal dialog that uses flex column layout with three zones:
 * a fixed-height title bar, a variable-height content area (children) that grows/shrinks between
 * min and max height constraints, and a fixed-height action bar.
 * @param props A PositronDynamicModalDialogProps that contains the component properties.
 * @returns The rendered component.
 */
export const PositronDynamicModalDialog = (props: PositronDynamicModalDialogProps) => {
	// Reference hooks.
	const dialogContainerRef = useRef<HTMLDivElement>(undefined!);
	const dialogBoxRef = useRef<HTMLDivElement>(undefined!);
	const hasBeenPositioned = useRef(false);

	// Id hooks. The title element carries this id and aria-labelledby points at it, which is what
	// gives the dialog its accessible name.
	const titleId = useId();

	// State hooks.
	const [dialogBoxState, setDialogBoxState] = useState(kInitialDialogBoxState);

	// Whether this dialog opened while another was already open. Decided once, when this dialog
	// mounts, and never revised: a dialog does not start or stop dimming because something above it
	// came and went.
	//
	// The count is read in a layout effect rather than during render. A flow that swaps one dialog
	// component for another, as the new data connection flow does per step, mounts the incoming
	// dialog and unmounts the outgoing one in the same commit. Render runs before the outgoing
	// dialog's cleanup, so reading the count there would see it still open and latch this dialog as
	// nested for its whole life, leaving the workbench undimmed from the second step on. Layout
	// effects run after that cleanup, and before paint, so there is no flash.
	const [isNested, setIsNested] = useState(false);
	useLayoutEffect(() => {
		setIsNested(openDialogCount > 0);
		openDialogCount++;
		return () => { openDialogCount--; };
	}, []);

	// Center the dialog box on initial mount. On a later width change, keep the current position but
	// clamp it to keep the dialog on screen. useLayoutEffect ensures the position is applied before
	// the browser paints, avoiding a visible flash at 0,0.
	//
	// Position math uses the box's measured size, not props.width: in a window narrower than
	// props.width, the CSS cap below makes the box narrower than the prop says.
	useLayoutEffect(() => {
		setDialogBoxState(prevDialogBoxState => {
			const effectiveWidth = dialogBoxRef.current.offsetWidth;
			const effectiveHeight = dialogBoxRef.current.offsetHeight;

			// On initial mount, center the dialog box.
			if (!hasBeenPositioned.current) {
				hasBeenPositioned.current = true;
				return {
					...prevDialogBoxState,
					left: centerInGutter(dialogContainerRef.current.clientWidth, effectiveWidth),
					top: centerInGutter(dialogContainerRef.current.clientHeight, effectiveHeight),
				};
			}

			// On subsequent renders, keep the current position but clamp to stay on screen.
			return {
				...prevDialogBoxState,
				left: clampToGutter(prevDialogBoxState.left, dialogContainerRef.current.clientWidth, effectiveWidth),
				top: clampToGutter(prevDialogBoxState.top, dialogContainerRef.current.clientHeight, effectiveHeight),
			};
		});
	}, [props.width]);

	// Content can grow after the dialog is placed (a section appears, a message wraps), which
	// would push the footer off screen. Move the dialog up just enough to keep its bottom visible.
	//
	// The observer runs after layout and before paint. flushSync applies the new top in that same
	// window; a plain state update would render in a later task, after a frame had already been
	// painted with the footer past the edge.
	useEffect(() => {
		const dialogBox = dialogBoxRef.current;
		const resizeObserver = new ResizeObserver(() => {
			flushSync(() => setDialogBoxState(prevDialogBoxState => {
				const maxTop = dialogContainerRef.current.clientHeight - dialogBox.offsetHeight - kGutter;
				if (!hasBeenPositioned.current || prevDialogBoxState.dragging || prevDialogBoxState.top <= maxTop) {
					return prevDialogBoxState;
				}
				return { ...prevDialogBoxState, top: Math.max(maxTop, kGutter) };
			}));
		});
		resizeObserver.observe(dialogBox);
		return () => resizeObserver.disconnect();
	}, []);

	// Escape cancels and Tab stays inside the dialog. Enter belongs to the <form> below: with the
	// focus on a control inside it, the browser answers Enter by clicking the form's submit button.
	// Letting the hook act on the key too would fire two different things for one keystroke.
	useModalDialogKeyboard({
		dialogBoxRef,
		enterHandledByCaller: true,
		keyboardSource: props.renderer,
		onCancel: props.onCancel
	});

	// Move focus into the dialog on mount. An ordinary element does not do this on its own, so a
	// keyboard user would otherwise still be focused on whatever was behind the dialog. The renderer
	// restores focus to that element when the dialog closes.
	useEffect(() => {
		const dialogBox = dialogBoxRef.current;

		// A control inside the dialog may have claimed focus already, through React's autoFocus.
		// The native dialog honored that too, so leave it where it is: a dialog whose content opens
		// on a text input puts the focus there rather than on the box.
		if (dialogBox.contains(DOM.getActiveElement())) {
			return;
		}

		// Otherwise focus the box itself, so the dialog opens with no control armed and the first
		// Tab or Shift-Tab is what picks one. The box carries role='dialog' with the title as its
		// accessible name, so a screen reader announces the dialog rather than one control inside
		// it, which is the placement the ARIA practices guide recommends for a dialog whose content
		// is a list or a body of text.
		//
		// Focusing the first control instead would land on the title bar's close button, since that
		// is the first one in the box. Enter and Space on a focused button activate it, so the
		// dialog would open with Enter armed to close it, and with no ring to say so: a Positron
		// Button only draws one for :focus-visible, which does not match focus moved after a click.
		// A dialog that wants Enter to act on arrival has to name that control with autoFocus. No
		// footer does, so Enter does nothing until the user Tabs to a button.
		dialogBox.focus();
	}, []);

	// Set up keyboard and resize event handlers.
	useEffect(() => {
		// Create a disposable store for the event handlers we'll add.
		const disposableStore = new DisposableStore();

		// Add the onResize event handler.
		disposableStore.add(props.renderer.onResize(e => {
			// Update the dialog box state.
			setDialogBoxState(prevDialogBoxState => {
				const effectiveWidth = dialogBoxRef.current.offsetWidth;
				const effectiveHeight = dialogBoxRef.current.offsetHeight;

				// Center the dialog box again, even one the user dragged. Keeping a dragged position
				// leaves a dialog that a narrow window pushed to the left gutter stuck there after the
				// window widens.
				return {
					...prevDialogBoxState,
					left: centerInGutter(dialogContainerRef.current.clientWidth, effectiveWidth),
					top: centerInGutter(dialogContainerRef.current.clientHeight, effectiveHeight),
				};
			});
		}));

		// Return the clean up for our event handlers.
		return () => disposableStore.dispose();
	}, [props.renderer, props.onCancel, props]);

	// Start drag handler.
	const startDragHandler = () => {
		// Update the dialog box state.
		setDialogBoxState(prevDialogBoxState => {
			const effectiveWidth = dialogBoxRef.current.offsetWidth;
			const effectiveHeight = dialogBoxRef.current.offsetHeight;

			// If the dialog box cannot be moved because it is pinned at the left or pinned at the top,
			// do not enter dragging mode.
			if (prevDialogBoxState.left + effectiveWidth >= dialogContainerRef.current.clientWidth ||
				prevDialogBoxState.top + effectiveHeight >= dialogContainerRef.current.clientHeight) {
				return prevDialogBoxState;
			}

			// Update the dialog box state, entering dragging mode and recording the drag offsets.
			const result: DialogBoxState = {
				...prevDialogBoxState,
				dragging: true,
				dragOffsetLeft: dialogBoxRef.current.offsetLeft,
				dragOffsetTop: dialogBoxRef.current.offsetTop
			};

			// Return the updated dialog box state.
			return result;
		});
	};

	/**
	 * Updates the dialog box state.
	 * @param prevDialogBoxState The previous dialog box state.
	 * @param x The horizontal drag distance.
	 * @param y The vertical drag distance.
	 * @param dragging A value which indicates whether to continue dragging.
	 * @returns The updated dialog box state.
	 */
	const updateDialogBoxState = (prevDialogBoxState: DialogBoxState, x: number, y: number, dragging: boolean): DialogBoxState => {
		// If we are not in dragging mode, do nothing.
		if (!prevDialogBoxState.dragging) {
			return prevDialogBoxState;
		}

		const effectiveWidth = dialogBoxRef.current.offsetWidth;
		const effectiveHeight = dialogBoxRef.current.offsetHeight;

		// Update the dialog box state.
		const result: DialogBoxState = {
			...prevDialogBoxState,
			dragging,
			left: clampToGutter(prevDialogBoxState.dragOffsetLeft + x, dialogContainerRef.current.clientWidth, effectiveWidth),
			top: clampToGutter(prevDialogBoxState.dragOffsetTop + y, dialogContainerRef.current.clientHeight, effectiveHeight)
		};

		// Return the updated dialog box state.
		return result;
	};

	/**
	 * The drag handler.
	 * @param x The horizontal drag distance.
	 * @param y The vertical drag distance.
	 */
	const dragHandler = (x: number, y: number) => {
		setDialogBoxState(prevDialogBoxState => updateDialogBoxState(prevDialogBoxState, x, y, true));
	};

	/**
	 * The stop drag handler.
	 * @param x The horizontal drag distance.
	 * @param y The vertical drag distance.
	 */
	const stopDragHandler = (x: number, y: number) => {
		setDialogBoxState(prevDialogBoxState => updateDialogBoxState(prevDialogBoxState, x, y, false));
	};

	// Render.
	return (
		<div ref={dialogContainerRef} className={positronClassNames('positron-dynamic-modal-dialog-box-container', { 'nested': isNested })}>
			<div
				ref={dialogBoxRef}
				aria-labelledby={titleId}
				aria-modal='true'
				className='positron-dynamic-modal-dialog-box'
				role='dialog'
				style={{
					left: dialogBoxState.left,
					top: dialogBoxState.top,
					width: props.width,
					// Keep the whole box, footer included, inside the gutter on a short window. The
					// content area is the flex item that gives up the height, and it scrolls.
					maxHeight: `calc(100% - ${kGutter * 2}px)`,
					// The same in a narrow window, such as at high zoom: the box gets narrower than
					// props.width rather than running past the right edge (#15483).
					maxWidth: `calc(100% - ${kGutter * 2}px)`,
				}}
				tabIndex={-1}
				// On web, BrowserWindow (window.ts) calls preventDefault() on every wheel event that
				// reaches the workbench container, which cancels native scrolling in the content
				// area. Stopping propagation here keeps the event from reaching that listener.
				onWheel={e => e.stopPropagation()}
			>
				<TitleBar title={props.title} titleDescription={props.titleDescription} titleId={titleId} onClose={props.onCancel} onDrag={dragHandler} onStartDrag={startDragHandler} onStopDrag={stopDragHandler} />
				{/*
					The content and footer are wrapped in a <form> so that Enter in an input reaches
					the footer: the browser answers it by clicking the form's first type='submit'
					button, which is how a dialog gets Enter without this component handling the key.
					Button defaults to type='button', so a footer chooses its own Enter target by
					marking exactly one button type='submit'.

					The submit never completes. Button calls preventDefault on the click, and
					submitting is that click's default action, so the button's onPressed runs and the
					form's submit event does not. onSubmit is here only to stop a form with no submit
					button at all from trying to navigate.
				*/}
				<form className='positron-dynamic-modal-dialog-form' onSubmit={event => event.preventDefault()}>
					<div className='content-area positron-scrollbar' style={{
						minHeight: props.contentMinHeight,
						maxHeight: props.contentMaxHeight,
					}}>
						{props.content}
					</div>
					{props.footer}
				</form>
			</div>
		</div>
	);
};
