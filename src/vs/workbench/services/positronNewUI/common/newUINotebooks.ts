/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

/** Where an open notebook's kernel stands, in the words its kernel badge uses. */
export type NewUINotebookStatus = 'awaitingTrust' | 'discovering' | 'switching' | 'exited' | 'notStarted' | 'unselected';

/** A notebook open in the Positron notebook editor. */
export interface NewUINotebook {
	readonly uri: URI;
	readonly status: NewUINotebookStatus;
	/** The selected kernel's runtime name, if a kernel is selected. */
	readonly kernelName: string | undefined;
}

export const IPositronNewUINotebooksService = createDecorator<IPositronNewUINotebooksService>('positronNewUINotebooksService');

/**
 * Tells the New UI side bar which notebooks are open in the Positron notebook
 * editor, and where each one's kernel stands. The notebook editor lives in
 * contrib, which the side bar cannot import.
 */
export interface IPositronNewUINotebooksService {
	readonly _serviceBrand: undefined;

	/** Fires when a notebook opens or closes, or its kernel status or selected kernel changes. */
	readonly onDidChange: Event<void>;

	/**
	 * The notebooks open in the Positron notebook editor, one per notebook,
	 * leaving out notebooks on a read-only file system.
	 */
	getOpenNotebooks(): readonly NewUINotebook[];
}

/** The word a screen reader and a tooltip give for a notebook's kernel status. */
export function notebookStatusWord(status: NewUINotebookStatus): string {
	switch (status) {
		case 'awaitingTrust':
			return localize('positron.newUI.notebookStatus.awaitingTrust', "Awaiting Trust...");
		case 'discovering':
			return localize('positron.newUI.notebookStatus.discovering', "Discovering Interpreters...");
		case 'switching':
			return localize('positron.newUI.notebookStatus.switching', "Switching Kernels...");
		case 'exited':
			return localize('positron.newUI.notebookStatus.exited', "Kernel Exited");
		case 'notStarted':
			return localize('positron.newUI.notebookStatus.notStarted', "Not Started");
		case 'unselected':
			return localize('positron.newUI.notebookStatus.unselected', "No Kernel Selected");
	}
}
