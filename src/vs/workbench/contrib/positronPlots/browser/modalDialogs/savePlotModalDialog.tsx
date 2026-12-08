/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './savePlotModalDialog.css';

// React.
import { useRef, useState } from 'react';

// Other dependencies.
import * as DOM from '../../../../../base/browser/dom.js';
import { localize } from '../../../../../nls.js';
import { URI } from '../../../../../base/common/uri.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { PlotClientInstance } from '../../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { LabeledTextInput } from '../../../../browser/positronComponents/positronModalDialog/components/labeledTextInput.js';
import { LabeledFolderInput } from '../../../../browser/positronComponents/positronModalDialog/components/labeledFolderInput.js';
import { ContentArea } from '../../../../browser/positronComponents/positronModalDialog/components/contentArea.js';
import { OKCancelActionBar } from '../../../../browser/positronComponents/positronModalDialog/components/okCancelActionBar.js';
import { PositronModalDialog } from '../../../../browser/positronComponents/positronModalDialog/positronModalDialog.js';
import { DropDownListBox } from '../../../../browser/positronComponents/dropDownListBox/dropDownListBox.js';
import { DropDownListBoxItem } from '../../../../browser/positronComponents/dropDownListBox/dropDownListBoxItem.js';
import { Checkbox } from '../../../../browser/positronComponents/positronModalDialog/components/checkbox.js';
import { IPlotSize, IPositronPlotSizingPolicy } from '../../../../services/positronPlots/common/sizingPolicy.js';
import { formatPlotUnit, PlotSizingPolicyIntrinsic } from '../../../../services/positronPlots/common/sizingPolicyIntrinsic.js';
import { combineLabelWithPathUri, pathUriToLabel } from '../../../../browser/utils/path.js';
import { PlotRenderFormat } from '../../../../services/positronPlots/common/positronPlots.js';
import { PlotSizeCommitSource, PlotSizeEditor } from './plotSizeEditor.js';
import { orientationOf, PDF_MAX_INCHES, PDF_MIN_INCHES, PdfOrientation, PdfPreset, PdfSizeChoice, plotPaneInches, plotPixelsPerInch, resolvePdfSize } from './pdfPageSize.js';
import { PdfPageInputs } from './pdfPageInputs.js';
import { defaultSaveResolution, isRasterFormat, normalizeSaveResolutions, SaveResolutionsConfigKey } from './saveResolution.js';
import { PlotSizeDialogUnit, usePlotSizeDialog } from './usePlotSizeDialog.js';
import { intrinsicSizeInPixels } from './aspectRatioLock.js';
import { PlotScaleStepper } from './plotScaleStepper.js';
import { DEFAULT_PLOT_SCALE } from '../../../../services/positronPlots/common/plotScale.js';
import { PlotSizeUnit } from './plotSizeLimits.js';
import { PlotUnit } from '../../../../services/languageRuntime/common/positronPlotComm.js';

export interface SavePlotOptions {
	uri: string;
	path: URI;
	format?: PlotRenderFormat;
	/** The resolution the plot was saved at; undefined for vector formats. */
	resolution?: number;
	/**
	 * Whether the user picked the resolution, rather than keeping the dialog's default. Only a
	 * picked resolution should be remembered: a default comes from the screen the dialog opened
	 * on, so remembering it would carry a 1x save on a 1x monitor over to a 2x screen.
	 */
	resolutionPicked?: boolean;
	/** The PDF page size the plot was saved at; undefined for other formats. */
	pdfSize?: PdfSizeChoice;
}

export interface SavePlotDialogOptions {
	/** The Plots pane's sizing policy; the Intrinsic policy starts with "Use intrinsic size" checked. */
	sizingPolicy: IPositronPlotSizingPolicy;
	plotClient: PlotClientInstance;
	/** Whether "Maintain aspect ratio" starts checked. */
	keepRatio: boolean;
	onKeepRatioChange: (keepRatio: boolean) => void;
	/** Writes the drawn image to the chosen path. */
	onSave: (options: SavePlotOptions) => Promise<void>;
	/** The pre-filled directory. */
	suggestedPath?: URI;
	/** The pre-selected format. */
	suggestedFormat?: PlotRenderFormat;
	/** The pre-selected resolution for raster formats, if it is still offered. */
	suggestedResolution?: number;
	/** The pre-selected PDF page size. */
	suggestedPdfSize?: PdfSizeChoice;
	/** The element to show the dialog in; defaults to the active window's. */
	container?: HTMLElement;
}

