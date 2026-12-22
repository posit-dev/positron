/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2023-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { IVariableItem } from './variableItem.js';
import { IVariableGroup } from './variableGroup.js';
import { IVariableOverflow as IVariableOverflow } from './variableOverflow.js';
import { ILanguageRuntimeSession } from '../../../runtimeSession/common/runtimeSessionService.js';
import { RuntimeClientState, RuntimeClientStatus } from '../../../languageRuntime/common/languageRuntimeClientInstance.js';
import { VariablesClientInstance } from '../../../languageRuntime/common/languageRuntimeVariablesClient.js';

/**
 * PositronVariablesGrouping enumeration.
 */
export const enum PositronVariablesGrouping {
	None,
	Kind,
	Size
}

/**
 * PositronVariablesSorting enumeration.
 */
export const enum PositronVariablesSorting {
	Name,
	Size,
	Recent
}

/**
 * The VariableEntry type alias.
 */
export type VariableEntry = IVariableGroup | IVariableItem | IVariableOverflow;

/**
 * isVariableGroup user-defined type guard.
 * @param _ The entry.
 * @returns A value which indicates whether the entry is an IVariableGroup.
 */
export const isVariableGroup = (_: VariableEntry): _ is IVariableGroup => {
	return 'title' in _;
};

/**
 * isVariableItem user-defined type guard.
 * @param _ The entry.
 * @returns A value which indicates whether the entry is an IVariableItem.
 */
export const isVariableItem = (_: VariableEntry): _ is IVariableItem => {
	return 'path' in _;
};

/**
 * isVariableOverflow user-defined type guard.
 * @param _ The entry.
 * @returns A value which indicates whether the entry is an IVariableOverflow.
 */
export const isVariableOverflow = (_: VariableEntry): _ is IVariableOverflow => {
	return 'overflowValues' in _;
};

/**
 * IPositronVariablesInstance interface.
 */
export interface IPositronVariablesInstance {
	/**
	 * Gets the runtime session.
	 */
	readonly session: ILanguageRuntimeSession;

	/**
	 * Event that fires when the instance moves to another session object.
	 */
	readonly onDidChangeSession: Event<ILanguageRuntimeSession>;

	/**
	 * Gets the top-level variable items currently known for this session.
	 */
	readonly variableItems: IVariableItem[];

	/**
	 * Gets the state.
	 */
	readonly state: RuntimeClientState;

	/**
	 * Gets or sets the grouping.
	 */
	grouping: PositronVariablesGrouping;

	/**
	 * Gets or sets the sorting.
	 */
	sorting: PositronVariablesSorting;

	/**
	 * Gets or sets recent value highlight.
	 */
	highlightRecent: boolean;

	/**
	 * Gets the current status
	 */
	readonly status: RuntimeClientStatus;

	/**
	 * The onDidChangeEntries event.
	 */
	readonly onDidChangeEntries: Event<VariableEntry[]>;

	/**
	 * Event that fires when the state of the underlying comm
	 * changes.
	 */
	readonly onDidChangeState: Event<RuntimeClientState>;

	/**
	 * Event that fires when the status of the underlying comm
	 * changes.
	 */
	readonly onDidChangeStatus: Event<RuntimeClientStatus>;

	/**
	 * The onFocusElement event.
	 * Used by variable widgets to respond to focus requests.
	 */
	readonly onFocusElement: Event<void>;

	/**
	 * Requests refresh.
	 */
	requestRefresh(): void;

	/**
	 * Requests clear.
	 * @param includeHiddenVariables A value which indicates whether to include hidden variables.
	 */
	requestClear(includeHiddenVariables: boolean): void;

	/**
	 * Requests the deletion of one or more variables.
	 * @param names The names of the variables to delete
	 */
	requestDelete(names: string[]): void;

	/**
	 * Expands a variable group.
	 * @param id The identifier of the variable group to expand.
	 */
	expandVariableGroup(id: string): void;

	/**
	 * Collapses a variable group.
	 * @param id The identifier of the variable group to collapse.
	 */
	collapseVariableGroup(id: string): void;

	/**
	 * Expands a variable item.
	 * @param path The path of the variable item to expand.
	 */
	expandVariableItem(path: string[]): Promise<void>;

	/**
	 * Collapses a variable item.
	 * @param path The path of the variable item to collapse.
	 */
	collapseVariableItem(path: string[]): void;

	/**
	 * Sets the filter text.
	 * @param filterText The filter text.
	 */
	setFilterText(filterText: string): void;

	/**
	 * Has a filter text enabled
	 * @returns true if there's a filter string active for the instance
	 */
	hasFilterText(): boolean;

	/**
	 * Gets the filter text.
	 * @returns The filter text.
	 */
	getFilterText(): string;

	/**
	 * Focuses element in the variable tree.
	 */
	focusElement(): void;

	/**
	 * Gets the underlying variables instance, if it exists.
	 */
	getClientInstance(): VariablesClientInstance | undefined;
}
