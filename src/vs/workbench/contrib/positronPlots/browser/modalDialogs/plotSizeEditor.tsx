/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './plotSizeEditor.css';

// React.
import React, { useEffect, useId, useImperativeHandle, useRef, useState } from 'react';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { ProgressBar } from '../../../../../base/browser/ui/positronComponents/progressBar.js';
import { LabeledTextInput } from '../../../../browser/positronComponents/positronModalDialog/components/labeledTextInput.js';
import { Checkbox } from '../../../../browser/positronComponents/positronModalDialog/components/checkbox.js';
import { IPlotSize } from '../../../../services/positronPlots/common/sizingPolicy.js';
import { IHoverManager } from '../../../../../platform/hover/browser/hoverManager.js';
import { linkedHeight, linkedWidth, ratioOf } from './aspectRatioLock.js';
import { MAX_PLOT_SIZE, MIN_PLOT_SIZE, parsePlotDimension, PlotSizeError, PlotSizeUnit, resizeFromDrag, TYPED_SIZE_DELAY_MS } from './plotSizeLimits.js';

/** The state of the preview drawing, as shown under the size boxes. */
export type PlotPreviewStatus = 'idle' | 'waiting' | 'drawing' | 'failed' | 'unavailable';

/** How long a wait or draw runs before its note or progress bar shows, so a quick draw does not flash them. */
export const BUSY_SHOW_DELAY_MS = 400;

/** True once `active` has stayed true for `delayMs`; false as soon as it turns false. */
function useDelayedFlag(active: boolean, delayMs: number): boolean {
	const [shown, setShown] = useState(false);
	useEffect(() => {
		if (!active) {
			setShown(false);
			return;
		}
		const timer = setTimeout(() => setShown(true), delayMs);
		return () => clearTimeout(timer);
	}, [active, delayMs]);
	return active && shown;
}

/** What made a size change: typing in the size boxes, the drag handle, or the host through `setSize`. */
export type PlotSizeCommitSource = 'typed' | 'drag' | 'set';

export interface PlotSizeEditorHandle {
	/** Commits a typed size or handle key resize still waiting on its timer. */
	commitPending: () => void;
	/** Shows and commits a size the host chose, e.g. a page size preset. A kept aspect ratio becomes the new size's. */
	setSize: (size: IPlotSize) => void;
}

export interface PlotSizeEditorProps {
	/** The starting size, which also counts as the first committed size. */
	initialSize: IPlotSize;
	/** Whether "Maintain aspect ratio" starts checked. */
	keepRatio: boolean;
	onKeepRatioChange: (keepRatio: boolean) => void;
	/** The largest size a drag can reach. */
	maxDragSize: IPlotSize;
	/** The largest valid width or height; defaults to MAX_PLOT_SIZE. */
	maxSize?: number;
	/** Shows sizes in this unit instead of pixels. Sizes passed in and out, and maxSize, are then in its steps. */
	unit?: PlotSizeUnit;
	/** The multiplier from the size to the drawn image's pixels; defaults to 1. */
	resolution?: number;
	/** Extra controls shown after the size boxes, on the same row. */
	children?: React.ReactNode;
	/** Extra options shown beside the Maintain aspect ratio checkbox. */
	extraOptions?: React.ReactNode;
	/** Shows the resize handle's hint as a workbench hover; without it the hint is only announced. */
	hoverManager?: IHoverManager;
	previewUri?: string;
	previewAlt: string;
	status: PlotPreviewStatus;
	/** Whether the last draw failed. The frame keeps showing that until a draw succeeds, even while redrawing. */
	drawFailed?: boolean;
	/** Called when the user settles on a new size: after typing stops, on Enter, or on drag release. */
	onCommit: (size: IPlotSize, source: PlotSizeCommitSource) => void;
	/** Called with whether the boxes hold a size that can be copied: valid, and not the size that just failed to draw. */
	onValidityChange: (valid: boolean) => void;
	/** Called with the preview area's size on mount and when the handle changes it, including during a drag. */
	onAreaSizeChange?: (size: IPlotSize) => void;
	/** A size the user can't change, e.g. a figure's own size: the boxes show it grayed out, and the handle hides. */
	fixed?: PlotSizeEditorFixedSize;
	/** Holds the size while a save or copy waits: the boxes turn read-only, the handle and keep-ratio off. */
	locked?: boolean;
	/**
	 * The note shown when the preview is scaled down to fit; defaults to Copy's wording. Returning
	 * undefined shows no note.
	 */
	scaledNote?: (size: IPlotSize, resolution: number) => string | undefined;
	ref?: React.Ref<PlotSizeEditorHandle>;
}

