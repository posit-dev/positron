/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { basename } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { formatCompactMemory } from '../../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IResourceUsageHistoryService } from '../../../../services/positronConsole/browser/resourceUsageHistoryService.js';
import { sessionStartFolderUri, sessionStateKind, sessionStateWord } from '../../../../services/positronNewUI/common/newUISessionList.js';
import { ILanguageRuntimeSession } from '../../../../services/runtimeSession/common/runtimeSessionService.js';

/** What the details card reads to describe a session. */
export interface SessionCardServices {
	readonly labelService: ILabelService;
	readonly workspaceContextService: IWorkspaceContextService;
	readonly resourceUsageHistoryService: IResourceUsageHistoryService;
}

/**
 * Builds a session's details card: its interpreter and state, its notebook,
 * the folder it started in, its memory and when it started. The card shows
 * the session as it is now and does not change while it shows. Memory fills
 * in once the session's latest sample loads, and is left out while there is
 * none or once the session has exited.
 * @param session The session to describe.
 * @param services What the card reads.
 * @param now The current time, in milliseconds.
 */
export function buildSessionCard(session: ILanguageRuntimeSession, services: SessionCardServices, now = Date.now()): HTMLElement {
	const state = session.getRuntimeState();
	const card = $('.positron-session-card');
	card.dataset.testid = 'session-card';

	const header = append(card, $('.positron-session-card-header'));
	const dot = append(header, $(`span.positron-session-list-state.${sessionStateKind(state)}`));
	dot.setAttribute('aria-hidden', 'true');
	line(header, 'span.positron-session-card-name', 'session-card-name', session.dynState.sessionName);
	line(header, 'span.positron-session-card-state', 'session-card-state', sessionStateWord(state));

	const notebookUri = session.metadata.notebookUri;
	if (notebookUri) {
		iconLine(card, Codicon.notebook, 'session-card-notebook', basename(notebookUri));
	}

	const startFolder = sessionStartFolder(session, services);
	if (startFolder) {
		iconLine(card, Codicon.folder, 'session-card-folder', services.labelService.getUriLabel(startFolder, { relative: false }));
	}

	const memory = iconLine(card, Codicon.pulse, 'session-card-memory', '');
	memory.row.hidden = true;
	if (state !== RuntimeState.Exited) {
		services.resourceUsageHistoryService.getHistory(session.sessionId).then(history => {
			const bytes = history.at(-1)?.memory_bytes;
			if (bytes !== undefined) {
				memory.text.textContent = localize('positron.newUI.sessionCard.memory', "Memory: {0}", formatCompactMemory(bytes));
				memory.row.hidden = false;
			}
		});
	}

	iconLine(card, Codicon.clock, 'session-card-started', localize('positron.newUI.sessionCard.started', "Started {0}", fromNow(Math.min(session.metadata.createdTimestamp, now), true)));
	return card;
}

/** The folder a session started in. A session started before sessions recorded it started in the first workspace folder. */
function sessionStartFolder(session: ILanguageRuntimeSession, services: SessionCardServices): URI | undefined {
	const firstFolder = services.workspaceContextService.getWorkspace().folders.at(0)?.uri;
	const workingDirectory = session.metadata.workingDirectory;
	return workingDirectory !== undefined ? sessionStartFolderUri(workingDirectory, firstFolder) : firstFolder;
}

function line(parent: HTMLElement, selector: string, testId: string, text: string): HTMLElement {
	const element = append(parent, $(selector));
	element.dataset.testid = testId;
	element.textContent = text;
	return element;
}

function iconLine(parent: HTMLElement, icon: ThemeIcon, testId: string, text: string): { row: HTMLElement; text: HTMLElement } {
	const row = append(parent, $('.positron-session-card-line'));
	row.dataset.testid = testId;
	append(row, $(`span${ThemeIcon.asCSSSelector(icon)}`)).setAttribute('aria-hidden', 'true');
	const textElement = append(row, $('span'));
	textElement.textContent = text;
	return { row, text: textElement };
}
