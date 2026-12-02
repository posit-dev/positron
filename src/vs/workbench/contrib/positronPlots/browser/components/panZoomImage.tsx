/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './panZoomImage.css';
import '../../../../../base/browser/ui/positronComponents/positronScrollbar.css';

// React.
import React from 'react';

// Other dependencies.
import * as DOM from '../../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { keepWheelFromWorkbench } from '../../../../browser/positronWorkbenchWheel.js';
import { PlotPoint } from '../../../../services/languageRuntime/common/positronUiComm.js';
import { plotImageBox, plotPointFromClick } from '../../../../services/positronPlots/common/plotLocator.js';
import { ZoomLevel } from '../../../../services/positronPlots/common/positronPlots.js';

interface PanZoomImageProps {
	width: number;
	height: number;
	imageUri: string;
	description: string;
	zoom: ZoomLevel;
	/** When set, the image is in locator mode: clicks on the bitmap are reported here. */
	onLocate?: (point: PlotPoint) => void;
	/** Points to mark on the image, as fractions of the image: the clicks of a locator() call. */
	locatorPoints?: readonly PlotPoint[];
}

/**
 * Shows a plot image at a zoom level in an element that scrolls when the image is larger than
 * the area. Dragging the image with the mouse pans it.
 * @param props A PanZoomImageProps that contains the component properties.
 * @returns The rendered component.
 */
export const PanZoomImage = (props: PanZoomImageProps) => {
	const [naturalWidth, setNaturalWidth] = React.useState<number>(props.width);
	const [naturalHeight, setNaturalHeight] = React.useState<number>(props.height);
	// The URI of the image the element has finished loading. Until the current URI loads, the
	// element can still show the previous image.
	const [loadedUri, setLoadedUri] = React.useState<string | undefined>(undefined);
	const [grabbing, setGrabbing] = React.useState<boolean>(false);
	const scrollerRef = React.useRef<HTMLDivElement>(null);
	// The mouse position at the last pan step, in client coordinates.
	const lastPanPoint = React.useRef<{ x: number; y: number }>({ x: 0, y: 0 });

	// In locator mode, clicks choose points, so the image does not pan.
	const pannable = !props.onLocate;

	// While the mouse button is held after a mouse down in the area, follow the mouse anywhere
	// in the window and scroll by the distance it moved.
	React.useEffect(() => {
		const scroller = scrollerRef.current;
		if (!grabbing || !scroller) {
			return;
		}
		const disposables = new DisposableStore();
		const window = DOM.getWindow(scroller);
		disposables.add(DOM.addDisposableListener(window, DOM.EventType.MOUSE_MOVE, (e: MouseEvent) => {
			// The button can be released outside the window, where no mouse up arrives.
			if ((e.buttons & 1) === 0) {
				setGrabbing(false);
				return;
			}
			scroller.scrollLeft -= e.clientX - lastPanPoint.current.x;
			scroller.scrollTop -= e.clientY - lastPanPoint.current.y;
			lastPanPoint.current = { x: e.clientX, y: e.clientY };
		}));
		disposables.add(DOM.addDisposableListener(window, DOM.EventType.MOUSE_UP, () => setGrabbing(false)));
		return () => disposables.dispose();
	}, [grabbing]);

	// Stop panning when locator mode starts in the middle of a drag.
	React.useEffect(() => {
		if (!pannable) {
			setGrabbing(false);
		}
	}, [pannable]);

	// In locator mode, take clicks only once the current image has loaded, so a click on the
	// previous image is not read against the new one.
	const onLocate = loadedUri === props.imageUri ? props.onLocate : undefined;

	// The size the image is drawn at. At Fit, it is the largest size that fits the area.
	const imageBox = plotImageBox(
		{ width: props.width, height: props.height },
		{ width: naturalWidth, height: naturalHeight },
		props.zoom
	);

	const scrollerClassName = pannable ?
		(grabbing ? 'plot-pan-zoom positron-scrollbar grabbing' : 'plot-pan-zoom positron-scrollbar grab') :
		'plot-pan-zoom positron-scrollbar';

	return (
		// Dragging is a mouse-only shortcut for scrolling. The scroller cannot take keyboard focus,
		// so a zoomed plot cannot be panned from the keyboard yet.
		// eslint-disable-next-line jsx-a11y/no-static-element-interactions
		<div
			ref={scrollerRef}
			className={scrollerClassName}
			data-testid='plot-scroller'
			style={{ width: props.width, height: props.height }}
			onMouseDown={pannable ? e => {
				if (e.button !== 0) {
					return;
				}
				// A press on one of the scroller's own scrollbars drags that scrollbar, not the image.
				const scroller = e.currentTarget;
				if (e.target === scroller) {
					const rect = scroller.getBoundingClientRect();
					if (e.clientX - rect.left >= scroller.clientWidth || e.clientY - rect.top >= scroller.clientHeight) {
						return;
					}
				}
				lastPanPoint.current = { x: e.clientX, y: e.clientY };
				setGrabbing(true);
			} : undefined}
			onWheel={keepWheelFromWorkbench}
		>
			{/* The image box is centered while it is smaller than the area, and scrolls when it is larger. */}
			<div
				className='plot-image-box'
				data-testid='plot-image-box'
				style={{ width: imageBox.width, height: imageBox.height }}
			>
				<img
					alt={props.description}
					className='plot'
					draggable={false}
					src={props.imageUri}
					style={onLocate ? { cursor: 'crosshair' } : undefined}
					onClick={onLocate ? e => {
						// Read the natural size from the element, which always matches the image it shows.
						const img = e.currentTarget;
						const point = plotPointFromClick(
							img.getBoundingClientRect(),
							{ width: img.naturalWidth, height: img.naturalHeight },
							{ x: e.clientX, y: e.clientY },
							props.zoom === ZoomLevel.Fit
						);
						if (point) {
							onLocate(point);
						}
					} : undefined}
					onLoad={e => {
						// ensures the zoom level is applied correctly when switching images
						setNaturalWidth(e.currentTarget.naturalWidth);
						setNaturalHeight(e.currentTarget.naturalHeight);
						setLoadedUri(e.currentTarget.getAttribute('src') ?? undefined);
					}}
				/>
				{/* The markers sit over the image in the image box, so they pan with it. They are
				SVG shapes because the part of a ring past the image edge does not make the
				scroller scrollable, as an HTML element would. */}
				{props.locatorPoints?.length ? <svg
					aria-hidden='true'
					className='plot-locator-points'
					height={imageBox.height}
					width={imageBox.width}
				>
					{props.locatorPoints.map((point, index) =>
						<g key={index}>
							<circle
								className='plot-locator-point-halo'
								cx={point.x * imageBox.width}
								cy={point.y * imageBox.height}
								r={5}
							/>
							<circle
								className='plot-locator-point'
								cx={point.x * imageBox.width}
								cy={point.y * imageBox.height}
								data-testid='plot-locator-point'
								r={5}
							/>
						</g>
					)}
				</svg> : null}
			</div>
		</div>
	);
};
