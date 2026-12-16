/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { act, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { IHoverManager } from '../../../../../platform/hover/browser/hoverManager.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { CustomContextMenuItem } from '../../../../browser/positronComponents/customContextMenu/customContextMenuItem.js';
import { CustomContextMenuSeparator } from '../../../../browser/positronComponents/customContextMenu/customContextMenuSeparator.js';
import { RuntimeDataConnectionDriver } from '../../../../services/positronConnections/browser/runtimeDataConnectionDriver.js';
import { R_ICON_BASE64 } from '../../../../services/positronDataConnections/common/languageIcons.js';
import { IDataConnectionInstance } from '../../../../services/positronDataConnections/common/interfaces/dataConnectionInstance.js';
import { IDataConnectionDriver, IDataConnectionProfile } from '../../../../services/positronDataConnections/common/interfaces/dataConnectionDriver.js';
import { IDataConnectionsDriverManager } from '../../../../services/positronDataConnections/common/interfaces/dataConnectionsDriverManager.js';
import { IPositronDataConnectionsService } from '../../../../services/positronDataConnections/common/interfaces/positronDataConnectionsService.js';
import { DataConnectionEntryRow } from '../../browser/components/dataConnectionEntryRow.js';

// showCustomContextMenu renders a modal popup into the workbench DOM, which isn't what these tests
// are about -- the behavior under test is which entries the row decides to offer. Mocking the one
// module lets us read the entries straight off the call.
const { showCustomContextMenu } = vi.hoisted(() => ({ showCustomContextMenu: vi.fn() }));
vi.mock('../../../../browser/positronComponents/customContextMenu/customContextMenu.js', () => ({
	showCustomContextMenu,
}));

// The edit dialog is opened through a modal renderer, and the dialog itself isn't what these tests
// are about. Mocking the renderer lets us read the profile the row handed the dialog straight off
// the render call.
const { modalRender } = vi.hoisted(() => ({ modalRender: vi.fn() }));
vi.mock('../../../../../base/browser/positronModalReactRenderer.js', () => ({
	PositronModalReactRenderer: class {
		render = modalRender;
		dispose = vi.fn();
	},
}));

// The Hide confirmation is a dialog of its own, with its own tests. Mocking it lets these tests
// read what the row asked it to show and answer it directly.
const { showHideDataConnectionConfirmation } = vi.hoisted(() => ({ showHideDataConnectionConfirmation: vi.fn() }));
vi.mock('../../browser/dialogs/hideDataConnectionConfirmation.js', () => ({
	showHideDataConnectionConfirmation,
}));

const profile: IDataConnectionProfile = {
	id: 'conn-1',
	driverMetadata: {
		id: 'test-driver',
		name: 'Test Driver',
		iconSvg: '',
		supportedLanguageIds: [],
	},
	connectionName: 'My Connection',
	mechanismId: 'test-mechanism',
	parameterValues: {},
};

// A discovered profile: built from the machine's own configuration rather than saved by the user,
// so it carries the discovered flag and a summary of where it points instead of a saved identity.
const discoveredProfile: IDataConnectionProfile = {
	...profile,
	id: 'discovered-1',
	connectionName: 'Discovered Connection',
	description: 'localhost:5432/pagila',
	discovered: true,
};

// What saving the discovered profile turns it into -- the same connection, now the user's to edit.
const savedDiscoveredProfile: IDataConnectionProfile = {
	...discoveredProfile,
	id: 'saved-discovered-1',
	description: undefined,
	discovered: undefined,
};

// A connection an R session opened: discovered by the in-core runtime driver, already live in
// the session, and labelled with the session it belongs to.
const runtimeProfile: IDataConnectionProfile = {
	...profile,
	id: 'discovered:runtime-r:s1:c1',
	driverMetadata: { ...profile.driverMetadata, id: 'runtime-r', name: 'R Session' },
	connectionName: 'mtcars.sqlite',
	mechanismId: 'live',
	description: 'R 4.5.1 \u00B7 localhost',
	discovered: true,
};

// The badge's aria-label, which is also its tooltip; the visible text is just "Detected".
const DISCOVERED_LABEL = 'Detected from this computer\'s configuration. Save it to keep and edit it.';

// The row needs its driver to build a menu at all. This one supports no languages, so the menu
// leaves out the Connect With group and the entries under test stand alone.
const driver = stubInterface<IDataConnectionDriver>({
	id: 'test-driver',
	metadata: {
		id: 'test-driver',
		name: 'Test Driver',
		description: '',
		iconSvg: '',
		mechanisms: [{ id: 'test-mechanism', label: 'Test Mechanism', description: '', parameters: [] }],
		supportedLanguageIds: [],
	},
	getSupportedLanguageIds: async () => [],
});

describe('DataConnectionEntryRow', () => {
	// The driver the row finds. Most tests use the language-free driver above; a test that needs the
	// Connect With group swaps in its own, and each test starts from the default again.
	let rowDriver: IDataConnectionDriver = driver;
	beforeEach(() => {
		rowDriver = driver;
	});

	// Saving a discovered profile hands back the id of the ordinary profile it became, which the row
	// then looks up. Declared here so the tests can assert against the calls.
	const saveDiscoveredProfile = vi.fn((_id: string) => savedDiscoveredProfile.id);
	const hideDiscoveredProfile = vi.fn((_id: string) => { });
	const countOpenDataExplorers = vi.fn((_profileId: string) => 0);
	const notifyError = vi.fn();
	const getProfile = vi.fn((id: string) => id === savedDiscoveredProfile.id ? savedDiscoveredProfile : undefined);
	// The live connection the service reports for a profile. rightClickRow sets it to the instance
	// it renders the row with; a test can change it while the menu waits.
	let liveInstance: IDataConnectionInstance | undefined;
	const getInstanceForProfile = vi.fn((_profileId: string) => liveInstance);

	const ctx = createTestContainer()
		.withReactServices()
		.stub(IPositronDataConnectionsService, {
			driverManager: stubInterface<IDataConnectionsDriverManager>({ getDriver: () => rowDriver }),
			getProfile,
			getInstanceForProfile,
			saveDiscoveredProfile,
			hideDiscoveredProfile,
			countOpenDataExplorers,
		})
		.stub(INotificationService, { error: notifyError })
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	// The tree supplies these; the indicator tests don't exercise either.
	const onDisconnect = vi.fn();
	const onRefresh = vi.fn();
	const onMenuOpening = vi.fn((): IDisposable => ({ dispose: vi.fn() }));
	const hoverManager = stubInterface<IHoverManager>({ showHover: vi.fn(), hideHover: vi.fn() });

	/**
	 * Renders a row -- the saved profile, connected, unless told otherwise -- and right-clicks it.
	 * Returns the row's callbacks, the menu call, and the labels of the entries the row offered
	 * ('---' for a separator).
	 */
	async function rightClickRow({ connected = true, rowProfile = profile } = {}) {
		const instance = connected
			? stubInterface<IDataConnectionInstance>({ id: 'instance-1', profileId: rowProfile.id })
			: undefined;
		liveInstance = instance;
		const onDisconnectRow = vi.fn();

		rtl.render(
			<DataConnectionEntryRow
				entry={{ profile: rowProfile, instance }}
				hoverManager={hoverManager}
				onDisconnect={onDisconnectRow}
				onMenuOpening={onMenuOpening}
				onRefresh={onRefresh}
			/>
		);

		const user = userEvent.setup();
		// The row is a structural div with no role or label, so target its name instead -- pointer
		// events there bubble up to the row's handlers, which is what a real click does too.
		await user.pointer({ keys: '[MouseRight]', target: screen.getByText(rowProfile.connectionName, { exact: false }) });

		const call = showCustomContextMenu.mock.calls.at(-1)?.[0];
		const items: CustomContextMenuItem[] = call?.entries.filter(
			(entry: unknown) => entry instanceof CustomContextMenuItem
		);
		const labels = call?.entries.map((entry: unknown) =>
			entry instanceof CustomContextMenuSeparator ? '---' : (entry as CustomContextMenuItem).options.label
		);

		// Items are located by label rather than index, so a menu the row grows another entry in
		// doesn't move the one under test out from under the assertion.
		const itemByLabel = (label: string) => items.find(item => item.options.label === label);

		return { labels, itemByLabel, onDisconnectRow };
	}

	it('shows the connected indicator for a profile with a live connection', () => {
		const instance = stubInterface<IDataConnectionInstance>({ id: 'instance-1', profileId: profile.id });

		rtl.render(<DataConnectionEntryRow entry={{ profile, instance }} hoverManager={hoverManager} onDisconnect={onDisconnect} onMenuOpening={onMenuOpening} onRefresh={onRefresh} />);

		// The indicator is a bare dot, so its accessible name is the only thing to query it by.
		expect(screen.getByRole('img', { name: 'Connected' })).toBeInTheDocument();
	});

	it('shows no connected indicator for a saved profile that is not connected', () => {
		rtl.render(<DataConnectionEntryRow entry={{ profile }} hoverManager={hoverManager} onDisconnect={onDisconnect} onMenuOpening={onMenuOpening} onRefresh={onRefresh} />);

		expect(screen.queryByRole('img', { name: 'Connected' })).not.toBeInTheDocument();
		expect(screen.getByText('My Connection', { exact: false })).toBeInTheDocument();
	});

	it('shows the driver\'s logo, named for the driver, when it has one', () => {
		const withIcon = { ...profile, driverMetadata: { ...profile.driverMetadata, iconSvg: 'PHN2Zy8+' } };

		rtl.render(<DataConnectionEntryRow entry={{ profile: withIcon }} hoverManager={hoverManager} onDisconnect={onDisconnect} onMenuOpening={onMenuOpening} onRefresh={onRefresh} />);

		expect(screen.getByRole('img', { name: 'Test Driver' })).toHaveAttribute('src', 'data:image/svg+xml;base64,PHN2Zy8+');
	});

	it('shows a runtime session\'s logo as a base64 image', () => {
		// The real runtime driver, since its metadata is what a session row's profile is built from.
		const rDriver = new RuntimeDataConnectionDriver('r', () => { });
		const withIcon = { ...runtimeProfile, driverMetadata: { ...runtimeProfile.driverMetadata, iconSvg: rDriver.metadata.iconSvg } };
		rDriver.dispose();

		rtl.render(<DataConnectionEntryRow entry={{ profile: withIcon }} hoverManager={hoverManager} onDisconnect={onDisconnect} onMenuOpening={onMenuOpening} onRefresh={onRefresh} />);

		expect(screen.getByRole('img', { name: 'R Session' })).toHaveAttribute('src', `data:image/svg+xml;base64,${R_ICON_BASE64}`);
	});

	it('falls back to the database icon when neither profile nor driver has a logo', () => {
		rtl.render(<DataConnectionEntryRow entry={{ profile }} hoverManager={hoverManager} onDisconnect={onDisconnect} onMenuOpening={onMenuOpening} onRefresh={onRefresh} />);

		expect(screen.queryByRole('img', { name: 'Test Driver' })).not.toBeInTheDocument();
		expect(screen.getByTitle('Test Driver')).toBeInTheDocument();
	});

	it('badges a discovered profile as Detected', () => {
		rtl.render(<DataConnectionEntryRow entry={{ profile: discoveredProfile }} hoverManager={hoverManager} onDisconnect={onDisconnect} onMenuOpening={onMenuOpening} onRefresh={onRefresh} />);

		// The badge has no role, so its aria-label -- which explains why the row is there, where the
		// visible word alone would not -- is what there is to query it by.
		expect(screen.getByLabelText(DISCOVERED_LABEL)).toHaveTextContent('Detected');
	});

	it('shows no Detected badge for a saved profile', () => {
		rtl.render(<DataConnectionEntryRow entry={{ profile }} hoverManager={hoverManager} onDisconnect={onDisconnect} onMenuOpening={onMenuOpening} onRefresh={onRefresh} />);

		expect(screen.queryByLabelText(DISCOVERED_LABEL)).not.toBeInTheDocument();
	});

	// The row is the session's connection object: it cannot be edited, saved, removed, or opened
	// from other languages, and it is gone once it disconnects.
	it('runtime row offers only Refresh and Disconnect', async () => {
		const { labels } = await rightClickRow({ rowProfile: runtimeProfile });

		expect(labels).toEqual(['Refresh', '---', 'Disconnect']);
	});

	it('runtime row shows no Detected badge', () => {
		const instance = stubInterface<IDataConnectionInstance>({ id: 'instance-1', profileId: runtimeProfile.id });

		rtl.render(<DataConnectionEntryRow entry={{ profile: runtimeProfile, instance }} hoverManager={hoverManager} onDisconnect={onDisconnect} onMenuOpening={onMenuOpening} onRefresh={onRefresh} />);

		expect(screen.queryByText('Detected')).not.toBeInTheDocument();
		expect(screen.queryByLabelText(DISCOVERED_LABEL)).not.toBeInTheDocument();
		// The session name and host still say which session the connection belongs to.
		expect(screen.getByText('R 4.5.1 \u00B7 localhost', { exact: false })).toBeInTheDocument();
	});

	it('hides the actions hover when a right-click opens the menu', async () => {
		await rightClickRow();

		expect(hoverManager.hideHover).toHaveBeenCalled();
	});

	it('hides the actions hover when the row unmounts under the pointer', async () => {
		const { unmount } = rtl.render(<DataConnectionEntryRow entry={{ profile }} hoverManager={hoverManager} onDisconnect={onDisconnect} onMenuOpening={onMenuOpening} onRefresh={onRefresh} />);
		const user = userEvent.setup();
		await user.hover(screen.getByRole('button', { name: 'Actions' }));
		expect(hoverManager.showHover).toHaveBeenCalled();

		unmount();

		expect(hoverManager.hideHover).toHaveBeenCalled();
	});

	it('offers Disconnect above Remove for a connected profile', async () => {
		const { labels } = await rightClickRow();

		expect(labels).toMatchInlineSnapshot(`
			[
			  "Refresh",
			  "---",
			  "Edit Connection",
			  "---",
			  "Disconnect",
			  "Remove",
			]
		`);
	});

	// Nothing to close on a saved-but-closed profile, so the item would be dead weight.
	it('offers no Disconnect for a profile that is not connected', async () => {
		const { labels } = await rightClickRow({ connected: false });

		expect(labels).toMatchInlineSnapshot(`
			[
			  "Refresh",
			  "---",
			  "Edit Connection",
			  "---",
			  "Remove",
			]
		`);
	});

	// A discovered connection comes from the machine's own configuration, so removing it would only
	// have it reappear on the next refresh. Saving keeps it and hiding stops showing it instead.
	it('offers Save Connection and Hide instead of Remove for a discovered profile', async () => {
		const { labels } = await rightClickRow({ connected: false, rowProfile: discoveredProfile });

		expect(labels).toMatchInlineSnapshot(`
			[
			  "Refresh",
			  "---",
			  "Edit Connection",
			  "---",
			  "Save Connection",
			  "Hide",
			]
		`);
	});

	it('offers Disconnect above Save Connection and Hide for a connected discovered profile', async () => {
		const { labels } = await rightClickRow({ rowProfile: discoveredProfile });

		expect(labels).toMatchInlineSnapshot(`
			[
			  "Refresh",
			  "---",
			  "Edit Connection",
			  "---",
			  "Disconnect",
			  "Save Connection",
			  "Hide",
			]
		`);
	});

	// Hiding is reversible from the Show Hidden Connections quick pick, so with no Data Explorers to
	// lose it asks nothing first.
	it('hides a discovered profile without a confirmation when no Data Explorers are open', async () => {
		const { itemByLabel } = await rightClickRow({ connected: false, rowProfile: discoveredProfile });

		itemByLabel('Hide')?.options.onSelected({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });

		expect({
			hiddenProfileIds: hideDiscoveredProfile.mock.calls.flat(),
			dialogsShown: showHideDataConnectionConfirmation.mock.calls.length,
		}).toMatchInlineSnapshot(`
			{
			  "dialogsShown": 0,
			  "hiddenProfileIds": [
			    "discovered-1",
			  ],
			}
		`);
	});

	// Show Hidden Connections brings the row back but not the grids that closed with it, so hiding
	// asks first when it would close any.
	it('confirms before hiding a discovered profile with open Data Explorers', async () => {
		countOpenDataExplorers.mockReturnValueOnce(2);
		let confirm: (confirmed: boolean) => void = () => { };
		showHideDataConnectionConfirmation.mockReturnValueOnce(new Promise<boolean>(resolve => confirm = resolve));
		const { itemByLabel } = await rightClickRow({ rowProfile: discoveredProfile });

		itemByLabel('Hide')?.options.onSelected({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });
		const [connectionName, openDataExplorerCount] = showHideDataConnectionConfirmation.mock.lastCall ?? [];
		const hiddenBeforeConfirm = hideDiscoveredProfile.mock.calls.length;
		confirm(true);
		await vi.waitFor(() => expect(hideDiscoveredProfile).toHaveBeenCalled());

		expect({
			dialog: { connectionName, openDataExplorerCount },
			hiddenBeforeConfirm,
			hiddenProfileIds: hideDiscoveredProfile.mock.calls.flat(),
		}).toMatchInlineSnapshot(`
			{
			  "dialog": {
			    "connectionName": "Discovered Connection",
			    "openDataExplorerCount": 2,
			  },
			  "hiddenBeforeConfirm": 0,
			  "hiddenProfileIds": [
			    "discovered-1",
			  ],
			}
		`);
	});

	it('reports a hide that fails', async () => {
		hideDiscoveredProfile.mockImplementationOnce(() => { throw new Error('storage is full'); });
		const { itemByLabel } = await rightClickRow({ connected: false, rowProfile: discoveredProfile });

		itemByLabel('Hide')?.options.onSelected({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });

		await vi.waitFor(() => expect(notifyError).toHaveBeenCalledWith(`Could not hide 'Discovered Connection': storage is full`));
	});

	it('does not hide a discovered profile when the confirmation is cancelled', async () => {
		countOpenDataExplorers.mockReturnValueOnce(1);
		showHideDataConnectionConfirmation.mockResolvedValueOnce(false);
		const { itemByLabel } = await rightClickRow({ rowProfile: discoveredProfile });

		itemByLabel('Hide')?.options.onSelected({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });
		await vi.waitFor(() => expect(showHideDataConnectionConfirmation).toHaveBeenCalled());
		// Wait a full task, so every microtask the row queues after the cancel has run, however many
		// awaits it takes, before checking that nothing was hidden.
		await new Promise(resolve => setTimeout(resolve, 0));

		expect(hideDiscoveredProfile).not.toHaveBeenCalled();
	});

	it('saves a discovered profile before opening the edit dialog on it', async () => {
		const { itemByLabel } = await rightClickRow({ connected: false, rowProfile: discoveredProfile });

		itemByLabel('Edit Connection')?.options.onSelected({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });

		// A discovery is rebuilt from the machine's configuration on every refresh, so an edit has
		// nowhere to be kept until it has been saved -- and the dialog has to open on the saved
		// profile that replaces the row, not on the discovered one.
		expect({
			savedProfileIds: saveDiscoveredProfile.mock.calls.flat(),
			dialogProfileId: modalRender.mock.lastCall?.[0].props.profile.id,
		}).toMatchInlineSnapshot(`
			{
			  "dialogProfileId": "saved-discovered-1",
			  "savedProfileIds": [
			    "discovered-1",
			  ],
			}
		`);
	});

	it('invokes the tree-supplied disconnect when Disconnect is selected', async () => {
		const { itemByLabel, onDisconnectRow } = await rightClickRow();

		itemByLabel('Disconnect')?.options.onSelected({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });

		// The tree owns what disconnecting means -- closing the connection's Data Explorers and
		// collapsing the row -- so the row's job is done once it has handed the request over.
		expect(onDisconnectRow).toHaveBeenCalledOnce();
	});

	// A driver can support a language for some of its connections only. The menu offers just the
	// languages this connection can generate code for, so no item leads to a dead end.
	it('offers Connect With only for the languages this connection supports', async () => {
		const getSupportedLanguageIds = vi.fn(async () => ['python']);
		rowDriver = stubInterface<IDataConnectionDriver>({
			id: 'test-driver',
			metadata: { ...driver.metadata, supportedLanguageIds: ['python', 'r', 'ggsql'] },
			getSupportedLanguageIds,
		});

		const { labels } = await rightClickRow({ connected: false, rowProfile: { ...profile, parameterValues: { account: 'a' } } });

		expect({ labels, calls: getSupportedLanguageIds.mock.calls }).toEqual({
			labels: ['Refresh', '---', 'Edit Connection', '---', 'Python', '---', 'Remove'],
			calls: [['test-mechanism', { account: 'a' }]],
		});
	});

	// The menu waits for the driver's answer. A second click while it waits replaces the first, so
	// the user gets one menu, not one per click.
	it('opens one menu when the row is clicked again while the languages load', async () => {
		const answers: ((languageIds: string[]) => void)[] = [];
		rowDriver = stubInterface<IDataConnectionDriver>({
			id: 'test-driver',
			metadata: { ...driver.metadata, supportedLanguageIds: ['python'] },
			getSupportedLanguageIds: () => new Promise<string[]>(resolve => answers.push(resolve)),
		});
		rtl.render(
			<DataConnectionEntryRow
				entry={{ profile, instance: undefined }}
				hoverManager={hoverManager}
				onDisconnect={onDisconnect}
				onMenuOpening={onMenuOpening}
				onRefresh={onRefresh}
			/>
		);
		const user = userEvent.setup();
		const target = screen.getByText(profile.connectionName, { exact: false });

		await user.pointer({ keys: '[MouseRight]', target });
		await user.pointer({ keys: '[MouseRight]', target });
		await act(async () => answers.forEach(answer => answer(['python'])));

		expect(showCustomContextMenu).toHaveBeenCalledOnce();
	});

	// The connection can close while the menu waits for the driver. The menu then reflects the
	// connection as it is when it opens, not as it was when the user clicked.
	it('offers no Disconnect for a connection that closed while the languages loaded', async () => {
		const answers: ((languageIds: string[]) => void)[] = [];
		rowDriver = stubInterface<IDataConnectionDriver>({
			id: 'test-driver',
			metadata: { ...driver.metadata },
			getSupportedLanguageIds: () => new Promise<string[]>(resolve => answers.push(resolve)),
		});
		liveInstance = stubInterface<IDataConnectionInstance>({ id: 'instance-1', profileId: profile.id });
		rtl.render(
			<DataConnectionEntryRow
				entry={{ profile, instance: liveInstance }}
				hoverManager={hoverManager}
				onDisconnect={onDisconnect}
				onMenuOpening={onMenuOpening}
				onRefresh={onRefresh}
			/>
		);
		const user = userEvent.setup();

		await user.pointer({ keys: '[MouseRight]', target: screen.getByText(profile.connectionName, { exact: false }) });
		liveInstance = undefined;
		await act(async () => answers.forEach(answer => answer([])));

		const entries = showCustomContextMenu.mock.calls.at(-1)?.[0].entries;
		const labels = entries.map((entry: unknown) =>
			entry instanceof CustomContextMenuSeparator ? '---' : (entry as CustomContextMenuItem).options.label);
		expect(labels).toEqual(['Refresh', '---', 'Edit Connection', '---', 'Remove']);
	});

	// The same holds across rows: a menu for a row the user has left must not open over the menu of
	// the row they went to.
	it('opens one menu when another row is clicked while the languages load', async () => {
		const answers: ((languageIds: string[]) => void)[] = [];
		rowDriver = stubInterface<IDataConnectionDriver>({
			id: 'test-driver',
			metadata: { ...driver.metadata, supportedLanguageIds: ['python'] },
			getSupportedLanguageIds: () => new Promise<string[]>(resolve => answers.push(resolve)),
		});
		const otherProfile = { ...profile, id: 'other-profile', connectionName: 'Other Connection' };
		rtl.render(
			<>
				{[profile, otherProfile].map(rowProfile => (
					<DataConnectionEntryRow
						key={rowProfile.id}
						entry={{ profile: rowProfile, instance: undefined }}
						hoverManager={hoverManager}
						onDisconnect={onDisconnect}
						onMenuOpening={onMenuOpening}
						onRefresh={onRefresh}
					/>
				))}
			</>
		);
		const user = userEvent.setup();
		const otherRow = screen.getByText(otherProfile.connectionName, { exact: false });

		await user.pointer({ keys: '[MouseRight]', target: screen.getByText(profile.connectionName, { exact: false }) });
		await user.pointer({ keys: '[MouseRight]', target: otherRow });
		await act(async () => answers.forEach(answer => answer(['python'])));

		expect(vi.mocked(showCustomContextMenu).mock.calls.map(([options]) => otherRow.contains(options.anchorElement) || options.anchorElement.contains(otherRow)))
			.toEqual([true]);
	});

	// Disconnect shares the bottom group with Remove but not its styling: giving up a connection
	// leaves the saved profile intact, so nothing about it is unrecoverable.
	it('marks Remove destructive but not Disconnect', async () => {
		const { itemByLabel } = await rightClickRow();

		expect({
			disconnect: itemByLabel('Disconnect')?.options.destructive,
			remove: itemByLabel('Remove')?.options.destructive,
		}).toMatchInlineSnapshot(`
			{
			  "disconnect": undefined,
			  "remove": true,
			}
		`);
	});
});
