/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import * as positron from 'positron';
import * as vscode from 'vscode';

import { LOGGER } from './extension';
import { quartoParams } from './quarto-params';
import type { RSession } from './session';

/**
 * Keeps `params` in the R session of a Quarto document in step with the
 * params its front matter declares: they load when the session is ready, and
 * again when the document is saved with different params.
 */
export class QuartoParamsBinder implements vscode.Disposable {
	private readonly _disposables: vscode.Disposable[] = [];

	/** The key of the params last loaded into the session. */
	private _loadedKey: string | undefined;

	constructor(private readonly _session: RSession) {
		this._disposables.push(
			_session.onDidChangeRuntimeState(state => {
				if (state === positron.RuntimeState.Ready) {
					this._loadedKey = undefined;
					this._load();
				}
			}),
			vscode.workspace.onDidSaveTextDocument(document => {
				if (document.uri.toString() === this._session.metadata.notebookUri?.toString()) {
					this._load(document);
				}
			}),
		);
	}

	/**
	 * Load the document's params, unless they are the ones already loaded.
	 *
	 * Runs without awaiting anything before the code is sent, so that when the
	 * session has just started for a cell, the params load ahead of it.
	 */
	private async _load(document?: vscode.TextDocument): Promise<void> {
		const uri = this._session.metadata.notebookUri;
		if (!uri || !this._session.metadata.quartoNotebookUri ||
			vscode.workspace.getConfiguration('quarto.cells', uri).get<boolean>('autoLoadParameters') === false) {
			return;
		}

		document ??= vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
		const params = document && quartoParams(document.getText());
		if (!params || params.key === this._loadedKey) {
			return;
		}
		this._loadedKey = params.key;

		try {
			await this._session.executeSilently(params.code);
		} catch (err) {
			// R formats its errors with ANSI escapes, which notifications show as text.
			const message = (err instanceof Error ? err.message : String(err)).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
			LOGGER.warn(`Failed to load the params of ${uri.toString()}: ${message}`);
			vscode.window.showWarningMessage(vscode.l10n.t(
				"Failed to load the params in the front matter of {0}: {1}", path.basename(uri.path), message));
		}
	}

	dispose(): void {
		this._disposables.forEach(d => d.dispose());
	}
}
