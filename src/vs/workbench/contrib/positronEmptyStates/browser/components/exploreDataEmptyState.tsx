/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// React.
import { useId } from 'react';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { URI } from '../../../../../base/common/uri.js';
import { FolderTemplate } from '../../../../services/positronNewFolder/common/positronNewFolder.js';
import { RecentFolderItem } from '../exploreDataModel.js';
import { EmptyStateCard, EmptyStateCardRow } from './emptyStateCardRow.js';
import { EmptyStateButton, EmptyStateLayout } from './emptyStateLayout.js';

/** The name and description of each template card. */
function templateCardText(template: FolderTemplate): { title: string; description: string } {
	switch (template) {
		case FolderTemplate.PythonProject:
			return {
				title: localize('positron.emptyState.exploreData.pythonProject', "Python Project"),
				description: localize('positron.emptyState.exploreData.pythonProjectDescription', "Creates a .venv environment with your packages listed"),
			};
		case FolderTemplate.RProject:
			return {
				title: localize('positron.emptyState.exploreData.rProject', "R Project"),
				description: localize('positron.emptyState.exploreData.rProjectDescription', "Creates an R project, with renv to track packages if you choose"),
			};
		case FolderTemplate.JupyterNotebook:
			return {
				title: localize('positron.emptyState.exploreData.jupyterNotebook', "Jupyter Notebook"),
				description: localize('positron.emptyState.exploreData.jupyterNotebookDescription', "Creates a notebook with its own Python environment"),
			};
		case FolderTemplate.EmptyProject:
			return {
				title: localize('positron.emptyState.exploreData.emptyProject', "Empty Project"),
				description: localize('positron.emptyState.exploreData.emptyProjectDescription', "Creates an empty folder"),
			};
	}
}

interface ExploreDataEmptyStateProps {
	readonly templates: readonly FolderTemplate[];
	readonly canClone: boolean;
	readonly recentFolders: readonly RecentFolderItem[];
	readonly onNewFolder: (template: FolderTemplate) => void;
	readonly onOpenFolder: () => void;
	readonly onClone: () => void;
	readonly onOpenRecent: (uri: URI) => void;
}

/** Explore Data, when no folder is open. */
export const ExploreDataEmptyState = (props: ExploreDataEmptyStateProps) => {
	const recentHeadingId = useId();

	const cards: EmptyStateCard[] = props.templates.map(template => ({
		id: template,
		...templateCardText(template),
		onClick: () => props.onNewFolder(template),
	}));

	return (
		<EmptyStateLayout
			description={localize('positron.emptyState.exploreData.description', "A project folder keeps your code, data, and environment together.")}
			heading={localize('positron.emptyState.exploreData.heading', "Start with a project folder")}
		>
			<EmptyStateCardRow
				cards={cards}
				label={localize('positron.emptyState.exploreData.templates', "Project templates")}
			/>
			<div className='positron-empty-state-buttons'>
				<EmptyStateButton label={localize('positron.emptyState.exploreData.openFolder', "Open Folder...")} onClick={props.onOpenFolder} />
				{props.canClone && (
					<EmptyStateButton label={localize('positron.emptyState.exploreData.clone', "Clone a Git Repository...")} onClick={props.onClone} />
				)}
			</div>
			{props.recentFolders.length > 0 && (
				<div className='positron-empty-state-recent'>
					<h3 className='positron-empty-state-subheading' id={recentHeadingId}>
						{localize('positron.emptyState.exploreData.recent', "Recent")}
					</h3>
					<ul aria-labelledby={recentHeadingId} className='positron-empty-state-recent-list'>
						{props.recentFolders.map(folder => (
							<li key={folder.uri.toString()}>
								<button
									className='positron-empty-state-recent-folder'
									type='button'
									onClick={() => props.onOpenRecent(folder.uri)}
								>
									<span className='positron-empty-state-recent-name'>{folder.name}</span>
									<span className='positron-empty-state-recent-path'>{folder.path}</span>
								</button>
							</li>
						))}
					</ul>
				</div>
			)}
		</EmptyStateLayout>
	);
};
