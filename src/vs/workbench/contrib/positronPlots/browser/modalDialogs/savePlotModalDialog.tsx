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
import { PlotSizeEditor } from './plotSizeEditor.js';
import { defaultSaveResolution, isRasterFormat, normalizeSaveResolutions, SaveResolutionsConfigKey } from './saveResolution.js';
import { usePlotSizeDialog } from './usePlotSizeDialog.js';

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
}

export interface SavePlotDialogOptions {
	/** The Plots pane's sizing policy; the Intrinsic policy starts with "Use intrinsic size" checked. */
	sizingPolicy: IPositronPlotSizingPolicy;
	plotClient: PlotClientInstance;
	/** Whether "Maintain aspect ratio" starts checked. */
	keepRatio: boolean;
	onKeepRatioChange: (keepRatio: boolean) => void;
	/** Writes the drawn image to the chosen path. */
	onSave: (options: SavePlotOptions) => void;
	/** The pre-filled directory. */
	suggestedPath?: URI;
	/** The pre-selected format. */
	suggestedFormat?: PlotRenderFormat;
	/** The pre-selected resolution for raster formats, if it is still offered. */
	suggestedResolution?: number;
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
 * The rows Save adds around the size editor: Directory and Name/Format (about 47 and 49px from
 * their label, input and dropdown CSS), the intrinsic checkbox (about 18px) and three 10px gaps.
 */
const EXTRA_ROWS_HEIGHT = 150;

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
	const inputRef = useRef<HTMLInputElement>(null!);
	// Set while a save is under way, so a second press cannot prompt or save twice.
	const savingRef = useRef(false);

	// Vector formats draw at 1: a larger pixel ratio would enlarge the page, not sharpen it.
	const drawResolution = isRasterFormat(format) ? resolution : 1;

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
		}));
	};

	const dialog = usePlotSizeDialog({
		plotClient,
		renderer,
		resolution: drawResolution,
		previewResolution: useIntrinsic ? 1 : drawResolution,
		intrinsic: useIntrinsic,
		extraHeight: EXTRA_ROWS_HEIGHT,
		logLabel: 'Save Plot',
		errorMessage: message => localize('positron.savePlotModalDialog.errorSavingPlot', "Error saving plot: {0}", message),
		onAccept: () => void saveHandler(),
	});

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

	const fixedSize = useIntrinsic && intrinsicSize ? {
		width: localize(
			'positron.savePlotModalDialog.width.intrinsicSize',
			"{0}{1}",
			intrinsicSize.width,
			formatPlotUnit(intrinsicSize.unit),
		),
		height: localize(
			'positron.savePlotModalDialog.height.intrinsicSize',
			"{0}{1}",
			intrinsicSize.height,
			formatPlotUnit(intrinsicSize.unit),
		),
		note: localize('positron.savePlotModalDialog.intrinsicNote', "Using the figure's own size"),
	} : undefined;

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
					{(!directory.valid || !name.valid) && <div className='save-plot-error'>
						{!directory.valid && <div>{localize(
							'positron.savePlotModalDialog.invalidPathError',
							"Invalid path: {0}", directory.errorMessage
						)}</div>}
						{!name.valid && <div>{localize(
							'positron.savePlotModalDialog.invalidNameError',
							"Plot name cannot be empty."
						)}</div>}
					</div>}
					{intrinsicSize && <Checkbox
						disabled={dialog.busy}
						initialChecked={useIntrinsic}
						label={localize('positron.savePlotModalDialog.useIntrinsicSize', "Use intrinsic size")}
						onChanged={checked => setUseIntrinsic(checked)}
					/>}
					<PlotSizeEditor
						{...dialog.editorProps}
						fixedSize={fixedSize}
						keepRatio={options.keepRatio}
						previewAlt={localize('positron.savePlotModalDialog.previewAlt', "Plot preview")}
						resolution={drawResolution}
						scaledNote={savedScaledNote}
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
					</PlotSizeEditor>
				</div>
			</ContentArea>
			<OKCancelActionBar
				okButtonTitle={localize('positron.savePlotModalDialog.save', "Save")}
				okDisabled={dialog.disabled || !directory.valid || !name.valid}
				onAccept={() => void saveHandler()}
				onCancel={cancelHandler}
			/>
		</PositronModalDialog>
	);
};