export interface PlotSizeEditorFixedSize {
	width: number;
	height: number;
	/** The unit's short name, such as "in". */
	unit: string;
	/** The size in pixels, for the preview frame. */
	pixels: IPlotSize;
}

const KEY_STEP = 10;
const KEY_STEP_LARGE = 50;

// Matches the frame's border in plotSizeEditor.css.
const FRAME_BORDER = 1;

const sameSize = (a: IPlotSize, b: IPlotSize) => a.width === b.width && a.height === b.height;

const errorMessage = (error: PlotSizeError | undefined, min: number, max: number, unit: PlotSizeUnit | undefined): string | undefined => {
	switch (error) {
		case 'empty':
			return localize('positron.plotSizeEditor.emptyError', "Enter a number.");
		case 'tooSmall':
			return unit
				? localize('positron.plotSizeEditor.tooSmallErrorUnit', "Enter at least {0} {1}.", min / unit.stepsPerUnit, unit.label)
				: localize('positron.plotSizeEditor.tooSmallError', "Enter at least {0} px.", min);
		case 'tooLarge':
			return unit
				? localize('positron.plotSizeEditor.tooLargeErrorUnit', "Enter at most {0} {1}.", max / unit.stepsPerUnit, unit.label)
				: localize('positron.plotSizeEditor.tooLargeError', "Enter at most {0} px.", max);
		default:
			return undefined;
	}
};

/** A fixed size value with its unit, such as "7 in". */
const fixedValue = (value: number, unit: string) => localize('positron.plotSizeEditor.fixedValue', "{0} {1}", value, unit);

/** Gets the typed size, if both boxes hold a valid size. */
const typedSize = (widthText: string, heightText: string, max: number, min: number, stepsPerUnit: number): IPlotSize | undefined => {
	const width = parsePlotDimension(widthText, max, min, stepsPerUnit);
	const height = parsePlotDimension(heightText, max, min, stepsPerUnit);
	if (width.error || height.error || width.value === undefined || height.value === undefined) {
		return undefined;
	}
	return { width: width.value, height: height.value };
};

/** The factor (at most 1) that scales a size down to fit within a maximum. */
const fitScale = (size: IPlotSize, max: IPlotSize) => Math.min(1, max.width / size.width, max.height / size.height);

const scaleBy = (size: IPlotSize, scale: number): IPlotSize =>
	({ width: Math.round(size.width * scale), height: Math.round(size.height * scale) });

/** Scales a size down to fit within a maximum, keeping its shape. */
export const fitWithin = (size: IPlotSize, max: IPlotSize): IPlotSize => scaleBy(size, fitScale(size, max));

/** The smallest box a typed size is fitted into, so a small opening size still leaves room. */
const MIN_TYPED_AREA: IPlotSize = { width: 600, height: 400 };

/** The box a typed size is fitted into: the area, at least MIN_TYPED_AREA, within the window. */
const typedAreaFor = (area: IPlotSize, max: IPlotSize): IPlotSize => ({
	width: Math.min(max.width, Math.max(MIN_TYPED_AREA.width, area.width)),
	height: Math.min(max.height, Math.max(MIN_TYPED_AREA.height, area.height)),
});

const copyScaledNote = (size: IPlotSize, resolution: number) => resolution === 1
	? localize('positron.plotSizeEditor.scaledNote', "Preview scaled down to fit. The plot will be copied at {0} x {1}.", size.width, size.height)
	: localize('positron.plotSizeEditor.scaledNoteResolution', "Preview scaled down to fit. The plot will be copied at {0} x {1} ({2}x resolution).", size.width, size.height, resolution);

