/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

/**
 * The first workspace folder, if it is on this machine. Like the other R
 * settings, a rig project is only looked for here: in a multi-root
 * workspace, a rig project in another folder is not supported.
 */
export function rigWorkspaceFolder(): vscode.WorkspaceFolder | undefined {
	const folder = vscode.workspace.workspaceFolders?.[0];
	return folder && folder.uri.scheme === 'file' ? folder : undefined;
}

/**
 * The path of the first workspace folder, if it is on this machine.
 */
export function rigWorkspaceRoot(): string | undefined {
	return rigWorkspaceFolder()?.uri.fsPath;
}
