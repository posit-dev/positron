/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { DASH_APP_TEMPLATE } from './appTemplates/dash.js';
import { FASTAPI_APP_TEMPLATE } from './appTemplates/fastapi.js';
import { SHINY_APP_TEMPLATE } from './appTemplates/shiny.js';
import { STREAMLIT_APP_TEMPLATE } from './appTemplates/streamlit.js';

/** The app frameworks Create App offers, in card order. */
export type AppFramework = 'shiny' | 'streamlit' | 'dash' | 'fastapi';

/** A framework's starter file. None of these frameworks has a "new app" command. */
interface AppTemplate {
	readonly languageId: string;
	/** The file name, without the extension. */
	readonly baseName: string;
	readonly extension: string;
	readonly text: string;
}

const APP_TEMPLATES: Record<AppFramework, AppTemplate> = {
	shiny: { languageId: 'python', baseName: 'app', extension: '.py', text: SHINY_APP_TEMPLATE },
	streamlit: { languageId: 'python', baseName: 'app', extension: '.py', text: STREAMLIT_APP_TEMPLATE },
	dash: { languageId: 'python', baseName: 'app', extension: '.py', text: DASH_APP_TEMPLATE },
	fastapi: { languageId: 'python', baseName: 'app', extension: '.py', text: FASTAPI_APP_TEMPLATE },
};

/** The frameworks, in the order the cards show them. */
export const APP_FRAMEWORKS: readonly AppFramework[] = ['shiny', 'streamlit', 'dash', 'fastapi'];

/**
 * Creates starter app files for the Create App empty state. With a folder
 * open, the file goes in the folder root. With no folder, it opens untitled.
 */
export class CreateAppModel {
	constructor(
		@IWorkspaceContextService private readonly _contextService: IWorkspaceContextService,
		@IFileService private readonly _fileService: IFileService,
		@IEditorService private readonly _editorService: IEditorService,
		@INotificationService private readonly _notificationService: INotificationService,
	) { }

	/** Creates a starter file for a framework and opens it. */
	async createApp(framework: AppFramework): Promise<void> {
		const template = APP_TEMPLATES[framework];
		const folder = this._contextService.getWorkspace().folders[0]?.uri;

		if (!folder) {
			// The user picks a place on first save.
			await this._editorService.openEditor({
				resource: undefined,
				contents: template.text,
				languageId: template.languageId,
			});
			return;
		}

		try {
			const resource = await this._findFreeName(folder, template);
			await this._fileService.createFile(resource, VSBuffer.fromString(template.text));
			await this._editorService.openEditor({ resource });
		} catch (err) {
			this._notificationService.error(localize(
				'positron.emptyState.createApp.error',
				"Could not create the app file: {0}",
				toErrorMessage(err)
			));
		}
	}

	/** Returns `app.py`, or `app-1.py`, `app-2.py`, and so on if it exists. */
	private async _findFreeName(folder: URI, template: AppTemplate): Promise<URI> {
		for (let index = 0; ; index++) {
			const name = index === 0
				? `${template.baseName}${template.extension}`
				: `${template.baseName}-${index}${template.extension}`;
			const resource = URI.joinPath(folder, name);
			if (!await this._fileService.exists(resource)) {
				return resource;
			}
		}
	}
}
