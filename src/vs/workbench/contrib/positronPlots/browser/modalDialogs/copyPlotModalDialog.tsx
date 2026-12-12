/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// React.
import { useState } from 'react';

// Other dependencies.
import * as DOM from '../../../../../base/browser/dom.js';
import { localize } from '../../../../../nls.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { PositronModalDialog } from '../../../../browser/positronComponents/positronModalDialog/positronModalDialog.js';
import { ContentArea } from '../../../../browser/positronComponents/positronModalDialog/components/contentArea.js';
import { OKCancelActionBar } from '../../../../browser/positronComponents/positronModalDialog/components/okCancelActionBar.js';
import { DropDownListBox } from '../../../../browser/positronComponents/dropDownListBox/dropDownListBox.js';
import { DropDownListBoxItem } from '../../../../browser/positronComponents/dropDownListBox/dropDownListBoxItem.js';
import { PlotClientInstance } from '../../../../services/languageRuntime/common/languageRuntimePlotClient.js';
import { PlotRenderFormat } from '../../../../services/positronPlots/common/positronPlots.js';
import { DEFAULT_PLOT_SCALE } from '../../../../services/positronPlots/common/plotScale.js';
import { PlotSizeEditor } from './plotSizeEditor.js';
import { defaultSaveResolution, normalizeSaveResolutions, SaveResolutionsConfigKey } from './saveResolution.js';
import { usePlotSizeDialog } from './usePlotSizeDialog.js';
import { PlotScaleStepper } from './plotScaleStepper.js';

export interface CopyPlotOptions {
	plotClient: PlotClientInstance;
	/** Whether "Maintain aspect ratio" starts checked. */
	keepRatio: boolean;
	onKeepRatioChange: (keepRatio: boolean) => void;
	/** The resolution the user last picked, if any. */
	resolution?: number;
	/** Called when the user picks a resolution. */
	onResolutionChange: (resolution: number) => void;
	/** Puts the drawn image (a data URI) on the clipboard. */
	onCopy: (uri: string) => Promise<void>;
	/** The element to show the dialog in; defaults to the active window's. */
	container?: HTMLElement;
}

/** Shows the Copy Plot dialog, which copies a dynamic plot at a size the user picks. */
export const showCopyPlotModalDialog = (options: CopyPlotOptions) => {
	const renderer = new PositronModalReactRenderer({ container: options.container });
	renderer.render(<CopyPlotModalDialog options={options} renderer={renderer} />);
};

interface CopyPlotModalDialogProps {
	options: CopyPlotOptions;
	renderer: PositronModalReactRenderer;
}

const CopyPlotModalDialog = ({ options, renderer }: CopyPlotModalDialogProps) => {
	// The resolution multiplies the size into pixels, as in the Save Plot dialog.
	const [resolutions] = useState(() => normalizeSaveResolutions(
		renderer.services.configurationService.getValue(SaveResolutionsConfigKey)));
	const [resolution, setResolution] = useState(() => defaultSaveResolution(
		resolutions, DOM.getWindow(renderer.container).devicePixelRatio, options.resolution));
	// The copy starts at the scale the plot is shown at, which is 1 at the intrinsic size;
	// changing it here doesn't change the plot's.
	const [scale, setScale] = useState(() => options.plotClient.lastRender
		? options.plotClient.lastRender.scale ?? DEFAULT_PLOT_SCALE
		: options.plotClient.scale);

	const copyHandler = () => dialog.run(PlotRenderFormat.Png, options.onCopy);
	const dialog = usePlotSizeDialog({
		plotClient: options.plotClient,
		renderer,
		resolution,
		scale,
		logLabel: 'Copy Plot',
		errorMessage: message => localize('positron.copyPlotModalDialog.copyError', "Error copying plot: {0}", message),
		onAccept: () => void copyHandler(),
	});

	const cancelHandler = () => renderer.dispose();

	return (
		<PositronModalDialog
			enterHandledByCaller
			keepPosition
			height={dialog.dialogHeight}
			renderer={renderer}
			title={localize('positron.copyPlotModalDialog.title', "Copy Plot")}
			width={dialog.dialogWidth}
			onCancel={cancelHandler}
		>
			<ContentArea>
				<div ref={dialog.contentRef}>
					<PlotSizeEditor
						{...dialog.editorProps}
						keepRatio={options.keepRatio}
						previewAlt={localize('positron.copyPlotModalDialog.previewAlt', "Plot preview")}
						resolution={resolution}
						onKeepRatioChange={options.onKeepRatioChange}
					>
						<label className='plot-size-extra'>{localize('positron.copyPlotModalDialog.resolution', "Resolution")}
							<DropDownListBox
								disabled={dialog.busy}
								entries={resolutions.map(r => new DropDownListBoxItem<number, number>({
									identifier: r,
									title: localize('positron.copyPlotModalDialog.resolutionMultiplier', "{0}x", r),
									value: r,
								}))}
								selectedIdentifier={resolution}
								title={localize('positron.copyPlotModalDialog.resolution', "Resolution")}
								onSelectionChanged={item => {
									setResolution(item.options.identifier);
									options.onResolutionChange(item.options.identifier);
								}}
							/>
						</label>
						<PlotScaleStepper
							disabled={dialog.busy}
							hoverManager={dialog.hoverManager}
							scale={scale}
							onChange={setScale}
						/>
					</PlotSizeEditor>
				</div>
			</ContentArea>
			<OKCancelActionBar
				okAriaDisabled={dialog.busy}
				okButtonTitle={localize('positron.copyPlotModalDialog.copy', "Copy")}
				okDisabled={dialog.blocked}
				onAccept={() => void copyHandler()}
				onCancel={cancelHandler}
			/>
		</PositronModalDialog>
	);
};
