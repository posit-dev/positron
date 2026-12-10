/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IReactComponentContainer } from '../../../../../base/browser/positronReactRenderer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { ConnectionMetadata, IPositronConnectionInstance } from '../../../../services/positronConnections/common/interfaces/positronConnectionsInstance.js';
import { IPositronConnectionsService } from '../../../../services/positronConnections/common/interfaces/positronConnectionsService.js';
import { ListConnections } from '../../browser/components/listConnections.js';
import { PositronConnectionsContextProvider } from '../../browser/positronConnectionsContext.js';

function connection(name: string): IPositronConnectionInstance {
	return {
		id: name,
		active: true,
		metadata: new ConnectionMetadata({ name, language_id: 'python' }),
		onDidChangeEntries: Event.None,
		onDidChangeStatus: Event.None,
		refreshEntries: async () => { },
		getEntries: () => undefined,
		onToggleExpandEmitter: new Emitter<string>(),
	};
}

describe('ListConnections', () => {
	const connections: IPositronConnectionInstance[] = [];
	const onDidChangeConnections = new Emitter<IPositronConnectionInstance[]>();
	let afterNextRead: (() => void) | undefined;

	const ctx = createTestContainer()
		.withReactServices()
		.stub(IPositronConnectionsService, {
			onDidChangeConnections: onDidChangeConnections.event,
			getConnections: () => {
				const snapshot = [...connections];
				afterNextRead?.();
				afterNextRead = undefined;
				return snapshot;
			},
		})
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	const reactComponentContainer: IReactComponentContainer = {
		width: 400,
		height: 400,
		containerVisible: true,
		takeFocus: () => { },
		onFocused: Event.None,
		onSizeChanged: Event.None,
		onVisibilityChanged: Event.None,
		onSaveScrollPosition: Event.None,
		onRestoreScrollPosition: Event.None,
	};

	beforeEach(() => {
		connections.length = 0;
		afterNextRead = undefined;
	});

	it('lists a connection that is added before the list subscribes to changes', () => {
		afterNextRead = () => {
			connections.push(connection('chinook'));
			onDidChangeConnections.fire(connections);
		};

		rtl.render(
			<PositronConnectionsContextProvider reactComponentContainer={reactComponentContainer}>
				<ListConnections activeInstanceId={undefined} height={400} setActiveInstanceId={() => { }} width={400} />
			</PositronConnectionsContextProvider>
		);

		expect(screen.getByText('chinook')).toBeInTheDocument();
	});

	it('opens an active connection from its button', async () => {
		connections.push(connection('chinook'));
		const setActiveInstanceId = vi.fn();
		const user = userEvent.setup();

		rtl.render(
			<PositronConnectionsContextProvider reactComponentContainer={reactComponentContainer}>
				<ListConnections activeInstanceId={undefined} height={400} setActiveInstanceId={setActiveInstanceId} width={400} />
			</PositronConnectionsContextProvider>
		);
		await user.click(screen.getByRole('button', { name: 'Open chinook' }));

		expect(setActiveInstanceId).toHaveBeenCalledWith('chinook');
	});
});
