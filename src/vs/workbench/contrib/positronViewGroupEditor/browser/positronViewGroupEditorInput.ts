/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { EditorInputCapabilities, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { VIEW_GROUP_EDITOR_SCHEME, VIEW_GROUP_EDITOR_TYPE_ID } from '../../../services/positronNewUI/common/newUIViewGroupEditors.js';

/**
 * The editor tab of a right column view group. The tab shows the view group's
 * own content, moved out of the right column.
 *
 * It has no saved form, so the editor layout, the editor history, and Reopen
 * Closed Editor never record it.
 */
export class PositronViewGroupEditorInput extends EditorInput {
	static readonly ID = VIEW_GROUP_EDITOR_TYPE_ID;
	static readonly EDITOR_ID = 'workbench.editor.positronViewGroup';

	/** The resource that names the editor tab of a view group. */
	static resourceFor(groupId: string): URI {
		return URI.from({ scheme: VIEW_GROUP_EDITOR_SCHEME, path: groupId });
	}

	/** The view group a resource names, or undefined if it is not such a resource. */
	static groupIdOf(resource: URI | undefined): string | undefined {
		return resource?.scheme === VIEW_GROUP_EDITOR_SCHEME ? resource.path : undefined;
	}

	readonly resource: URI;

	/**
	 * @param groupId The view group this tab shows.
	 * @param title The view group's title.
	 * @param icon The view group's icon, when it is a theme icon.
	 */
	constructor(
		readonly groupId: string,
		private readonly title: string,
		private readonly icon: ThemeIcon | undefined,
	) {
		super();
		this.resource = PositronViewGroupEditorInput.resourceFor(groupId);
	}

	override get typeId(): string {
		return PositronViewGroupEditorInput.ID;
	}

	override get editorId(): string {
		return PositronViewGroupEditorInput.EDITOR_ID;
	}

	// One view group has one set of content, so its tab cannot be split or opened twice.
	override get capabilities(): EditorInputCapabilities {
		return EditorInputCapabilities.Readonly | EditorInputCapabilities.Singleton;
	}

	override getName(): string {
		return this.title;
	}

	override getIcon(): ThemeIcon | undefined {
		return this.icon;
	}

	override canReopen(): boolean {
		return false;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return other instanceof PositronViewGroupEditorInput && other.groupId === this.groupId;
	}
}
