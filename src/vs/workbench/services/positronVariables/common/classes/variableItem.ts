/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../../../base/common/uuid.js';
import { IVariableItem } from '../interfaces/variableItem.js';
import { VariableOverflow } from './variableOverflow.js';
import { PositronVariable } from '../../../languageRuntime/common/languageRuntimeVariablesClient.js';
import { ClipboardFormatFormat, Variable, VariableLoadState } from '../../../languageRuntime/common/positronVariablesComm.js';
import { ISettableObservable, observableValue } from '../../../../../base/common/observable.js';

/**
 * VariableItem class. This is used to represent an variable in a language runtime.
 */
export class VariableItem implements IVariableItem {
	//#region Private Properties

	/**
	 * Gets or sets the cached identifier.
	 */
	private _cachedId: string | undefined;

	/**
	 * Gets the variable.
	 */
	private readonly _variable: PositronVariable;

	/**
	 * Gets or sets the child entries.
	 */
	private _childEntries: Map<string, VariableItem | VariableOverflow> | undefined = undefined;

	/**
	 * Gets or sets a value which indicates whether the variable item is expanded.
	 */
	private _expanded = false;

	/**
	 * A value which indicates whether the variable item has been recently
	 * updated.
	 */
	private readonly _isRecent: ISettableObservable<boolean>;

	/**
	 * Whether a viewer is currently loading for the variable item.
	 */
	private readonly _isViewLoading: ISettableObservable<boolean>;

	//#endregion Private Properties

	//#region Public Properties

	/**
	 * Gets the unique identifier for the variable item.
	 */
	get id() {
		// If the cached identifier hasn't been set yet, set it. The identifier
		// is formed by joining all of the path components with the client ID of
		// variable, so that IDs are unique even if variables with the same name
		// are present in different runtimes.
		if (!this._cachedId) {
			this._cachedId =
				`${this._variable.clientId}-${JSON.stringify(this._variable.path)}`;
		}

		// Return the cached identifier.
		return this._cachedId;
	}

	/**
	 * Gets the access key.
	 */
	get accessKey() {
		return this._variable.data.access_key;
	}

	/**
	 * Gets the path.
	 */
	get path() {
		return this._variable.path;
	}

	/**
	 * Gets the indent level.
	 */
	get indentLevel() {
		return this._variable.parentKeys.length;
	}

	/**
	 * Gets the display name.
	 */
	get displayName() {
		return this._variable.data.display_name;
	}

	/**
	 * Gets the display value.
	 */
	get displayValue() {
		return this._variable.data.display_value;
	}

	/**
	 * Gets the display type.
	 */
	get displayType() {
		return this._variable.data.display_type;
	}

	/**
	 * Gets the type info.
	 */
	get typeInfo() {
		return this._variable.data.type_info;
	}

	/**
	 * Gets the kind of value.
	 */
	get kind() {
		return this._variable.data.kind;
	}

	/**
	 * Gets the number of elements in the value, if applicable.
	 */
	get length() {
		return this._variable.data.length;
	}

	/**
	 * Gets the size of the variable's value, in bytes.
	 */
	get size() {
		return this._variable.data.size;
	}

	/**
	 * Gets a value which indicates whether the variable contains child variables.
	 */
	get hasChildren() {
		return this._variable.data.has_children;
	}

	/**
	 * Gets a value which indicates whether the variable has a viewer supplied
	 * by the runtime.
	 */
	get hasViewer() {
		return this._variable.data.has_viewer;
	}

	/**
	 * Gets a value which indicates whether the value is truncated.
	 */
	get isTruncated() {
		return this._variable.data.is_truncated;
	}

	/**
	 * Gets a value which indicates whether the variable item is expanded.
	 */
	get expanded() {
		return this._expanded;
	}

	/**
	 * Sets a value which indicates whether the variable item is expanded.
	 */
	set expanded(value: boolean) {
		this._expanded = value;
	}

	get updatedTime() {
		return this._variable.data.updated_time;
	}

	/**
	 * Get the value which indicates whether the variable item has been recently
	 * updated.
	 */
	get isRecent() {
		return this._isRecent;
	}

	/**
	 * Whether a viewer is currently loading for the variable item.
	 */
	get isViewLoading() {
		return this._isViewLoading;
	}

	get loadState(): VariableLoadState | undefined {
		return this._variable.data.load_state;
	}

	/**
	 * Get the raw data of the variable from the language runtime.
	 */
	get variable(): Variable {
		return this._variable.data;
	}

