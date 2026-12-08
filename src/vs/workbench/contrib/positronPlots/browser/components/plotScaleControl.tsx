/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './plotScaleControl.css';

// React.
import { useId } from 'react';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { CustomContextMenuItem } from '../../../../browser/positronComponents/customContextMenu/customContextMenuItem.js';
import { ActionBarButton } from '../../../../../platform/positronActionBar/browser/components/actionBarButton.js';
import { DEFAULT_PLOT_SCALE, MAX_PLOT_SCALE, MIN_PLOT_SCALE, stepPlotScale } from '../../../../services/positronPlots/common/plotScale.js';

export const plotScaleLabel = localize('positron.plotScale.label', "Scale");
export const decreasePlotScaleLabel = localize('positron.plotScale.decrease', "Decrease Scale");
export const increasePlotScaleLabel = localize('positron.plotScale.increase', "Increase Scale");
export const resetPlotScaleLabel = localize('positron.plotScale.reset', "Reset Scale");
export const plotScaleTooltip = localize('positron.plotScale.tooltip', "Make text, points, and lines smaller or larger without changing the size of the plot");
export const plotScaleUnavailableTooltip = localize('positron.plotScale.unavailable', "Scale doesn't apply at the intrinsic size. Choose another size from the sizing menu to use it.");

/** The width of the scale's value, which fits the longest one ("0.25x"); the action bar lays out by it. */
export const PLOT_SCALE_VALUE_WIDTH = 40;

/** The scale as shown to the user, e.g. "1.25x". */
export const formatPlotScale = (scale: number) => localize('positron.plotScale.value', "{0}x", scale);

export interface PlotScaleControlProps {
	readonly scale: number;
	/** Set when scale doesn't apply, e.g. to a plot drawn at its intrinsic size; the plot then draws at 1x. */
	readonly disabled: boolean;
	/** Called with the new scale on a step; the caller announces it. */
	readonly onChange: (scale: number) => void;
}

/**
 * A stepper in the Plots action bar that makes the plot's text, points, and lines smaller or
 * larger without changing the size of the plot.
 */
export const PlotScaleControl = ({ scale, disabled, onChange }: PlotScaleControlProps) => {
	const tooltip = disabled ? plotScaleUnavailableTooltip : plotScaleTooltip;
	const shownScale = disabled ? DEFAULT_PLOT_SCALE : scale;
	// The tooltip shows only on mouse hover, so the reason is also the group's description.
	const reasonId = useId();
	// The group is named by its label and its value, so a screen reader reads the scale on entry.
	const labelId = useId();
	const valueId = useId();
	return (
		<div aria-describedby={disabled ? reasonId : undefined} aria-labelledby={`${labelId} ${valueId}`} className='plot-scale-control' role='group'>
			<span hidden id={labelId}>{plotScaleLabel}</span>
			<span hidden id={reasonId}>{plotScaleUnavailableTooltip}</span>
			<ActionBarButton
				ariaDisabled={disabled || scale <= MIN_PLOT_SCALE}
				ariaLabel={decreasePlotScaleLabel}
				dataTestId='plot-scale-decrease'
				icon={ThemeIcon.fromId('remove')}
				tooltip={tooltip}
				onPressed={() => onChange(stepPlotScale(scale, -1))}
			/>
			<span className={disabled ? 'plot-scale-value disabled' : 'plot-scale-value'} data-testid='plot-scale-value' id={valueId} style={{ width: PLOT_SCALE_VALUE_WIDTH }}>
				{formatPlotScale(shownScale)}
			</span>
			<ActionBarButton
				ariaDisabled={disabled || scale >= MAX_PLOT_SCALE}
				ariaLabel={increasePlotScaleLabel}
				dataTestId='plot-scale-increase'
				icon={ThemeIcon.fromId('add')}
				tooltip={tooltip}
				onPressed={() => onChange(stepPlotScale(scale, 1))}
			/>
		</div>
	);
};

/**
 * The entries of the Scale submenu the action bar shows when the stepper moves into its overflow
 * menu. Where scale doesn't apply, the first entry says why, as the stepper's tooltip does.
 */
export function plotScaleOverflowEntries(scale: number, disabled: boolean, onChange: (scale: number) => void): CustomContextMenuItem[] {
	const reason = disabled ? [new CustomContextMenuItem({ label: plotScaleUnavailableTooltip, disabled: true, onSelected: () => { } })] : [];
	return [
		...reason,
		new CustomContextMenuItem({
			label: increasePlotScaleLabel,
			disabled: disabled || scale >= MAX_PLOT_SCALE,
			onSelected: () => onChange(stepPlotScale(scale, 1)),
		}),
		new CustomContextMenuItem({
			label: decreasePlotScaleLabel,
			disabled: disabled || scale <= MIN_PLOT_SCALE,
			onSelected: () => onChange(stepPlotScale(scale, -1)),
		}),
		new CustomContextMenuItem({
			label: resetPlotScaleLabel,
			disabled: disabled || scale === DEFAULT_PLOT_SCALE,
			onSelected: () => onChange(DEFAULT_PLOT_SCALE),
		}),
	];
}
