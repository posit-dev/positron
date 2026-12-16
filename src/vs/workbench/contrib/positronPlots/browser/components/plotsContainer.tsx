/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './plotsContainer.css';
import '../../../../browser/positronViewPane/media/positronFocusRing.css';
import '../../../../../base/browser/ui/positronComponents/positronScrollbar.css';

// React.
import React, { useEffect, useMemo, useRef } from 'react';

// Other dependencies.
import * as DOM from '../../../../../base/browser/dom.js';
import { URI } from '../../../../../base/common/uri.js';
import { DynamicPlotInstance } from './dynamicPlotInstance.js';
import { DynamicPlotThumbnail } from './dynamicPlotThumbnail.js';
import { PlotLocatorPrompt } from './plotLocatorBanner.js';
import { PlotAgentAttribution } from './plotAgentAttribution.js';
import { PlotGalleryThumbnail } from './plotGalleryThumbnail.js';
import { StaticPlotInstance } from './staticPlotInstance.js';
import { StaticPlotThumbnail } from './staticPlotThumbnail.js';
import { WebviewPlotInstance } from './webviewPlotInstance.js';
import { WebviewPlotThumbnail } from './webviewPlotThumbnail.js';
import { usePositronPlotsContext } from '../positronPlotsContext.js';
import { WebviewPlotClient } from '../webviewPlotClient.js';
import { PlotClientInstance } from '../../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { DarkFilter, IPositronPlotClient, isZoomablePlotClient, PlotRenderFormat, ZoomLevel } from '../../../../services/positronPlots/common/positronPlots.js';
import { IPlotLocator, isLocatorForPlot } from '../../../../services/positronPlots/common/plotLocator.js';
import { StaticPlotClient } from '../../../../services/positronPlots/common/staticPlotClient.js';
import { PlotSizingPolicyIntrinsic } from '../../../../services/positronPlots/common/sizingPolicyIntrinsic.js';
import { PlotSizingPolicyAuto } from '../../../../services/positronPlots/common/sizingPolicyAuto.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { usePositronReactServicesContext } from '../../../../../base/browser/positronReactRendererContext.js';
import { isNavigableSourceUri, openPlotOriginFile, openPlotSource } from '../plotUtils.js';
import { localize } from '../../../../../nls.js';
import { ViewEmptyState } from '../../../../browser/positronComponents/viewEmptyState/viewEmptyState.js';
import { keepWheelFromWorkbench } from '../../../../browser/positronWorkbenchWheel.js';

const plotsHint = localize('positron.plots.empty.plotsHint', "Plots created in your session appear here.");
const plotsDocsAriaLabel = localize('positron.plots.empty.docsAriaLabel', "View documentation for the Plots pane");

/**
 * PlotContainerProps interface.
 */
interface PlotContainerProps {
	width: number;
	height: number;
	x: number;
	y: number;
	visible: boolean;
	showHistory: boolean;
	darkFilterMode: DarkFilter;
}

/**
 * The number of pixels (height or width) to use for the history portion of the
 * plots container.
 */
export const HistoryPx = 110;

/**
 * The number of pixels (height) to use for the plot info header row.
 */
export const PlotInfoHeaderPx = 30;

/**
 * PlotContainer component; holds the plot instances.
 *
 * @param props A PlotContainerProps that contains the component properties.
 * @returns The rendered component.
 */