	//#endregion Public Properties

	//#region Constructor

	/**
	 * Constructor.
	 * @param name The variable.
	 * @param isRecent Whether the variable item is newly created or updated.
	 */
	constructor(variable: PositronVariable, isRecent: boolean) {
		this._variable = variable;
		this._isRecent = observableValue(variable.data.access_key, isRecent);
		this._isViewLoading = observableValue(this, false);

		// Clear recent flag after 2 seconds.
		setTimeout(() => this._isRecent.set(false, undefined), 2000);
	}

	//#endregion Constructor

	//#region Public Methods

	/**
	 * Locates a variable item by its path.
	 * @param path The path of the variable item locate.
	 * @returns The variable item, if found; otherwise, undefined.
	 */
	locateVariableItem(path: string[]): VariableItem | undefined {
		// When the path is empty, return this.
		if (!path.length) {
			return this;
		}

		// Find the matching child entry.
		const childEntry = this._childEntries?.get(path[0]);
		if (!childEntry || !(childEntry instanceof VariableItem)) {
			return undefined;
		}

		// Recursively locate the variable item.
		return childEntry.locateVariableItem(path.slice(1));
	}

	/**
	 * Loads the child entries.
	 */
	async loadChildEntries(isExpanded: (path: string[]) => boolean): Promise<void> {
		// If this variable item has no children, return. (It may have had children and been
		// expanded in the past, so this can happen from time to time.)
		if (!this.hasChildren) {
			return;
		}

		// Asynchronously load the children of this this variable item.
		const environmentClientList = await this._variable.getChildren();

		// Add the children entries, recursively loading each one that is expanded.
		this._childEntries = new Map<string, VariableItem>();
		const promises: Promise<void>[] = [];
		for (const variable of environmentClientList.variables) {
			// Create and add the variable item.
			const variableItem = new VariableItem(variable, false);
			this._childEntries.set(variableItem.accessKey, variableItem);

			// If the child variable item has children and is expanded, recursively load its
			// child entries.
			if (variableItem.hasChildren && isExpanded(variableItem.path)) {
				promises.push(variableItem.loadChildEntries(isExpanded));
			}
		}

		// Wait for all the child variable items to load.
		if (promises.length) {
			await Promise.all(promises);
		}

		// If this variable's length is longer than the child
		// entries received, add the variable overflow.
		if (this._variable.data.length > this._childEntries.size) {
			// Create the variable overflow.
			const variableOverflow = new VariableOverflow(
				generateUuid(),
				this._variable.parentKeys.length + 1,
				this._variable.data.length - this._childEntries.size);

			// Add the variable overflow.
			this._childEntries.set(variableOverflow.id, variableOverflow);
		}
	}

	/**
	 * Flattens the variable item.
	 * @returns The flattened variable item child entries.
	 */
	flatten(isExpanded: (path: string[]) => boolean): (VariableItem | VariableOverflow)[] {
		// Create the child entries flattened variable items with this variable item as the first entry.
		const childEntries: (VariableItem | VariableOverflow)[] = [this];

		// If this variable item doesn't have children, return the flattened variable items
		if (!this.hasChildren) {
			this.expanded = false;
			return childEntries;
		}

		// Update the expanded state of this variable item.
		this.expanded = isExpanded(this._variable.path);

		// If this variable item isn't expanded or the children have not been loaded, return.
		if (!this.expanded || !this._childEntries) {
			return childEntries;
		}

		// Recursively flatten the children of this variable item.
		for (const variableItem of this._childEntries.values()) {
			if (variableItem instanceof VariableOverflow) {
				childEntries.push(variableItem);
			} else {
				childEntries.push(...variableItem.flatten(isExpanded));
			}
		}

		// Done.
		return childEntries;
	}

	/**
	 * Formats the value of this variable in a format suitable for placing on the clipboard.
	 * @param mime The desired MIME type of the format, such as 'text/plain' or 'text/html'.
	 * @returns A promise that resolves to the formatted value of this variable.
	 */
	async formatForClipboard(mime: ClipboardFormatFormat): Promise<string> {
		return await this._variable.formatForClipboard(mime);
	}

	/**
	 * Requests that a viewer be opened for this variable.
	 */
	async view(): Promise<string | undefined> {
		this._isViewLoading.set(true, undefined);
		try {
			return await this._variable.view();
		} finally {
			this._isViewLoading.set(false, undefined);
		}
	}

	//#endregion Public Methods
}