/** Shows the Save Plot dialog, which saves a dynamic plot at a size the user picks. */
export const showSavePlotModalDialog = (options: SavePlotDialogOptions) => {
	const renderer = new PositronModalReactRenderer({ container: options.container });
	renderer.render(<SavePlotModalDialog options={options} renderer={renderer} />);
};

interface SavePlotModalDialogProps {
	options: SavePlotDialogOptions;
	renderer: PositronModalReactRenderer;
}

interface DirectoryState {
	value: URI;
	valid: boolean;
	errorMessage?: string;
}

/**
 * Room for the rows Save adds above the size editor, at the 12px macOS font: Directory (47px),
 * Name/Format (49px), two 10px gaps, and 6px spare. The intrinsic checkbox shares the size
 * editor's Maintain aspect ratio row. The error and note rows are not counted; the dialog
 * measures its real height once shown.
 */
const EXTRA_ROWS_HEIGHT = 122;

/**
 * Room for the PDF page row (Size and Orientation): a labeled drop-down as tall as Format (49px)
 * and a 10px gap. It is kept free whatever the format, so choosing PDF doesn't push the dialog
 * out of the window.
 */
const PDF_PAGE_ROW_HEIGHT = 59;

/** Hundredths of an inch: a PDF page's width and height are typed to two decimal places. */
const STEPS_PER_INCH = 100;

/** The PDF page sizes the size editor accepts, from 1 to 100 inches a side. */
const INCH_UNIT: PlotSizeUnit = {
	stepsPerUnit: STEPS_PER_INCH,
	label: localize('positron.savePlotModalDialog.inches', "in"),
	min: PDF_MIN_INCHES * STEPS_PER_INCH,
	max: PDF_MAX_INCHES * STEPS_PER_INCH,
};

const toSteps = (inches: IPlotSize): IPlotSize => ({
	width: Math.round(inches.width * STEPS_PER_INCH),
	height: Math.round(inches.height * STEPS_PER_INCH),
});

const toInches = (steps: IPlotSize): IPlotSize => ({
	width: steps.width / STEPS_PER_INCH,
	height: steps.height / STEPS_PER_INCH,
});

/**
 * A PDF page has no size on screen for its preview to be scaled down from, so it gets no note.
 * Whether its preview fits only reflects how the page compares with the preview area at open.
 */
const noScaledNote = () => undefined;

const FORMATS = [PlotRenderFormat.Png, PlotRenderFormat.Jpeg, PlotRenderFormat.Svg, PlotRenderFormat.Pdf, PlotRenderFormat.Tiff];

const savedScaledNote = (size: IPlotSize, resolution: number) => resolution === 1
	? localize('positron.savePlotModalDialog.scaledNote', "Preview scaled down to fit. The plot will be saved at {0} x {1}.", size.width, size.height)
	: localize('positron.savePlotModalDialog.scaledNoteResolution', "Preview scaled down to fit. The plot will be saved at {0} x {1} ({2}x resolution).", size.width, size.height, resolution);

