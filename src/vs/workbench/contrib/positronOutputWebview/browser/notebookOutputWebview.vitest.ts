/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { ensureNoLeakedDisposables } from '../../../../test/vitest/vitestUtils.js';
import { stubInterface } from '../../../../test/vitest/stubInterface.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IOverlayWebview, WebviewMessageReceivedEvent } from '../../webview/browser/webview.js';
import { IPositronRenderMessage } from '../../notebook/browser/view/renderers/webviewMessages.js';
import { INotebookLoggingService } from '../../notebook/common/notebookLoggingService.js';
import { NotebookOutputWebview } from './notebookOutputWebview.js';

describe('NotebookOutputWebview', () => {
	const disposables = ensureNoLeakedDisposables();

	const renderMessage = (outputId: string): IPositronRenderMessage => ({
		type: 'positronRender',
		outputId,
		elementId: `positron-container-${outputId}`,
		rendererId: 'renderer',
		mimeType: 'application/vnd.vegalite.v5+json',
		metadata: {},
		valueBytes: new Uint8Array(),
	});

	/** Creates an output webview whose page can be "loaded" again, as it is after moving to another window. */
	const createOutputWebview = (renderMessages: IPositronRenderMessage[]) => {
		const onMessage = disposables.add(new Emitter<WebviewMessageReceivedEvent>());
		const posted: string[] = [];
		const webview = stubInterface<IOverlayWebview>({
			onMessage: onMessage.event,
			postMessage: async (message: unknown) => {
				if ((message as IPositronRenderMessage).type === 'positronRender') {
					posted.push((message as IPositronRenderMessage).outputId);
				}
				return true;
			},
			dispose() { },
		});
		disposables.add(new NotebookOutputWebview(
			{ id: 'output-1', sessionId: 'session-1', webview, getRenderMessages: () => renderMessages },
			stubInterface<IFileDialogService>({}),
			stubInterface<IFileService>({}),
			stubInterface<IWorkspaceContextService>({}),
			stubInterface<ILogService>({}),
			stubInterface<INotebookLoggingService>({}),
			stubInterface<INotificationService>({}),
		));
		const pageLoaded = () => onMessage.fire({ message: { __vscode_notebook_message: true, type: 'initialized' } });
		return { posted, pageLoaded };
	};

	describe('redraw after the webview reloads', () => {
		it('draws the output again each time the page reports it is ready', () => {
			const { posted, pageLoaded } = createOutputWebview([renderMessage('chart')]);

			pageLoaded();
			expect(posted).toEqual(['chart']);

			// The page reloads when the plot moves to another window (for example the Plots Gallery).
			pageLoaded();
			expect(posted).toEqual(['chart', 'chart']);
		});
	});
});