export const PlotsContainer = (props: PlotContainerProps) => {
	const services = usePositronReactServicesContext();
	const positronPlotsContext = usePositronPlotsContext();
	const plotHistoryRef = React.createRef<HTMLDivElement>();
	const containerRef = useRef<HTMLDivElement>(undefined!);
	const [zoom, setZoom] = React.useState<ZoomLevel>(ZoomLevel.Fit);

	// We generally prefer showing the plot history on the bottom (making the
	// plot wider), but if the plot container is too wide, we show it on the
	// right instead.
	const historyBottom = props.height / props.width > 0.75;

	const historyPx = props.showHistory ? HistoryPx : 0;
	const historyEdge = historyBottom ? 'history-bottom' : 'history-right';
	// Account for the plot info header when calculating plot dimensions
	const plotHeight = historyBottom && props.height > 0 ? props.height - historyPx - PlotInfoHeaderPx : props.height - PlotInfoHeaderPx;
	const plotWidth = historyBottom || props.width <= 0 ? props.width : props.width - (historyPx + 1);

	// Get the current plot instance
	const currentPlotInstance = useMemo(() =>
		positronPlotsContext.positronPlotInstances.find(
			(plotInstance) => plotInstance.id === positronPlotsContext.selectedInstanceId
		),
		[positronPlotsContext.positronPlotInstances, positronPlotsContext.selectedInstanceId]
	);

	// The active locator() request, if any. While it waits on the current plot, the plot info
	// header shows the locator prompt.
	const [activeLocator, setActiveLocator] = React.useState<IPlotLocator | undefined>(
		() => services.positronPlotsService.activeLocator
	);
	useEffect(() => {
		setActiveLocator(services.positronPlotsService.activeLocator);
		const disposable = services.positronPlotsService.onDidChangeLocator(setActiveLocator);
		return () => disposable.dispose();
	}, [services.positronPlotsService]);
	const locatingCurrentPlot = !!currentPlotInstance &&
		isLocatorForPlot(activeLocator, currentPlotInstance.metadata.session_id, currentPlotInstance.id);
	// A plot in this pane that the locator waits on while another plot is shown.
	const locatorPlotId = !locatingCurrentPlot ? positronPlotsContext.positronPlotInstances.find(
		plot => isLocatorForPlot(activeLocator, plot.metadata.session_id, plot.id)
	)?.id : undefined;

	// Bumped by the plots context when plot metadata (kind, name, origin)
	// changes, so the memos below recompute.
	const metadataVersion = positronPlotsContext.metadataVersion;

	// State to track session name updates and trigger re-renders
	const [sessionNameVersion, setSessionNameVersion] = React.useState(0);

	// Listen for session name updates to update the displayed session name
	useEffect(() => {
		const disposable = services.runtimeSessionService.onDidUpdateSessionName((session) => {
			// Only trigger re-render if the updated session is the current plot's session
			if (currentPlotInstance && session.sessionId === currentPlotInstance.metadata.session_id) {
				setSessionNameVersion(v => v + 1);
			}
		});
		return () => disposable.dispose();
	}, [services.runtimeSessionService, currentPlotInstance]);

	// Get the session name for the current plot
	const sessionName = useMemo(() => {
		if (!currentPlotInstance) {
			return undefined;
		}
		const sessionId = currentPlotInstance.metadata.session_id;
		const session = services.runtimeSessionService.getSession(sessionId);
		if (session) {
			// Use dynState.sessionName to get the current (possibly renamed) session name
			return session.dynState.sessionName;
		}
		// Fallback to the language name from metadata if session is not found
		return currentPlotInstance.metadata.language;
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [currentPlotInstance, services.runtimeSessionService, metadataVersion, sessionNameVersion]);

	// Get the plot name from metadata (reactive to metadata updates)
	const plotName = useMemo(() => {
		return currentPlotInstance?.metadata.name;
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [currentPlotInstance, metadataVersion]);

	// Get the origin filename from metadata (reactive to metadata updates)
	const originFileName = useMemo(() => {
		const origin = currentPlotInstance?.metadata.origin;
		if (!origin?.uri) {
			return undefined;
		}
		try {
			const uri = URI.parse(origin.uri);
			const parts = uri.path.split('/');
			return parts[parts.length - 1];
		} catch {
			return undefined;
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [currentPlotInstance, metadataVersion]);

	// Plot history useEffect to handle scrolling, mouse wheel events, and keyboard navigation.
	useEffect(() => {
		// Get the current plot history and container. If the plot history is not rendered,
		// return.
		const plotHistory = plotHistoryRef.current;
		const container = containerRef.current;
		if (!plotHistory || !container) {
			return;
		}

		// Ensure that the selected plot or the most recently generated plot is
		// is visible in the plot history.
		const selectedPlot = plotHistory.querySelector('.selected');
		if (selectedPlot) {
			// If there is a selected plot, scroll it into view.
			selectedPlot.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
		} else {
			// If there isn't a selected plot, scroll the history to the end to
			// show the most recently generated plot.
			plotHistory.scrollLeft = plotHistory.scrollWidth;
			plotHistory.scrollTop = plotHistory.scrollHeight;
		}

		// The keyboard event listener for the plot container.
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
				e.preventDefault();
				services.positronPlotsService.selectPreviousPlot();
			} else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
				e.preventDefault();
				services.positronPlotsService.selectNextPlot();
			}
		};

		// If the plot history is not at the bottom, there is no need to handle
		// horizontal scrolling with the mouse wheel.
		if (!historyBottom) {
			// Add keyboard event listener to the container
			container.addEventListener('keydown', onKeyDown);

			return () => {
				container.removeEventListener('keydown', onKeyDown);
			};
		}

		// The wheel event listener for the plot history. This allows the user to
		// scroll the plot history horizontally using the mouse wheel. We prevent
		// the default behavior to avoid scrolling the entire page when the user
		// scrolls deltaY over the plot history.
		const onWheel = (e: WheelEvent) => {
			// Convert deltaY into deltaX for horizontal scrolling.
			if (e.deltaY !== 0) {
				e.preventDefault();
				plotHistory.scrollLeft += e.deltaY;
			}
		};

		// Add the wheel event listener to the plot history. (The passive: false
		// option indicates that we might call preventDefault() inside our event
		// handler.)
		plotHistory.addEventListener('wheel', onWheel, { passive: false });

		// Add keyboard event listener to the container
		container.addEventListener('keydown', onKeyDown);

		// Cleanup function to remove the wheel and keyboard event listeners when the component
		// unmounts.
		return () => {
			plotHistory.removeEventListener('wheel', onWheel);
			container.removeEventListener('keydown', onKeyDown);
		};
	}, [historyBottom, containerRef, plotHistoryRef, services.positronPlotsService]);

	useEffect(() => {
		// Be defensive against null sizes when pane is invisible
		if (plotWidth <= 0 || plotHeight <= 0) {
			return;
		}

		const notify = () => {
			let policy = services.positronPlotsService.selectedSizingPolicy;

			if (policy instanceof PlotSizingPolicyIntrinsic) {
				policy = new PlotSizingPolicyAuto;
			}

			const viewPortSize = {
				height: plotHeight,
				width: plotWidth,
			}
			let size = policy.getPlotSize(viewPortSize);
			size = size ? size : viewPortSize;

			services.positronPlotsService.setPlotsRenderSettings({
				size,
				pixel_ratio: DOM.getWindow(containerRef.current).devicePixelRatio,
				format: PlotRenderFormat.Png, // Currently hard-coded
			});
		};

		// Renotify if the sizing policy changes
		const disposables = new DisposableStore();
		disposables.add(services.positronPlotsService.onDidChangeSizingPolicy((_policy) => {
			notify();
		}));

		// Propagate current render settings. Use a debouncer to avoid excessive
		// messaging to language kernels.
		const debounceTimer = setTimeout(() => {
			notify()
		}, 500);

		return () => {
			clearTimeout(debounceTimer);
			disposables.dispose();
		};
	}, [plotWidth, plotHeight, services.positronPlotsService]);

	useEffect(() => {
		// Create the disposable store for cleanup.
		const disposableStore = new DisposableStore();

		// Get the current plot instance using the selected instance ID from the
		// PositronPlotsContext.
		const currentPlotInstance = positronPlotsContext.positronPlotInstances.find(
			(plotInstance) => plotInstance.id === positronPlotsContext.selectedInstanceId
		);
		if (currentPlotInstance && isZoomablePlotClient(currentPlotInstance)) {
			// Listen to the plot instance for zoom level changes.
			disposableStore.add(currentPlotInstance.onDidChangeZoomLevel((zoomLevel) => {
				setZoom(zoomLevel);
			}));
			// Set the initial zoom level.
			setZoom(currentPlotInstance.zoomLevel);
		}
		return () => {
			// Dispose of the disposable store when the component unmounts.
			disposableStore.dispose();
		}
	}, [positronPlotsContext.positronPlotInstances, positronPlotsContext.selectedInstanceId]);

	/**
	 * Renders either a DynamicPlotInstance (resizable plot), a
	 * StaticPlotInstance (static plot image), or a WebviewPlotInstance
	 * (interactive HTML plot) depending on the type of plot instance.
	 *
	 * @param plotInstance The plot instance to render
	 * @returns The rendered component.
	 */
	const render = (plotInstance: IPositronPlotClient) => {
		if (plotInstance instanceof PlotClientInstance) {
			return <DynamicPlotInstance
				key={plotInstance.id}
				height={plotHeight}
				plotClient={plotInstance}
				showLocatorBanner={false}
				width={plotWidth}
				zoom={zoom} />;
		} else if (plotInstance instanceof StaticPlotClient) {
			return <StaticPlotInstance
				key={plotInstance.id}
				plotClient={plotInstance}
				zoom={zoom} />;
		} else if (plotInstance instanceof WebviewPlotClient) {
			return <WebviewPlotInstance
				key={plotInstance.id}
				height={plotHeight}
				plotClient={plotInstance}
				visible={props.visible}
				width={plotWidth} />;
		}

		return null;
	};

	/**
	 * Focuses the plot thumbnail for the given plot ID.
	 * @param plotId The ID of the plot to focus on.
	 */
	const focusPlotThumbnail = (plotId: string) => {
		const plotHistory = plotHistoryRef.current;
		if (!plotHistory) {
			return;
		}
		const plotThumbnailElement = plotHistory.querySelector(
			`.plot-thumbnail-button[data-plot-id="${plotId}"]`
		) as HTMLButtonElement;
		if (plotThumbnailElement) {
			plotThumbnailElement.focus();
		}
	};

	/**
	 * Focuses the previous plot thumbnail in the history.
	 * @param currentPlotId The ID of the currently selected plot.
	 */
	const focusPreviousPlotThumbnail = (currentPlotId: string) => {
		const currentPlotIndex = positronPlotsContext.positronPlotInstances.findIndex(
			(plotInstance) => plotInstance.id === currentPlotId
		);
		if (currentPlotIndex === -1) {
			return;
		}
		if (currentPlotIndex === 0) {
			return;
		}
		const previousPlotInstance = positronPlotsContext.positronPlotInstances[currentPlotIndex - 1];
		focusPlotThumbnail(previousPlotInstance.id);
	}

	/**
	 * Focuses the next plot thumbnail in the history.
	 * @param currentPlotId The ID of the currently selected plot.
	 */
	const focusNextPlotThumbnail = (currentPlotId: string) => {
		const currentPlotIndex = positronPlotsContext.positronPlotInstances.findIndex(
			(plotInstance) => plotInstance.id === currentPlotId
		);
		if (currentPlotIndex === -1) {
			return;
		}
		if (currentPlotIndex === positronPlotsContext.positronPlotInstances.length - 1) {
			return;
		}
		const nextPlotInstance = positronPlotsContext.positronPlotInstances[currentPlotIndex + 1];
		focusPlotThumbnail(nextPlotInstance.id);
	}

	/**
	 * Navigates to the source of the current plot from the session-name button.
	 *
	 * For a notebook session backed by a text-navigable document (e.g. a Quarto
	 * `.qmd`), this opens that document, revealing the source range if the plot
	 * carries one. For notebook documents (`.ipynb`) and regular console
	 * sessions, it reveals the generating execution in the Positron Console
	 * instead (or activates the session if the execution is unknown).
	 */
	const navigateToCode = async () => {
		if (!currentPlotInstance) {
			return;
		}
		const sessionId = currentPlotInstance.metadata.session_id;

		// A notebook session's document URI is always available (unlike a
		// per-plot origin, which static plots may lack), so prefer it when it
		// points at editable source text such as a Quarto .qmd.
		const notebookUri = services.runtimeSessionService.getSession(sessionId)?.metadata.notebookUri;
		if (notebookUri && isNavigableSourceUri(notebookUri)) {
			await openPlotSource(
				notebookUri,
				currentPlotInstance.metadata.origin,
				services.editorService,
				services.logService
			);
			return;
		}

		// Otherwise, if we have an execution ID, reveal the execution in the
		// Positron Console; failing that, just activate the session.
		if (currentPlotInstance.metadata.execution_id) {
			services.positronConsoleService.revealExecution(
				sessionId,
				currentPlotInstance.metadata.execution_id
			);
		} else {
			services.positronConsoleService.setActivePositronConsoleSession(
				sessionId
			);
		}
	};

	/**
	 * Navigates to the source file that generated the current plot.
	 */
	const navigateToOrigin = async () => {
		await openPlotOriginFile(
			currentPlotInstance?.metadata.origin,
			services.editorService,
			services.logService
		);
	};

	/**
	 * Renders a thumbnail of either a DynamicPlotInstance (resizable plot), a
	 * StaticPlotInstance (static plot image), or a WebviewPlotInstance
	 * (interactive HTML plot) depending on the type of plot instance.
	 *
	 * @param plotInstance The plot instance to render
	 * @param selected Whether the thumbnail is selected
	 * @returns
	 */
	const renderThumbnail = (plotInstance: IPositronPlotClient, selected: boolean) => {
		const renderThumbnailImage = () => {
			if (plotInstance instanceof PlotClientInstance) {
				return <DynamicPlotThumbnail plotClient={plotInstance} />;
			} else if (plotInstance instanceof StaticPlotClient) {
				return <StaticPlotThumbnail plotClient={plotInstance} />;
			} else if (plotInstance instanceof WebviewPlotClient) {
				return <WebviewPlotThumbnail plotClient={plotInstance} />;
			} else {
				return null;
			}
		};

		return <PlotGalleryThumbnail
			key={plotInstance.id}
			focusNextPlotThumbnail={focusNextPlotThumbnail}
			focusPreviousPlotThumbnail={focusPreviousPlotThumbnail}
			plotClient={plotInstance}
			selected={selected}>
			{renderThumbnailImage()}
		</PlotGalleryThumbnail>;
	};

	// Render the plot history gallery.
	const renderHistory = () => {
		return <div
			ref={plotHistoryRef}
			className='plot-history-scroller positron-scrollbar'
			data-testid='plot-history-scroller'
			onWheel={keepWheelFromWorkbench}
		>
			<div className='plot-history'>
				{positronPlotsContext.positronPlotInstances.map((plotInstance) => (
					renderThumbnail(plotInstance,
						plotInstance.id === positronPlotsContext.selectedInstanceId)
				))}
			</div>
		</div>;
	};

	// Render the plot info header showing the session name, origin file, and plot name.
	const renderPlotInfoHeader = () => {
		if (!currentPlotInstance) {
			return null;
		}

		// Suppress the origin-file button when it would duplicate the session
		// name (e.g. a notebook session whose name is its document's file name).
		// In that case the session-name button already links back to the same
		// source, so a second identical button is redundant.
		const showOriginFile = !!originFileName && originFileName !== sessionName;
		const agent = currentPlotInstance.metadata.agent;

		// While a locator() call waits on a plot in this pane, the prompt takes the place of the
		// origin file and plot name, so the plot keeps its full height. If the user selected
		// another plot, the prompt offers to go back, so the busy console is explained.
		if (locatingCurrentPlot || locatorPlotId) {
			return <div className='plot-info-header' style={{ height: PlotInfoHeaderPx }}>
				<span className='plot-info-text'>
					{sessionName && <button className='plot-session-name' onClick={navigateToCode}>{sessionName}</button>}
					<PlotLocatorPrompt
						onFinish={() => services.positronPlotsService.resolveLocator(undefined)}
						onShowPlot={locatorPlotId ? () => services.positronPlotsService.selectPlot(locatorPlotId) : undefined}
					/>
				</span>
			</div>;
		}

		// If no info to display, show a placeholder to maintain consistent height
		if (!sessionName && !plotName && !showOriginFile && !agent) {
			return <div className='plot-info-header'>
				<span className='plot-info-text'>&nbsp;</span>
			</div>;
		}

		return <div className='plot-info-header' style={{ height: PlotInfoHeaderPx }}>
			<span className='plot-info-text'>
				{sessionName && <button className='plot-session-name' onClick={navigateToCode}>{sessionName}</button>}
				{showOriginFile && <button className='plot-origin-file' onClick={navigateToOrigin}>{originFileName}</button>}
				{agent && <PlotAgentAttribution agent={agent} />}
				{plotName && <span className='plot-name'>{plotName}</span>}
			</span>
		</div>;
	};

	// If there are no plot instances, show a placeholder; otherwise, show the
	// most recently generated plot.
	return (
		<div ref={containerRef} className={'plots-container positron-focus-ring dark-filter-' + props.darkFilterMode + ' ' + historyEdge} tabIndex={0}>
			<div className='plot-content'>
				{positronPlotsContext.positronPlotInstances.length > 0 && renderPlotInfoHeader()}
				<div className='selected-plot'>
					{positronPlotsContext.positronPlotInstances.length === 0 &&
						<ViewEmptyState
							docsAriaLabel={plotsDocsAriaLabel}
							docsPath='plots-pane.html'
							icon='graph'
							message={plotsHint} />}
					{positronPlotsContext.positronPlotInstances.map((plotInstance, index) => (
						plotInstance.id === positronPlotsContext.selectedInstanceId &&
						render(plotInstance)
					))}
				</div>
			</div>
			{props.showHistory && renderHistory()}
		</div>
	);
};
