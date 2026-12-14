/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2022-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './variablesEmpty.css';

// React.
import { useEffect, useState } from 'react';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { usePositronReactServicesContext } from '../../../../../base/browser/positronReactRendererContext.js';
import { IRuntimeSuspendStoreService } from '../../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { formatSize } from '../../../../services/runtimeSuspendStore/common/suspendStoreSpace.js';
import { ViewEmptyState } from '../../../../browser/positronComponents/viewEmptyState/viewEmptyState.js';
import { usePositronVariablesContext } from '../positronVariablesContext.js';

// VariablesEmptyProps interface.
interface VariablesEmptyProps {
	initializing: boolean;
	/** The session's ID, when the session is suspended. */
	suspendedSessionId?: string;
}

/**
 * Localized strings.
 */
const titleSuspended = localize('positron.variables.empty.suspended', "This session is suspended.");
const titleFilter = localize('positron.noVariables.filter', 'No variables match the current filter.');
const variablesHint = localize('positron.variables.empty.variablesHint', "Variables created in your session appear here.");
const docsAriaLabel = localize('positron.variables.empty.docsAriaLabel', "View documentation for the Variables pane");

/**
 * VariablesEmpty component.
 * @param props A VariablesEmptyProps that contains the component properties.
 * @returns The rendered component.
 */
export const VariablesEmpty = (props: VariablesEmptyProps) => {

	const context = usePositronVariablesContext();
	const services = usePositronReactServicesContext();
	const hasFilter = context.activePositronVariablesInstance?.hasFilterText();
	const [suspendedSummary, setSuspendedSummary] = useState<string | undefined>(undefined);

	// A suspended session can't report its variables, so describe what it saved.
	useEffect(() => {
		const sessionId = props.suspendedSessionId;
		setSuspendedSummary(undefined);
		if (!sessionId) {
			return;
		}
		const store = services.get(IRuntimeSuspendStoreService);
		let disposed = false;
		const update = async () => {
			const records = await store.listSuspendedSessions().catch(() => []);
			const record = records.find(r => r.sessionId === sessionId);
			if (disposed || record?.objectCount === undefined || record.diskBytes === undefined) {
				return;
			}
			const size = formatSize(record.diskBytes);
			setSuspendedSummary(record.objectCount === 1 ?
				localize('positron.variables.empty.suspendedObject', "1 suspended object ({0})", size) :
				localize('positron.variables.empty.suspendedObjects', "{0} suspended objects ({1})", record.objectCount, size));
		};
		const listener = store.onDidChangeStore(update);
		update();
		return () => {
			disposed = true;
			listener.dispose();
		};
	}, [props.suspendedSessionId, services]);

	if (props.suspendedSessionId) {
		return <div className='variables-empty variables-empty-intro'>
			<ViewEmptyState
				icon='positron-variables'
				message={suspendedSummary ?? titleSuspended} />
		</div>;
	}

	if (props.initializing) {
		return <div className='variables-empty'>
			<div className='title'>...</div>
		</div>;
	}

	// Someone who typed a filter that matched nothing needs to hear that, not
	// an introduction to the pane.
	if (hasFilter) {
		return <div className='variables-empty'>
			<div className='title'>{titleFilter}</div>
		</div>;
	}

	return <div className='variables-empty variables-empty-intro'>
		<ViewEmptyState
			docsAriaLabel={docsAriaLabel}
			docsPath='variables-pane.html'
			icon='positron-variables'
			message={variablesHint} />
	</div>;
};
