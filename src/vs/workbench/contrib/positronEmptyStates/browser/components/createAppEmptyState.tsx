/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { APP_FRAMEWORKS, AppFramework } from '../createAppModel.js';
import { EmptyStateCard, EmptyStateCardRow } from './emptyStateCardRow.js';
import { EmptyStateLayout } from './emptyStateLayout.js';

/** The name and description of each framework card. */
function frameworkCardText(framework: AppFramework): { title: string; description: string } {
	switch (framework) {
		case 'shiny':
			return {
				title: localize('positron.emptyState.createApp.shiny', "Shiny"),
				description: localize('positron.emptyState.createApp.shinyDescription', "Interactive web apps in Python"),
			};
		case 'streamlit':
			return {
				title: localize('positron.emptyState.createApp.streamlit', "Streamlit"),
				description: localize('positron.emptyState.createApp.streamlitDescription', "Data apps from a Python script"),
			};
		case 'dash':
			return {
				title: localize('positron.emptyState.createApp.dash', "Dash"),
				description: localize('positron.emptyState.createApp.dashDescription', "Analytic apps built on Plotly"),
			};
		case 'fastapi':
			return {
				title: localize('positron.emptyState.createApp.fastapi', "FastAPI"),
				description: localize('positron.emptyState.createApp.fastapiDescription', "Web APIs in Python"),
			};
	}
}

interface CreateAppEmptyStateProps {
	readonly onCreateApp: (framework: AppFramework) => void;
}

/** Create App, when no editor is open. */
export const CreateAppEmptyState = ({ onCreateApp }: CreateAppEmptyStateProps) => {
	const cards: EmptyStateCard[] = APP_FRAMEWORKS.map(framework => ({
		id: framework,
		...frameworkCardText(framework),
		onClick: () => onCreateApp(framework),
	}));

	return (
		<EmptyStateLayout
			description={localize('positron.emptyState.createApp.description', "Pick a framework to create a starter app file.")}
			heading={localize('positron.emptyState.createApp.heading', "Start an app")}
		>
			<EmptyStateCardRow
				cards={cards}
				label={localize('positron.emptyState.createApp.frameworks', "App frameworks")}
			/>
		</EmptyStateLayout>
	);
};
