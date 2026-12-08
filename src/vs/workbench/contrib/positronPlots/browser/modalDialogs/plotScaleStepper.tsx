/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './plotScaleStepper.css';

// React.
import { useId } from 'react';

// Other dependencies.
import { Button } from '../../../../../base/browser/ui/positronComponents/button/button.js';
import { IHoverManager } from '../../../../../platform/hover/browser/hoverManager.js';
import { MAX_PLOT_SCALE, MIN_PLOT_SCALE, stepPlotScale } from '../../../../services/positronPlots/common/plotScale.js';
import { decreasePlotScaleLabel, formatPlotScale, increasePlotScaleLabel, plotScaleLabel, plotScaleTooltip } from '../components/plotScaleControl.js';

export interface PlotScaleStepperProps {
	readonly scale: number;
	readonly disabled: boolean;
	/** Why scale doesn't apply, shown in place of the usual tooltip while disabled; none while just busy. */
	readonly disabledReason?: string;
	readonly hoverManager?: IHoverManager;
	readonly onChange: (scale: number) => void;
}

/**
 * The Scale stepper in the Copy Plot and Save Plot dialogs.
 */
export const PlotScaleStepper = (props: PlotScaleStepperProps) => {
	const { scale, disabled } = props;
	const reason = disabled ? props.disabledReason : undefined;
	const tooltip = reason ?? plotScaleTooltip;
	// The tooltip shows only on mouse hover, so the reason is also the group's description.
	const reasonId = useId();
	// The group is named by its label and its value, so a screen reader reads the scale on entry.
	const labelId = useId();
	const valueId = useId();
	return (
		<div className='plot-size-extra plot-scale-stepper'>
			<span id={labelId}>{plotScaleLabel}</span>
			<span hidden id={reasonId}>{reason}</span>
			<div aria-describedby={reason ? reasonId : undefined} aria-labelledby={`${labelId} ${valueId}`} className='plot-scale-stepper-controls' role='group'>
				<Button
					ariaDisabled={disabled || scale <= MIN_PLOT_SCALE}
					ariaLabel={decreasePlotScaleLabel}
					className='plot-scale-stepper-button codicon codicon-remove'
					hoverManager={props.hoverManager}
					tooltip={tooltip}
					onPressed={() => props.onChange(stepPlotScale(scale, -1))}
				/>
				<span aria-live='polite' className={disabled ? 'plot-scale-stepper-value disabled' : 'plot-scale-stepper-value'} id={valueId}>
					{formatPlotScale(scale)}
				</span>
				<Button
					ariaDisabled={disabled || scale >= MAX_PLOT_SCALE}
					ariaLabel={increasePlotScaleLabel}
					className='plot-scale-stepper-button codicon codicon-add'
					hoverManager={props.hoverManager}
					tooltip={tooltip}
					onPressed={() => props.onChange(stepPlotScale(scale, 1))}
				/>
			</div>
		</div>
	);
};
