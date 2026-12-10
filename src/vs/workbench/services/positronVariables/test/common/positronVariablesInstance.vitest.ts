/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ensureNoLeakedDisposables } from '../../../../../test/vitest/vitestUtils.js';
import { ILanguageRuntimeMetadata, LanguageRuntimeSessionMode, RuntimeState } from '../../../languageRuntime/common/languageRuntimeService.js';
import { Variable, VariableKind, VariableLoadState } from '../../../languageRuntime/common/positronVariablesComm.js';
import { TestRuntimeClientInstance } from '../../../languageRuntime/test/common/testRuntimeClientInstance.js';
import { RuntimeClientType } from '../../../runtimeSession/common/runtimeSessionService.js';
import { TestLanguageRuntimeSession } from '../../../runtimeSession/test/common/testLanguageRuntimeSession.js';
import { isVariableItem, VariableEntry } from '../../common/interfaces/positronVariablesInstance.js';
import { PositronVariablesInstance } from '../../common/positronVariablesInstance.js';

function variable(name: string, loadState?: VariableLoadState): Variable {
	return {
		access_key: name, display_name: name, display_value: '1', display_type: 'numeric', type_info: '',
		size: 8, kind: VariableKind.Number, length: 1, has_children: false, has_viewer: false,
		is_truncated: false, updated_time: 0, load_state: loadState,
	};
}

describe('PositronVariablesInstance', () => {
	const disposables = ensureNoLeakedDisposables();

	async function readyInstance() {
		const session = disposables.add(new TestLanguageRuntimeSession({
			sessionId: 's', createdTimestamp: 0, sessionMode: LanguageRuntimeSessionMode.Console,
			notebookUri: undefined, startReason: 'test', owner: 'user',
		}, stubInterface<ILanguageRuntimeMetadata>({ runtimeName: 'R' })));
		session.setRuntimeState(RuntimeState.Ready);
		const instance = disposables.add(new PositronVariablesInstance(
			session,
			new NullLogService(),
			stubInterface<INotificationService>({}),
			stubInterface<IAccessibilityService>({ isMotionReduced: () => false }),
		));
		let entries: VariableEntry[] = [];
		disposables.add(instance.onDidChangeEntries(e => entries = e));
		const variablesClients = async () =>
			await session.listClients(RuntimeClientType.Variables) as TestRuntimeClientInstance[];
		await vi.waitFor(async () => expect(await variablesClients()).toHaveLength(1));
		(await variablesClients())[0].rpcHandler = async () => ({
			data: { result: { variables: [variable('x', VariableLoadState.Pending), variable('y')], length: 2, version: 1 } },
		});
		await instance.requestRefresh();
		const loadStates = () => entries.filter(isVariableItem).map(item => [item.displayName, item.loadState]);
		return { session, instance, variablesClients, loadStates };
	}

	it('shows the load state of each variable', async () => {
		const { loadStates } = await readyInstance();

		expect(loadStates()).toEqual([['x', VariableLoadState.Pending], ['y', undefined]]);
	});

	it('keeps its entries and drops its client while the session is suspended', async () => {
		const { session, instance, loadStates } = await readyInstance();

		session.setRuntimeState(RuntimeState.Suspended);

		expect({ client: instance.getClientInstance(), entries: loadStates() })
			.toEqual({ client: undefined, entries: [['x', VariableLoadState.Pending], ['y', undefined]] });
	});

	it('makes a new client when a suspended session is ready again', async () => {
		const { session, instance, variablesClients } = await readyInstance();

		session.setRuntimeState(RuntimeState.Suspended);
		instance.setRuntimeSession(session);
		session.setRuntimeState(RuntimeState.Ready);

		await vi.waitFor(async () => expect(await variablesClients()).toHaveLength(2));
		expect(instance.getClientInstance()).toBeDefined();
	});
});