const SavePlotModalDialog = ({ options, renderer }: SavePlotModalDialogProps) => {
	const { plotClient } = options;
	const services = renderer.services;
	const [directory, setDirectory] = useState<DirectoryState>(() => ({ value: options.suggestedPath ?? URI.file(''), valid: true }));
	const [name, setName] = useState(() => ({ value: plotClient.metadata.name ?? plotClient.metadata.suggested_file_name ?? 'plot', valid: true }));
	const [format, setFormat] = useState(options.suggestedFormat ?? PlotRenderFormat.Png);
	const [intrinsicSize] = useState(() => plotClient.intrinsicSize);
	const [useIntrinsic, setUseIntrinsic] = useState(() => options.sizingPolicy instanceof PlotSizingPolicyIntrinsic && !!intrinsicSize);
	// The resolutions offered for raster formats, and the one chosen. The default is never less
	// sharp than the Plots pane, which renders at the screen's pixel density.
	const [resolutions] = useState(() => normalizeSaveResolutions(
		services.configurationService.getValue(SaveResolutionsConfigKey)));
	const [resolution, setResolution] = useState(() => defaultSaveResolution(
		resolutions, DOM.getWindow(renderer.container).devicePixelRatio, options.suggestedResolution));
	// Whether the user picked a resolution, rather than keeping the default.
	const [resolutionPicked, setResolutionPicked] = useState(false);
	// The save starts at the scale the plot is shown at, like Copy, which is 1 at the intrinsic
	// size; changing it here doesn't change the plot's.
	const [scale, setScale] = useState(() => plotClient.lastRender
		? plotClient.lastRender.scale ?? DEFAULT_PLOT_SCALE
		: plotClient.scale);
	// The PDF page: the Plot Pane preset converts the pane's pixels at the pixels per inch the
	// kernel drew the plot at, which is also what the PNG preview of a page is drawn at.
	const [pixelsPerInch] = useState(() => plotPixelsPerInch(plotClient.lastRender, plotClient.metadata.language));
	const [paneInches] = useState(() => plotPaneInches(plotClient.lastRender?.size, intrinsicSize, pixelsPerInch));
	const [pdfChoice, setPdfChoice] = useState<PdfSizeChoice>(() => {
		const suggested = options.suggestedPdfSize;
		// The Plot Pane preset follows the current pane, so a remembered orientation is ignored.
		if (!suggested || suggested.preset === 'plotPane') {
			return { preset: 'plotPane', orientation: orientationOf(paneInches.width, paneInches.height, 'landscape') };
		}
		return suggested;
	});
	// The latest page, set together with the state. Save reads it: Save first commits a size still
	// being typed, which changes the page after this render's callbacks were made.
	const pdfChoiceRef = useRef(pdfChoice);
	const updatePdfChoice = (choice: PdfSizeChoice) => {
		pdfChoiceRef.current = choice;
		setPdfChoice(choice);
	};
	const pdfSize = resolvePdfSize(pdfChoice, paneInches);
	const isPdf = format === PlotRenderFormat.Pdf;
	const inputRef = useRef<HTMLInputElement>(null!);
	// Set while a save is under way, so a second press cannot prompt or save twice.
	const savingRef = useRef(false);

	// Vector formats draw at 1: a larger pixel ratio would enlarge the page, not sharpen it.
	const drawResolution = isRasterFormat(format) ? resolution : 1;
	// Scale doesn't apply to a PDF or to the intrinsic size; see plotScale.ts.
	const scaleUnavailableReason = format === PlotRenderFormat.Pdf
		? localize('positron.savePlotModalDialog.scaleUnavailablePdf', "Scale doesn't apply to PDF.")
		: useIntrinsic ? localize('positron.savePlotModalDialog.scaleUnavailableIntrinsic', "Scale doesn't apply at the intrinsic size. Turn off Use intrinsic size to use it.") : undefined;
	const drawScale = scaleUnavailableReason ? DEFAULT_PLOT_SCALE : scale;

	const saveHandler = async () => {
		if (savingRef.current || dialog.disabled || !directory.valid || !name.valid) {
			return;
		}
		savingRef.current = true;
		try {
			await save();
		} finally {
			savingRef.current = false;
		}
	};

	const save = async () => {
		const filePath = URI.joinPath(directory.value, `${name.value}.${format}`);
		if (await services.fileService.exists(filePath)) {
			const confirmed = await new Promise<boolean>(resolve => {
				const prompt = services.positronModalDialogsService.showModalDialogPrompt(
					localize('positron.savePlotModalDialog.fileExists', "The file already exists"),
					localize('positron.savePlotModalDialog.fileExistsMessage', "The file already exists. Do you want to overwrite it?"),
					localize('positron.savePlotModalDialog.overwrite', "Overwrite"),
					localize('positron.savePlotModalDialog.cancel', "Cancel"),
				);
				prompt.onChoice(choice => resolve(choice));
			});
			if (!confirmed) {
				return;
			}
		}
		await dialog.run(format, async uri => options.onSave({
			uri,
			path: filePath,
			format,
			resolution: isRasterFormat(format) ? resolution : undefined,
			resolutionPicked,
			// A PDF saved at its intrinsic size has no page size to remember.
			pdfSize: isPdf && !useIntrinsic ? pdfChoiceRef.current : undefined,
		}));
	};

	// A PDF is sized in inches. The page is drawn in inches, and its preview is a PNG drawn at the
	// kernel's pixels per inch, which the kernel lays out as the same page.
	const pdfUnit: PlotSizeDialogUnit | undefined = isPdf ? {
		editor: INCH_UNIT,
		previewPixelsPerUnit: pixelsPerInch,
		drawUnit: PlotUnit.Inches,
		initialSize: toSteps(pdfSize),
	} : undefined;

	// Typing or dragging a page size makes it a custom size.
	const commitHandler = (steps: IPlotSize, source: PlotSizeCommitSource) => {
		if (!isPdf || source === 'set') {
			return;
		}
		const inches = toInches(steps);
		updatePdfChoice({
			preset: 'custom',
			orientation: orientationOf(inches.width, inches.height, pdfChoiceRef.current.orientation),
			width: inches.width,
			height: inches.height,
		});
	};

	const dialog = usePlotSizeDialog({
		plotClient,
		renderer,
		resolution: drawResolution,
		scale: drawScale,
		intrinsic: useIntrinsic,
		extraHeight: EXTRA_ROWS_HEIGHT + PDF_PAGE_ROW_HEIGHT,
		logLabel: 'Save Plot',
		errorMessage: message => localize('positron.savePlotModalDialog.errorSavingPlot', "Error saving plot: {0}", message),
		onAccept: () => void saveHandler(),
		unit: pdfUnit,
		onCommit: commitHandler,
	});

	/** Chooses a page and shows its size in the size editor. */
	const choosePdfPage = (choice: PdfSizeChoice) => {
		updatePdfChoice(choice);
		dialog.editorRef.current?.setSize(toSteps(resolvePdfSize(choice, paneInches)));
	};

	const pdfPresetChangedHandler = (preset: PdfPreset) => {
		if (preset === 'custom') {
			// Custom starts from the page shown, so picking it changes nothing until a size is typed.
			choosePdfPage({ preset, orientation: pdfChoice.orientation, width: pdfSize.width, height: pdfSize.height });
		} else if (preset === 'plotPane') {
			// The pane's own shape, as at open.
			choosePdfPage({ preset, orientation: orientationOf(paneInches.width, paneInches.height, pdfChoice.orientation) });
		} else {
			choosePdfPage({ preset, orientation: pdfChoice.orientation });
		}
	};

	const pdfOrientationChangedHandler = (orientation: PdfOrientation) => {
		if (orientation === pdfChoice.orientation) {
			return;
		}
		// A custom page turns by swapping its sides; a preset is laid out in the new orientation.
		choosePdfPage(pdfChoice.preset === 'custom'
			? { preset: 'custom', orientation, width: pdfSize.height, height: pdfSize.width }
			: { preset: pdfChoice.preset, orientation });
	};

	const updatePath = async (path: URI) => {
		try {
			const exists = await services.fileService.exists(path);
			setDirectory({
				value: path,
				valid: exists,
				errorMessage: exists ? undefined : localize('positron.savePlotModalDialog.pathDoesNotExist', "Path does not exist.")
			});
		} catch (error) {
			setDirectory({ value: URI.file(''), valid: false, errorMessage: error.message });
		}
	};

	const browseHandler = async () => {
		const uri = await services.fileDialogService.showOpenDialog({
			title: localize('positron.savePlotModalDialog.title', "Save Plot"),
			defaultUri: directory.value,
			openLabel: localize('positron.savePlotModalDialog.select', "Select"),
			canSelectFiles: false,
			canSelectFolders: true,
			canSelectMany: false,
		});

		if (uri && uri.length > 0) {
			await updatePath(uri[0]);
		}
	};

	const cancelHandler = () => renderer.dispose();

	return (
		<PositronModalDialog
			enterHandledByCaller
			keepPosition
			height={dialog.dialogHeight}
			renderer={renderer}
			title={localize('positron.savePlotModalDialog.title', "Save Plot")}
			width={dialog.dialogWidth}
			onCancel={cancelHandler}
		>
			<ContentArea>
				<div ref={dialog.contentRef} className='save-plot-content'>
					<LabeledFolderInput
						browseDisabled={dialog.busy}
						error={!directory.valid}
						errorMsg={directory.errorMessage}
						inputRef={inputRef}
						label={localize('positron.savePlotModalDialog.directory', "Directory")}
						readOnlyInput={dialog.busy}
						value={pathUriToLabel(directory.value, services.labelService)}
						onBrowse={browseHandler}
						onChange={async e => updatePath(
							await combineLabelWithPathUri(e.target.value, directory.value, services.pathService)
						)}
					/>
					<div className='save-plot-file'>
						<LabeledTextInput
							error={!name.valid}
							label={localize('positron.savePlotModalDialog.name', "Name")}
							readOnly={dialog.busy}
							value={name.value}
							onChange={e => setName({ value: e.target.value, valid: !!e.target.value })}
						/>
						<label>{localize('positron.savePlotModalDialog.format', "Format")}
							<DropDownListBox
								disabled={dialog.busy}
								entries={FORMATS.map(f => new DropDownListBoxItem<PlotRenderFormat, PlotRenderFormat>({
									identifier: f,
									title: f.toUpperCase(),
									value: f,
								}))}
								selectedIdentifier={format}
								title={localize('positron.savePlotModalDialog.format', "Format")}
								onSelectionChanged={item => setFormat(item.options.identifier)}
							/>
						</label>
					</div>
					{!name.valid && <div className='save-plot-error'>{localize(
						'positron.savePlotModalDialog.invalidNameError',
						"Plot name cannot be empty."
					)}</div>}
					{/* The browser can't resize a TIFF to the exact size; see resizeRasterImage. */}
					{format === PlotRenderFormat.Tiff && drawScale !== DEFAULT_PLOT_SCALE && <div className='save-plot-note'>{localize(
						'positron.savePlotModalDialog.tiffScaleNote',
						"At this scale, a TIFF can be a few pixels off the size below."
					)}</div>}
					{isPdf && <PdfPageInputs
						disabled={dialog.busy || useIntrinsic}
						orientation={pdfChoice.orientation}
						preset={pdfChoice.preset}
						onOrientationChanged={pdfOrientationChangedHandler}
						onPresetChanged={pdfPresetChangedHandler}
					/>}
					<PlotSizeEditor
						// Pixels and inches are separate sizes, so switching to or from PDF starts the editor over.
						key={isPdf ? 'inches' : 'pixels'}
						{...dialog.editorProps}
						extraOptions={intrinsicSize && <Checkbox
							disabled={dialog.busy}
							initialChecked={useIntrinsic}
							label={localize('positron.savePlotModalDialog.useIntrinsicSize', "Use intrinsic size")}
							onChanged={checked => setUseIntrinsic(checked)}
						/>}
						fixed={useIntrinsic && intrinsicSize ? {
							width: intrinsicSize.width,
							height: intrinsicSize.height,
							unit: formatPlotUnit(intrinsicSize.unit),
							pixels: intrinsicSizeInPixels(intrinsicSize, pixelsPerInch),
						} : undefined}
						keepRatio={options.keepRatio}
						previewAlt={localize('positron.savePlotModalDialog.previewAlt', "Plot preview")}
						resolution={drawResolution}
						scaledNote={isPdf ? noScaledNote : savedScaledNote}
						onKeepRatioChange={options.onKeepRatioChange}
					>
						{isRasterFormat(format) && <label className='plot-size-extra'>{localize('positron.savePlotModalDialog.resolution', "Resolution")}
							<DropDownListBox
								disabled={dialog.busy}
								entries={resolutions.map(r => new DropDownListBoxItem<number, number>({
									identifier: r,
									title: localize('positron.savePlotModalDialog.resolutionMultiplier', "{0}x", r),
									value: r,
								}))}
								selectedIdentifier={resolution}
								title={localize('positron.savePlotModalDialog.resolution', "Resolution")}
								onSelectionChanged={item => {
									setResolution(item.options.identifier);
									setResolutionPicked(true);
								}}
							/>
						</label>}
						<PlotScaleStepper
							disabled={dialog.busy || !!scaleUnavailableReason}
							disabledReason={scaleUnavailableReason}
							hoverManager={dialog.hoverManager}
							scale={drawScale}
							onChange={setScale}
						/>
					</PlotSizeEditor>
				</div>
			</ContentArea>
			<OKCancelActionBar
				okAriaDisabled={dialog.busy}
				okButtonTitle={localize('positron.savePlotModalDialog.save', "Save")}
				okDisabled={dialog.blocked || !directory.valid || !name.valid}
				onAccept={() => void saveHandler()}
				onCancel={cancelHandler}
			/>
		</PositronModalDialog>
	);
};