/**
 * Width and height boxes, a "Maintain aspect ratio" checkbox, and a preview frame with a drag
 * handle. It only reports sizes through onCommit; the caller draws the preview.
 */
export const PlotSizeEditor = (props: PlotSizeEditorProps) => {
	const maxSize = props.maxSize ?? MAX_PLOT_SIZE;
	const minSize = props.unit?.min ?? MIN_PLOT_SIZE;
	const stepsPerUnit = props.unit?.stepsPerUnit ?? 1;
	/** The text a size box shows for a value in pixels or steps, e.g. 8.27 for 827 steps of 0.01 in. */
	const toText = (value: number) => String(value / stepsPerUnit);
	const parse = (text: string) => parsePlotDimension(text, maxSize, minSize, stepsPerUnit);
	const typed = (widthValue: string, heightValue: string) => typedSize(widthValue, heightValue, maxSize, minSize, stepsPerUnit);
	const [widthText, setWidthText] = useState(() => toText(props.initialSize.width));
	const [heightText, setHeightText] = useState(() => toText(props.initialSize.height));
	// The aspect ratio (width / height) kept while resizing, or undefined when unlocked.
	const [lockedRatio, setLockedRatio] = useState<number | undefined>(
		() => props.keepRatio ? ratioOf(props.initialSize.width, props.initialSize.height) : undefined
	);
	const [lastCommitted, setLastCommitted] = useState<IPlotSize>(props.initialSize);
	// The real size during a drag or a handle key resize, before it commits.
	const [liveSize, setLiveSize] = useState<IPlotSize | undefined>(undefined);
	// The preview's scale when that drag or key resize started; the frame keeps it until the commit.
	const [liveScale, setLiveScale] = useState(1);
	// The space the preview takes: the committed size, scaled down to fit typedAreaRef or the window.
	const [areaSize, setAreaSize] = useState<IPlotSize>(() => fitWithin(props.initialSize, props.maxDragSize));
	// Set at open and by each drag; typing never changes it, so typed sizes cannot grow the dialog.
	const typedAreaRef = useRef<IPlotSize | undefined>(undefined);
	typedAreaRef.current ??= typedAreaFor(fitWithin(props.initialSize, props.maxDragSize), props.maxDragSize);

	// Refs, so timer and pointer callbacks see the latest values.
	const lastCommittedRef = useRef(props.initialSize);
	const onCommitRef = useRef(props.onCommit);
	const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const dragRef = useRef<{ x: number; y: number; start: IPlotSize; scale: number; moved: boolean; last?: IPlotSize } | undefined>(undefined);
	const pairRef = useRef<HTMLDivElement>(null);
	const handleHintId = useId();
	const fixed = !!props.fixed;
	const resizeHint = localize('positron.plotSizeEditor.resizeHint', "Drag or use the arrow keys to resize");
	// An arrow-key resize of the handle that has not committed yet.
	const keyResizeRef = useRef<IPlotSize | undefined>(undefined);
	const keyScaleRef = useRef(1);

	useEffect(() => {
		onCommitRef.current = props.onCommit;
	}, [props.onCommit]);

	useEffect(() => () => clearTimeout(timerRef.current), []);

	const width = parse(widthText);
	const height = parse(heightText);
	const valid = !width.error && !height.error;

	const clearTimer = () => {
		clearTimeout(timerRef.current);
		timerRef.current = undefined;
		keyResizeRef.current = undefined;
	};

	/** Commits a size. A drag passes the preview's scale, so the frame stays where the pointer left it. */
	const commit = (size: IPlotSize, source: PlotSizeCommitSource, scale = 1) => {
		clearTimer();
		if (sameSize(size, lastCommittedRef.current)) {
			return;
		}
		lastCommittedRef.current = size;
		setLastCommitted(size);
		if (source === 'drag') {
			const area = fitWithin(scaleBy(size, scale), props.maxDragSize);
			typedAreaRef.current = typedAreaFor(area, props.maxDragSize);
			setAreaSize(area);
		} else {
			setAreaSize(fitWithin(size, typedAreaRef.current!));
		}
		onCommitRef.current(size, source);
	};

	const setBoxes = (size: IPlotSize) => {
		setWidthText(toText(size.width));
		setHeightText(toText(size.height));
	};

	// Typing.

	const scheduleTypedCommit = (size: IPlotSize | undefined) => {
		clearTimer();
		setLiveSize(undefined);
		if (size) {
			timerRef.current = setTimeout(() => commit(size, 'typed'), TYPED_SIZE_DELAY_MS);
		}
	};

	const commitTypedNow = () => {
		if (fixed) {
			return;
		}
		const size = typed(widthText, heightText);
		if (size) {
			commit(size, 'typed');
		} else {
			clearTimer();
		}
	};

	const updateWidth = (text: string) => {
		let linkedText = heightText;
		const value = parse(text).value;
		if (lockedRatio !== undefined && value !== undefined) {
			linkedText = toText(linkedHeight(value, lockedRatio));
		}
		setWidthText(text);
		setHeightText(linkedText);
		scheduleTypedCommit(typed(text, linkedText));
	};

	const updateHeight = (text: string) => {
		let linkedText = widthText;
		const value = parse(text).value;
		if (lockedRatio !== undefined && value !== undefined) {
			linkedText = toText(linkedWidth(value, lockedRatio));
		}
		setHeightText(text);
		setWidthText(linkedText);
		scheduleTypedCommit(typed(linkedText, text));
	};

	const pairKeyDownHandler = (e: React.KeyboardEvent) => {
		if (e.key === 'Enter') {
			// Keep a host from also acting on Enter (e.g. a dialog's default button).
			e.preventDefault();
			e.stopPropagation();
			commitTypedNow();
		}
	};

	// A typed size that was too large commits once a new maxSize (a lower resolution) allows it.
	const maxSizeRef = useRef(maxSize);
	useEffect(() => {
		if (maxSizeRef.current === maxSize) {
			return;
		}
		maxSizeRef.current = maxSize;
		const size = typed(widthText, heightText);
		if (size && !fixed && !dragRef.current && !keyResizeRef.current) {
			commit(size, 'typed');
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps -- runs only when maxSize changes
	}, [maxSize]);

	// Moving between the width and height boxes is not leaving the pair.
	const pairBlurHandler = (e: React.FocusEvent) => {
		if (!pairRef.current?.contains(e.relatedTarget as Node | null)) {
			commitTypedNow();
		}
	};

	// The ratio a new lock would capture from the current size, if the size is valid.
	const currentSize = typed(widthText, heightText);
	const currentRatio = currentSize ? ratioOf(currentSize.width, currentSize.height) : undefined;

	// A size that just failed to draw would fail again on Copy; typing another size allows it.
	const failedHere = props.status === 'failed' && !!currentSize && sameSize(currentSize, lastCommitted);
	const { onValidityChange } = props;
	useEffect(() => {
		if (!fixed) {
			onValidityChange(valid && !failedHere);
		}
	}, [valid, failedHere, fixed, onValidityChange]);

	// Fixing the size drops anything unsaved, so the boxes show the committed size once it is cleared.
	useEffect(() => {
		if (fixed) {
			clearTimer();
			dragRef.current = undefined;
			setLiveSize(undefined);
			setWidthText(String(lastCommittedRef.current.width / stepsPerUnit));
			setHeightText(String(lastCommittedRef.current.height / stepsPerUnit));
		}
	}, [fixed, stepsPerUnit]);

	const keepRatioChangedHandler = (checked: boolean) => {
		setLockedRatio(checked ? currentRatio : undefined);
		props.onKeepRatioChange(checked);
	};

	// The frame.

	// A fixed size fills the most room. During a drag or key resize the area follows the live size;
	// otherwise the committed size is scaled to fit it.
	const shownSize = props.fixed?.pixels ?? liveSize ?? lastCommitted;
	const shownArea = props.fixed ? fitWithin(props.fixed.pixels, props.maxDragSize)
		: liveSize ? fitWithin(scaleBy(liveSize, liveScale), props.maxDragSize) : areaSize;
	const frameSize = fitWithin(shownSize, shownArea);
	const scaled = !liveSize && !sameSize(frameSize, lastCommitted);
	const scaledNote = !fixed && scaled && valid
		? (props.scaledNote ?? copyScaledNote)(lastCommitted, props.resolution ?? 1)
		: undefined;

	const onAreaSizeChangeRef = useRef(props.onAreaSizeChange);
	useEffect(() => {
		onAreaSizeChangeRef.current = props.onAreaSizeChange;
	}, [props.onAreaSizeChange]);
	useEffect(() => {
		onAreaSizeChangeRef.current?.({ width: shownArea.width, height: shownArea.height });
	}, [shownArea.width, shownArea.height]);

	// Dragging.

	const pointerDownHandler = (e: React.PointerEvent<HTMLButtonElement>) => {
		if (e.button !== 0 || props.locked) {
			return;
		}
		e.currentTarget.setPointerCapture(e.pointerId);
		props.hoverManager?.hideHover();
		// A pending arrow-key resize commits first, so the drag starts from it.
		const keyScale = keyResizeRef.current ? keyScaleRef.current : undefined;
		flushKeyResize();
		// A typed size still waiting for its delay commits now, so the drag starts from it.
		const before = lastCommittedRef.current;
		if (timerRef.current !== undefined) {
			commitTypedNow();
		}
		// areaSize state lags a commit made just above, so recompute the area it set.
		const area = lastCommittedRef.current !== before ? fitWithin(lastCommittedRef.current, typedAreaRef.current!) : areaSize;
		// On a scaled preview the drag keeps the scale: the real size changes by the movement / scale.
		const scale = keyScale ?? fitScale(lastCommittedRef.current, area);
		dragRef.current = { x: e.clientX, y: e.clientY, start: lastCommittedRef.current, scale, moved: false };
		setLiveScale(scale);
	};

	const dragSize = (e: React.PointerEvent) => {
		const drag = dragRef.current!;
		const max = { width: Math.floor(props.maxDragSize.width / drag.scale), height: Math.floor(props.maxDragSize.height / drag.scale) };
		return resizeFromDrag(drag.start, (e.clientX - drag.x) / drag.scale, (e.clientY - drag.y) / drag.scale, lockedRatio, max, minSize);
	};

	const pointerMoveHandler = (e: React.PointerEvent) => {
		if (!dragRef.current) {
			return;
		}
		if (e.clientX === dragRef.current.x && e.clientY === dragRef.current.y && !dragRef.current.moved) {
			return;
		}
		dragRef.current.moved = true;
		const size = dragSize(e);
		dragRef.current.last = size;
		setLiveSize(size);
		setBoxes(size);
	};

	const pointerUpHandler = (e: React.PointerEvent) => {
		if (!dragRef.current) {
			return;
		}
		const drag = dragRef.current;
		const moved = drag.moved || e.clientX !== drag.x || e.clientY !== drag.y;
		const size = dragSize(e);
		dragRef.current = undefined;
		setLiveSize(undefined);
		// A click without movement leaves the size alone.
		if (!moved) {
			return;
		}
		setBoxes(size);
		commit(size, 'drag', drag.scale);
	};

	// A drag that ends without a release (a lost capture) keeps the size last shown, as a release would.
	const pointerCancelHandler = () => {
		const drag = dragRef.current;
		dragRef.current = undefined;
		setLiveSize(undefined);
		if (drag?.last) {
			setBoxes(drag.last);
			commit(drag.last, 'drag', drag.scale);
		}
	};

	// Commits a pending arrow-key resize at once, so a host acting next sees the new size.
	const flushKeyResize = () => {
		const size = keyResizeRef.current;
		if (size) {
			setLiveSize(undefined);
			commit(size, 'drag', keyScaleRef.current);
			status(props.unit
				? localize('positron.plotSizeEditor.sizeAnnouncementUnit', "{0} x {1} {2}", toText(size.width), toText(size.height), props.unit.label)
				: localize('positron.plotSizeEditor.sizeAnnouncement', "{0} x {1}", size.width, size.height));
		}
	};

	// A host action such as Copy may not take focus, so it commits through this, not on blur.
	useImperativeHandle(props.ref, () => ({
		commitPending: () => {
			if (dragRef.current) {
				return;
			}
			if (keyResizeRef.current) {
				flushKeyResize();
			} else {
				commitTypedNow();
			}
		},
		setSize: (size: IPlotSize) => {
			if (dragRef.current) {
				return;
			}
			clearTimer();
			setLiveSize(undefined);
			setBoxes(size);
			if (lockedRatio !== undefined) {
				setLockedRatio(ratioOf(size.width, size.height));
			}
			commit(size, 'set');
		},
	}));

	const handleKeyDownHandler = (e: React.KeyboardEvent) => {
		if (props.locked) {
			return;
		}
		if (e.key === 'Enter' || e.key === ' ') {
			flushKeyResize();
			return;
		}
		const step = e.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
		const deltas: Record<string, [number, number]> = {
			ArrowLeft: [-step, 0],
			ArrowRight: [step, 0],
			ArrowUp: [0, -step],
			ArrowDown: [0, step],
		};
		const delta = deltas[e.key];
		if (!delta || dragRef.current) {
			return;
		}
		e.preventDefault();
		// Keys step from the real size, so they work on sizes larger than maxDragSize.
		const size = resizeFromDrag(shownSize, delta[0], delta[1], lockedRatio, { width: maxSize, height: maxSize }, minSize);
		if (!keyResizeRef.current) {
			keyScaleRef.current = fitScale(lastCommitted, areaSize);
			setLiveScale(keyScaleRef.current);
		}
		setLiveSize(size);
		setBoxes(size);
		clearTimer();
		keyResizeRef.current = size;
		timerRef.current = setTimeout(flushKeyResize, TYPED_SIZE_DELAY_MS);
	};

	const showWaiting = useDelayedFlag(props.status === 'waiting', BUSY_SHOW_DELAY_MS);
	// One flag for both, so the bar does not restart when the wait turns into the draw.
	const showBusy = useDelayedFlag(props.status === 'waiting' || props.status === 'drawing', BUSY_SHOW_DELAY_MS);
	const failedNote = localize('positron.plotSizeEditor.failed', "The plot could not be drawn at this size.");
	const showFailed = props.status === 'failed' || !!props.drawFailed;
	const unavailable = props.status === 'unavailable';
	const errorNote = showFailed ? failedNote :
		unavailable ? localize('positron.plotSizeEditor.unavailable', "This plot is no longer available.") : undefined;
	const waitingNote = showWaiting ? localize('positron.plotSizeEditor.waiting', "Waiting for the console to finish...") : undefined;
	let statusNote = '';
	if (waitingNote) {
		statusNote = waitingNote;
	} else if (props.status === 'failed' || unavailable) {
		statusNote = errorNote!;
	}

	return (
		<div className='plot-size-editor'>
			<div className='plot-size-inputs'>
				{/* Not a control: the wrapper only sees Enter and focus leaving the two boxes in it. */}
				{/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
				<div ref={pairRef} className={fixed ? 'plot-size-pair fixed' : 'plot-size-pair'} onBlur={pairBlurHandler} onKeyDown={pairKeyDownHandler}>
					<LabeledTextInput
						errorMsg={fixed ? undefined : errorMessage(width.error, minSize, maxSize, props.unit)}
						label={localize('positron.plotSizeEditor.width', "Width")}
						max={maxSize / stepsPerUnit}
						min={minSize / stepsPerUnit}
						readOnly={fixed || props.locked}
						step={1 / stepsPerUnit}
						type={fixed ? 'text' : 'number'}
						value={props.fixed ? fixedValue(props.fixed.width, props.fixed.unit) : widthText}
						onChange={e => updateWidth(e.target.value)}
					/>
					<LabeledTextInput
						errorMsg={fixed ? undefined : errorMessage(height.error, minSize, maxSize, props.unit)}
						label={localize('positron.plotSizeEditor.height', "Height")}
						max={maxSize / stepsPerUnit}
						min={minSize / stepsPerUnit}
						readOnly={fixed || props.locked}
						step={1 / stepsPerUnit}
						type={fixed ? 'text' : 'number'}
						value={props.fixed ? fixedValue(props.fixed.height, props.fixed.unit) : heightText}
						onChange={e => updateHeight(e.target.value)}
					/>
					{props.unit && !fixed && <span className='plot-size-unit'>{props.unit.label}</span>}
				</div>
				{props.children}
			</div>
			<div className='plot-size-options'>
				{/* A fixed size keeps its own ratio, so it shows checked; the key remounts it with the real state after. */}
				<Checkbox
					key={fixed ? 'fixed' : 'free'}
					disabled={fixed || props.locked || (lockedRatio === undefined && currentRatio === undefined)}
					initialChecked={fixed || lockedRatio !== undefined}
					label={localize('positron.plotSizeEditor.maintainAspectRatio', "Maintain aspect ratio")}
					onChanged={keepRatioChangedHandler}
				/>
				{props.extraOptions}
			</div>
			<div className='plot-size-activity'>
				<div className='plot-size-progress'>
					{showBusy && <ProgressBar />}
				</div>
				{/* The notes show under the frame; this region announces them. */}
				<div className='plot-size-status plot-size-offscreen' data-testid='plot-size-status' role='status'>{statusNote}</div>
			</div>
			<div
				className='plot-size-area'
				style={{ width: shownArea.width + 2 * FRAME_BORDER, height: shownArea.height + 2 * FRAME_BORDER }}
			>
				<div
					className='plot-size-frame'
					data-testid='plot-size-frame'
					style={{ width: frameSize.width, height: frameSize.height }}
				>
					{props.previewUri && !showFailed && <img alt={props.previewAlt} className={'plot-size-preview' + (unavailable ? ' plot-size-stale' : '')} src={props.previewUri} />}
					{showFailed && <div aria-hidden='true' className='plot-size-failed'><span className='codicon codicon-warning' /></div>}
					{!fixed && <button
						aria-describedby={handleHintId}
						aria-disabled={props.locked || undefined}
						aria-label={localize('positron.plotSizeEditor.resizePlot', "Resize plot")}
						className='plot-size-handle'
						type='button'
						onBlur={() => {
							props.hoverManager?.hideHover();
							flushKeyResize();
						}}
						onFocus={e => e.currentTarget.matches(':focus-visible') && props.hoverManager?.showHover(e.currentTarget, resizeHint)}
						onKeyDown={e => {
							// The hover would stay put while the handle moves.
							props.hoverManager?.hideHover();
							handleKeyDownHandler(e);
						}}
						onLostPointerCapture={pointerCancelHandler}
						onPointerCancel={pointerCancelHandler}
						onPointerDown={pointerDownHandler}
						onPointerEnter={e => !dragRef.current && props.hoverManager?.showHover(e.currentTarget, resizeHint)}
						onPointerLeave={() => props.hoverManager?.hideHover()}
						onPointerMove={pointerMoveHandler}
						onPointerUp={pointerUpHandler}
					>
						<svg aria-hidden='true' fill='none' height='12' stroke='currentColor' strokeLinecap='round' strokeWidth='1.2' viewBox='0 0 12 12' width='12'>
							<path d='M11 3 3 11M11 7 7 11' />
						</svg>
					</button>}
					{!fixed && <span className='plot-size-offscreen' id={handleHintId}>{resizeHint}</span>}
				</div>
			</div>
			{errorNote && <div className='plot-size-failed-note'>{errorNote}</div>}
			{!errorNote && waitingNote && <div className='plot-size-waiting-note'>{waitingNote}</div>}
			{!errorNote && !waitingNote && scaledNote && <div className='plot-size-scaled-note'>{scaledNote}</div>}
		</div>
	);
};
