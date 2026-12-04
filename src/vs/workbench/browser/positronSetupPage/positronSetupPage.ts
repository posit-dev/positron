/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../base/common/uri.js';
import { EditorInput } from '../../common/editor/editorInput.js';
import { ACTIVE_GROUP, ACTIVE_GROUP_TYPE, IEditorService, SIDE_GROUP, SIDE_GROUP_TYPE } from '../../services/editor/common/editorService.js';
import { EditorInputCapabilities, IEditorSerializer, IUntypedEditorInput } from '../../common/editor.js';
import { isWorkModesEnabled } from '../../services/positronWorkModes/common/workModesStartup.js';

/**
 * The URI scheme of setup pages. Each page has one fixed resource under it, so the editor service
 * finds the open tab instead of opening a second one.
 */
export const POSITRON_SETUP_PAGE_SCHEME = 'positron-setup';

/**
 * PositronSetupPageInput class.
 * The base input for a setup page: an editor tab that holds a setup item, such as Data Connections
 * or Extensions. A page opens at most once in the window. Its input holds no state of its own, so
 * any two inputs of the same type are the same page.
 */
export abstract class PositronSetupPageInput extends EditorInput {
	/**
	 * Constructor.
	 * @param pageId The page's id, which names its fixed resource, such as `dataConnections`.
	 */
	constructor(private readonly _pageId: string) {
		super();
	}

	/**
	 * Gets the page's fixed resource.
	 */
	override get resource(): URI {
		return URI.from({ scheme: POSITRON_SETUP_PAGE_SCHEME, path: `/${this._pageId}` });
	}

	/**
	 * Gets the capabilities of this input. A page edits no file, and opens once per group.
	 */
	override get capabilities(): EditorInputCapabilities {
		return EditorInputCapabilities.Readonly | EditorInputCapabilities.Singleton;
	}

	/**
	 * Determines whether the other input is the same page.
	 * @param otherInput The other input.
	 */
	override matches(otherInput: EditorInput | IUntypedEditorInput): boolean {
		if (super.matches(otherInput)) {
			return true;
		}
		return otherInput instanceof EditorInput && otherInput.typeId === this.typeId;
	}
}

/**
 * Opens a setup page, or brings it to front when it is already open in any editor group. The page
 * opens pinned, so opening another editor never replaces it the way it replaces a preview tab.
 * @param editorService The editor service.
 * @param createInput Creates the page's input, called only when the page is not open yet.
 * @param typeId The type id of the page's input.
 * @param preserveFocus Whether to leave keyboard focus where it is.
 */
export async function openPositronSetupPage(
	editorService: IEditorService,
	typeId: string,
	createInput: () => PositronSetupPageInput,
	preserveFocus: boolean,
): Promise<void> {
	const existing = findPositronSetupPage(editorService, typeId);
	await editorService.openEditor(existing ?? createInput(), { pinned: true, revealIfOpened: true, preserveFocus });
}

/**
 * Finds the open setup page with a type id, in any editor group.
 * @param editorService The editor service.
 * @param typeId The type id of the page's input.
 */
export function findPositronSetupPage(editorService: IEditorService, typeId: string): EditorInput | undefined {
	return editorService.editors.find(editor => editor.typeId === typeId);
}

/**
 * Picks the group for an editor that a setup page opens, such as a details tab. While the page is
 * the active editor, the editor opens in the group beside it, so it does not cover the page. Opened
 * from anywhere else, it opens in the active group, as usual.
 * @param editorService The editor service.
 * @param typeId The type id of the page's input.
 */
export function groupBesideSetupPage(editorService: IEditorService, typeId: string): ACTIVE_GROUP_TYPE | SIDE_GROUP_TYPE {
	return editorService.activeEditor?.typeId === typeId ? SIDE_GROUP : ACTIVE_GROUP;
}

/**
 * PositronSetupPageSerializer class.
 * Restores an open setup page after a window reload. A page's input holds no state, so there is
 * nothing to write; restoring creates a fresh input of the page's type. Setup pages belong to work
 * modes, so a page left open when work modes were turned off is not restored.
 */
export class PositronSetupPageSerializer<T extends PositronSetupPageInput> implements IEditorSerializer {
	/**
	 * Constructor.
	 * @param _ctor The page's input class. Its constructor takes no arguments.
	 */
	constructor(private readonly _ctor: new () => T) { }

	canSerialize(): boolean {
		return true;
	}

	serialize(): string {
		return '';
	}

	deserialize(): T | undefined {
		return isWorkModesEnabled() ? new this._ctor() : undefined;
	}
}
