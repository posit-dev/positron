/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './narrowLayoutBar.css';

// Other dependencies.
import { localize } from '../../../../../../nls.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { ActionBarButton } from '../../../../../../platform/positronActionBar/browser/components/actionBarButton.js';
import { PositronActionBarContextProvider } from '../../../../../../platform/positronActionBar/browser/positronActionBarContext.js';
import { DEFAULT_ACTION_BAR_BUTTON_WIDTH, DynamicActionBarAction, PositronDynamicActionBar } from '../../../../../../platform/positronActionBar/browser/positronDynamicActionBar.js';

/**
 * Localized strings.
 */
const showDataLabel = localize('positron.dataExplorer.showData', "Show Data");
const showDataTooltip = localize('positron.dataExplorer.showData.tooltip', "Show the data instead of the column summary");
const showSummaryLabel = localize('positron.dataExplorer.showSummary', "Show Summary");
const showSummaryTooltip = localize('positron.dataExplorer.showSummary.tooltip', "Show the column summary instead of the data");

/**
 * NarrowLayoutBarProps interface.
 */
interface NarrowLayoutBarProps {
	readonly showsData: boolean;
	readonly onShowDataChanged: (showsData: boolean) => void;
}

/**
 * NarrowLayoutBar component. The toolbar of the narrow layout, with the button that switches
 * between the column summary and the data.
 * @param props A NarrowLayoutBarProps that contains the component properties.
 * @returns The rendered component.
 */
export const NarrowLayoutBar = (props: NarrowLayoutBarProps) => {
	// The button that switches between the column summary and the data.
	const label = props.showsData ? showSummaryLabel : showDataLabel;
	const icon = props.showsData ? Codicon.positronDataExplorerSummaryOnLeft : Codicon.table;
	const onPressed = () => props.onShowDataChanged(!props.showsData);
	const leftActions: DynamicActionBarAction[] = [{
		fixedWidth: DEFAULT_ACTION_BAR_BUTTON_WIDTH,
		text: label,
		separator: false,
		component: (
			<ActionBarButton
				icon={icon}
				label={label}
				tooltip={props.showsData ? showSummaryTooltip : showDataTooltip}
				onPressed={onPressed}
			/>
		),
		overflowContextMenuItem: {
			icon: icon.id,
			label,
			onSelected: onPressed
		}
	}];

	// Render.
	return (
		<div className='narrow-layout-bar'>
			<PositronActionBarContextProvider>
				<PositronDynamicActionBar
					leftActions={leftActions}
					paddingLeft={8}
					paddingRight={8}
					rightActions={[]}
				/>
			</PositronActionBarContextProvider>
		</div>
	);
};
