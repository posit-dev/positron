/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../../base/common/objects.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { raceTimeout } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { DataConnectionsDriverManager } from './dataConnectionsDriverManager.js';
import { IEditorIdentifier } from '../../../common/editor.js';
import { IEditorService } from '../../editor/common/editorService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IDataConnectionInstance } from '../common/interfaces/dataConnectionInstance.js';
import { PositronDataExplorerUri } from '../../positronDataExplorer/common/positronDataExplorerUri.js';
import { IViewsService } from '../../views/common/viewsService.js';
import { IDataConnectionNodeOpener, IDataConnectionRevealOptions, IDataConnectionNodeRevealRequest, IDataConnectionRevealRequest, IDataConnectionShowTreeOptions, IPositronDataConnectionsService, POSITRON_DATA_CONNECTIONS_OPEN_PAGE_COMMAND_ID, POSITRON_DATA_CONNECTIONS_PAGE_TYPE_ID, POSITRON_DATA_CONNECTIONS_VIEW_ID } from '../common/interfaces/positronDataConnectionsService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { isNewUIEnabled } from '../../positronNewUI/common/newUIStartup.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { closeDataConnectionHandle, DataConnectionParameterValues, IDataConnectionDriver, IDataConnectionHandle, IDataConnectionProfile, isSecretParameter, resolveDataConnectionMechanism } from '../common/interfaces/dataConnectionDriver.js';
import { IDataConnectionsDriverManager } from '../common/interfaces/dataConnectionsDriverManager.js';
import { isRuntimeDataConnectionDriverId } from '../../positronConnections/common/runtimeDataConnections.js';

// Storage key prefix for persisted data connection profiles. Each data connection profile gets
// its own key (`{prefix}{profileId}`) so updates rewrite only the changed profile, not the whole
// list.
const PROFILE_STORAGE_KEY_PREFIX = 'positron.dataConnections.profile.';

// Builds the storage key for a given data connection profile id.
const profileStorageKey = (profileId: string) =>
	`${PROFILE_STORAGE_KEY_PREFIX}${profileId}`;

// Builds the secret storage key for a given data connection secret profile/parameter pair.
const secretKey = (profileId: string, parameterId: string) =>
	`positron.dataConnections.secret.${profileId}.${parameterId}`;

/**
 * Builds the id of the ephemeral profile for a connection a driver discovered. Ids are namespaced
 * by driver, so two drivers reporting a connection of the same id do not collide.
 * @param driverId The id of the driver that discovered the connection.
 * @param connectionId The id the driver gave the discovered connection.
 */
export function discoveredProfileId(driverId: string, connectionId: string): string {
	return `discovered:${driverId}:${connectionId}`;
}

// The storage scopes data connection profiles are persisted in.
type ProfileStorageScope = StorageScope.PROFILE | StorageScope.WORKSPACE;

// The storage scope a data connection profile is persisted in: the workspace's for a
// workspace-scoped profile, the user profile's for a global one.
const profileStorageScope = (profile: IDataConnectionProfile): ProfileStorageScope =>
	profile.scope === 'workspace' ? StorageScope.WORKSPACE : StorageScope.PROFILE;

// The storage scope a data connection profile is not persisted in.
const otherStorageScope = (storageScope: ProfileStorageScope): ProfileStorageScope =>
	storageScope === StorageScope.PROFILE ? StorageScope.WORKSPACE : StorageScope.PROFILE;

// Marks the one-time read-only correction applied to DuckDB profiles saved before the driver's
// Read Only parameter defaulted to true. See _migrateDuckDBProfilesToReadOnly.
const DUCKDB_READ_ONLY_MIGRATION_KEY = 'positron.dataConnections.duckdbReadOnlyMigration';

// The DuckDB driver and its Read Only parameter, named here only for that one-time correction.
// Nothing else in this service is driver-specific; keep it that way.
const DUCKDB_DRIVER_ID = 'positron-data-driver-duckdb';
const READ_ONLY_PARAMETER_ID = 'readOnly';

// Storage key for the ids of the discovered connections the user has hidden, a JSON array of full
// discovered ids. Stored with the user's profile, so the choice follows them across workspaces.
const HIDDEN_DISCOVERIES_STORAGE_KEY = 'positron.dataConnections.hiddenDiscoveries';

// How long openNodeInDataExplorer waits for the pane's tree when there is none yet. A pane opened
// just now builds its tree as it renders, which takes a moment; one that doesn't render in this time
// isn't going to, and the request isn't left behind for whenever it might.
const NODE_OPENER_WAIT_MS = 5_000;

// Persisted form of a data connection profile, with secrets split out to secret storage and the
// list of secret parameter ids for lookup and cleanup purposes. This is the shape stored in
// IStorageService; the in-memory IDataConnectionProfile shape never contains secret values.
interface IPersistedDataConnectionProfile {
	profile: IDataConnectionProfile;
	secretParameterIds: string[];

	// Set on every profile this build writes, whether or not it was saved from a discovery: its
	// provenance is known either way, since saveDiscoveredProfile records `discoveredFromId` and a
	// hand-configured profile genuinely has none. Absent only on profiles persisted before
	// `discoveredFromId` existed, which is what makes them candidates for the one-time backfill in
	// _backfillDiscoveredFromIds.
	provenanceChecked?: true;
}

/**
 * Service that manages data connection drivers and active data connection instances. Drivers are
 * registered by extensions via the ext host RPC pipeline; the UI consumes this service to list
 * drivers, connect, browse schema trees, and so on.
 */
export class PositronDataConnectionsService extends Disposable implements IPositronDataConnectionsService {
	//#region Private Properties

	// Data connection profiles.
	private readonly _profiles: IDataConnectionProfile[] = [];

	// Ids of profiles persisted before `discoveredFromId` existed, so nothing records which
	// discovery (if any) they were saved from. Seeded from storage by _loadProfiles and emptied as
	// _backfillDiscoveredFromIds links them or the user saves over them.
	private readonly _profilesPredatingProvenance = new Set<string>();

	// Data connection instances.
	private readonly _instances: IDataConnectionInstance[] = [];

	// Connects still in flight, keyed by profile id, so that a second connect for the same profile
	// waits on the first rather than opening a second driver connection. Each entry is removed when
	// its connect settles, so a failed connect can be tried again.
	private readonly _pendingConnects = new Map<string, Promise<IDataConnectionInstance>>();

	// Dataset ids that previews opened in the Data Explorer, keyed by the profile whose connection
	// they were previewed from. Recorded by previewNode and dropped when the profile disconnects.
	// A recorded id outlives its editor -- the user can close the tab at any time -- so this is a
	// record of what was opened, not of what is still open; countOpenDataExplorers resolves the
	// difference against the editor service.
	private readonly _previewedDatasetIds = new Map<string, Set<string>>();

	// Profiles whose connection should close as soon as their last Data Explorer does. Populated by
	// disconnectWhenUnused, drained when an editor closes and leaves the profile with none open, and
	// cleared when the connection is wanted again or closes by another route.
	private readonly _disconnectWhenUnused = new Set<string>();

	// Fires when data connection profiles change.
	private readonly _onDidChangeProfilesEmitter = this._register(new Emitter<IDataConnectionProfile[]>());

	// Fires when data connection instances change.
	private readonly _onDidChangeInstancesEmitter = this._register(new Emitter<IDataConnectionInstance[]>());

	// Fires when a connection should be shown in the Data Connections pane.
	private readonly _onDidRequestRevealConnectionEmitter = this._register(new Emitter<void>());

	// Fires with a profile id when the pane should re-fetch what it has loaded for that connection.
	private readonly _onDidRequestRefreshEmitter = this._register(new Emitter<string>());

	// The profile the pane has been asked to show and has not shown yet. Held because the pane's
	// tree is built as the pane renders, so a request made while the pane was still opening has no
	// tree to hear it; the tree takes this when it is built. Cleared by takePendingRevealConnection.
	private _pendingRevealConnection?: IDataConnectionRevealRequest;

	// The trees that open nodes in the Data Explorer by their path, oldest first. The last one
	// handles reveals: the Data Connections page's tree while the page is open, since it mounts after
	// the side bar view's, and the side bar view's again once the page closes.
	private readonly _nodeOpeners: IDataConnectionNodeOpener[] = [];

	// Fires when a tree registers as the node opener.
	private readonly _onDidRegisterNodeOpenerEmitter = this._register(new Emitter<void>());

	// Fires when a tree registers as a node opener or unregisters.
	private readonly _onDidChangeNodeOpenersEmitter = this._register(new Emitter<void>());

	// Ephemeral profiles for the connections drivers report as already configured on this machine.
	// Rebuilt whenever the registered drivers change and never persisted; see
	// _refreshDiscoveredProfiles.
	private _discoveredProfiles: IDataConnectionProfile[] = [];

	// Ids of the discovered connections the user has hidden. Kept even when the discovery is gone,
	// so one that comes back stays hidden. Persisted under HIDDEN_DISCOVERIES_STORAGE_KEY.
	private _hiddenDiscoveryIds = new Set<string>();

	// Incremented on every _refreshDiscoveredProfiles call, so a refresh that finishes after a
	// newer one started discards its results rather than overwriting the newer ones.
	private _discoveryGeneration = 0;

	// The secret parameter values of the discovered connections, keyed by discovered profile id.
	// The discovery-time analogue of secret storage: a driver's discoverConnections may report a
	// value its mechanism declares secret (e.g. a password embedded in a connection string), and
	// those never appear on the profiles the rest of the workbench sees. Held in memory only and
	// rebuilt alongside _discoveredProfiles; merged back by getProfileWithSecrets for connect(),
	// and re-attached by saveDiscoveredProfile so the save persists them into secret storage.
	private _discoveredSecretValues = new Map<string, DataConnectionParameterValues>();

	// Fires when the discovered data connections change.
	private readonly _onDidChangeDiscoveredProfilesEmitter = this._register(new Emitter<IDataConnectionProfile[]>());

	// Fires when something has asked for a row of a connection's tree to be revealed.
	private readonly _onDidRequestRevealEmitter = this._register(new Emitter<IDataConnectionNodeRevealRequest>());

	// The reveal request the pane has not picked up yet. A reveal that had to open the view fires
	// before the pane is rendered and so before anything is subscribed, so the request waits here
	// for the pane to claim on mount. See takePendingReveal.
	private _pendingReveal: IDataConnectionNodeRevealRequest | undefined;

	//#endregion Private Properties

	//#region Constructor & Dispose

	/**
	 * Constructor.
	 * @param extensionService The extension service.
	 * @param _editorService The editor service (used to see which previews are still open).
	 * @param _logService The log service.
	 * @param _secretStorageService The secret storage service (secret parameter values).
	 * @param _storageService The storage service (profile metadata).
	 * @param _viewsService The views service (used to open the pane when revealing a row).
	 * @param _workspaceContextService The workspace context service (whether a workspace is open to
	 *   hold workspace-scoped profiles).
	 */
	constructor(
		@IExtensionService extensionService: IExtensionService,
		@ICommandService private readonly _commandService: ICommandService,
		@IEditorService private readonly _editorService: IEditorService,
		@ILogService private readonly _logService: ILogService,
		@ISecretStorageService private readonly _secretStorageService: ISecretStorageService,
		@IStorageService private readonly _storageService: IStorageService,
		@IViewsService private readonly _viewsService: IViewsService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
	) {
		// Call the base class constructor.
		super();

		// Create the data connection driver manager.
		this.driverManager = this._register(new DataConnectionsDriverManager(extensionService));

		// Load data connection profiles from storage. Secret values stay in secret storage and are
		// fetched on demand by getProfileWithSecrets.
		this._loadProfiles();
		this._hiddenDiscoveryIds = this._readHiddenDiscoveryIds();

		// Another window hiding or unhiding a discovery changes what this window lists. Events this
		// window caused are not external, and were already handled where they were made.
		this._register(this._storageService.onDidChangeValue(StorageScope.PROFILE, HIDDEN_DISCOVERIES_STORAGE_KEY, this._store)(e => {
			if (e.external) {
				this._onHiddenDiscoveriesChangedExternally();
			}
		}));

		// A closing editor may have been the last Data Explorer holding a connection open. The event
		// fires after the editor leaves its group, so the count below already reflects the close.
		this._register(this._editorService.onDidCloseEditor(() => this._disconnectUnusedProfiles()));

		// Discovery is a property of the registered drivers, so it is re-read whenever they change:
		// when a driver's extension activates, and when a driver re-registers because what it can
		// see changed (the ODBC driver does this when odbc.ini is edited). A driver that went away
		// takes its connections with it first.
		this._register(this.driverManager.onDidChangeDrivers(() => {
			this._disconnectUnregisteredDrivers();
			this._refreshDiscoveredProfiles();
		}));
		this._refreshDiscoveredProfiles();
	}

	//#endregion Constructor & Dispose

	//#region IPositronDataConnectionsService Implementation

	// Required by the DI system to make this interface structurally unique.
	declare readonly _serviceBrand: undefined;

	// Manages registered data connection drivers (register, remove, list, change events).
	readonly driverManager: IDataConnectionsDriverManager;

	// Fires when data connection profiles change.
	readonly onDidChangeProfiles: Event<IDataConnectionProfile[]> = this._onDidChangeProfilesEmitter.event;

	// Fires when data connection instances change.
	readonly onDidChangeInstances: Event<IDataConnectionInstance[]> = this._onDidChangeInstancesEmitter.event;

	// Fires when the discovered data connections change.
	readonly onDidChangeDiscoveredProfiles: Event<IDataConnectionProfile[]> = this._onDidChangeDiscoveredProfilesEmitter.event;

	// Fires when something has asked for a row of a connection's tree to be revealed.
	readonly onDidRequestReveal: Event<IDataConnectionNodeRevealRequest> = this._onDidRequestRevealEmitter.event;

	/**
	 * Asks the pane to reveal a row of a connection's tree, opening the view first.
	 *
	 * Refuses a profile with no live connection: walking to a row fetches each level from the
	 * driver, so revealing into a closed connection would open it, and a caller reaching in from
	 * outside the pane should not open a database as a side effect of a click.
	 * @param request The row to reveal.
	 */
	async revealNode(request: IDataConnectionNodeRevealRequest): Promise<void> {
		if (this.getInstanceForProfile(request.profileId) === undefined) {
			this._logService.warn(
				`[DataConnections] revealNode: profile ${request.profileId} has no live connection.`
			);
			return;
		}

		// Recorded before the view is opened, so a pane rendered by this very call finds the
		// request waiting rather than missing the event that fires after it.
		this._pendingReveal = request;
		await this.showTree();
		this._onDidRequestRevealEmitter.fire(request);
	}

	/**
	 * Takes the reveal request the pane has not handled yet, if any, clearing it.
	 */
	takePendingReveal(): IDataConnectionNodeRevealRequest | undefined {
		const pending = this._pendingReveal;
		this._pendingReveal = undefined;
		return pending;
	}

	// Fires when a connection should be shown in the Data Connections pane.
	readonly onDidRequestRevealConnection: Event<void> = this._onDidRequestRevealConnectionEmitter.event;

	// Fires with a profile id when the pane should re-fetch what it has loaded for that connection.
	readonly onDidRequestRefresh: Event<string> = this._onDidRequestRefreshEmitter.event;

	/**
	 * Asks the pane to re-fetch what it has loaded for a connection. See
	 * {@link IPositronDataConnectionsService.requestRefresh}.
	 * @param profileId The id of the profile whose contents changed.
	 */
	requestRefresh(profileId: string): void {
		this._onDidRequestRefreshEmitter.fire(profileId);
	}

	/**
	 * Asks the Data Connections pane to show a connection. See
	 * {@link IPositronDataConnectionsService.revealConnection}.
	 * @param profileId The id of the profile to show.
	 * @param options Where in the connection to go, and whether to open that node's details.
	 */
	revealConnection(profileId: string, options?: IDataConnectionRevealOptions): void {
		// The request is recorded, then announced: the announcement is only a nudge, and whoever
		// acts on it reads the profile from takePendingRevealConnection. That way a tree that is
		// still being built when this is called -- which hears nothing -- takes the same request on
		// the way up, and the request is cleared exactly once, by whichever of the two honors it.
		this._pendingRevealConnection = { profileId, ...options };
		this._onDidRequestRevealConnectionEmitter.fire();
	}

	/**
	 * Takes the outstanding reveal request, if there is one. See
	 * {@link IPositronDataConnectionsService.takePendingRevealConnection}.
	 * @returns The request, or undefined if no request is outstanding.
	 */
	takePendingRevealConnection(): IDataConnectionRevealRequest | undefined {
		const request = this._pendingRevealConnection;
		this._pendingRevealConnection = undefined;
		return request;
	}

	/**
	 * Registers the pane's tree as the opener of nodes by their path. See
	 * {@link IPositronDataConnectionsService.registerNodeOpener}.
	 * @param opener The opener.
	 * @returns A disposable that unregisters the opener.
	 */
	registerNodeOpener(opener: IDataConnectionNodeOpener): IDisposable {
		this._nodeOpeners.push(opener);
		this._onDidRegisterNodeOpenerEmitter.fire();
		this._onDidChangeNodeOpenersEmitter.fire();
		return toDisposable(() => {
			const index = this._nodeOpeners.lastIndexOf(opener);
			if (index !== -1) {
				this._nodeOpeners.splice(index, 1);
				this._onDidChangeNodeOpenersEmitter.fire();
			}
		});
	}

	/**
	 * Whether a tree is the one that handles reveals. See
	 * {@link IPositronDataConnectionsService.isActiveNodeOpener}.
	 * @param opener The tree asking.
	 */
	isActiveNodeOpener(opener: IDataConnectionNodeOpener): boolean {
		const active = this._activeNodeOpener;
		return active === undefined || active === opener;
	}

	// Fires when a tree registers as a node opener or unregisters.
	readonly onDidChangeNodeOpeners: Event<void> = this._onDidChangeNodeOpenersEmitter.event;

	/**
	 * Whether the pane's tree is there to open nodes by their path. See
	 * {@link IPositronDataConnectionsService.hasNodeOpener}.
	 */
	hasNodeOpener(): boolean {
		return this._activeNodeOpener !== undefined;
	}

	/**
	 * Shows the Data Connections tree. See {@link IPositronDataConnectionsService.showTree}.
	 * @param options Whether to move keyboard focus to the tree.
	 */
	async showTree(options?: IDataConnectionShowTreeOptions): Promise<void> {
		const focus = options?.focus ?? false;
		if (!isNewUIEnabled()) {
			await this._viewsService.openView(POSITRON_DATA_CONNECTIONS_VIEW_ID, focus);
			return;
		}

		// A page opened just now builds its tree as it renders, a moment after the command returns.
		// Until it registers, the side bar view's tree (when there is one) is still the active
		// opener, and would take the reveal the caller is about to request. So wait for the page's
		// tree, the way openNodeInDataExplorer waits for one.
		const pageWasOpen = this._editorService.editors.some(editor => editor.typeId === POSITRON_DATA_CONNECTIONS_PAGE_TYPE_ID);
		const registered = pageWasOpen ? undefined : Event.toPromise(this._onDidRegisterNodeOpenerEmitter.event);
		let pageShown = true;
		try {
			await this._commandService.executeCommand(POSITRON_DATA_CONNECTIONS_OPEN_PAGE_COMMAND_ID, { preserveFocus: !focus });
			if (registered) {
				await raceTimeout(registered, NODE_OPENER_WAIT_MS, () => pageShown = false);
			}
		} catch (e) {
			this._logService.error('Failed to open the Data Connections page', e);
			pageShown = false;
		} finally {
			registered?.cancel();
		}

		// When the page did not open, or its tree did not arrive in time, show the side bar view
		// instead, so the caller still has a tree to reveal into.
		if (!pageShown) {
			try {
				await this._viewsService.openView(POSITRON_DATA_CONNECTIONS_VIEW_ID, focus);
			} catch (e) {
				this._logService.error('Failed to open the Data Connections view', e);
			}
		}
	}

	/**
	 * The tree that handles reveals and opens nodes: the most recently registered one still there.
	 */
	private get _activeNodeOpener(): IDataConnectionNodeOpener | undefined {
		return this._nodeOpeners[this._nodeOpeners.length - 1];
	}

	/**
	 * Opens the node at a path below a connection in the Data Explorer, through the pane's tree. See
	 * {@link IPositronDataConnectionsService.openNodeInDataExplorer}.
	 * @param profileId The id of the connection's profile.
	 * @param nodePath The reload key of each row on the way down from the connection to the node.
	 * @param name The node's name, for reporting a failure.
	 * @returns Whether a tree was there to open the node.
	 */
	async openNodeInDataExplorer(profileId: string, nodePath: readonly string[], name: string): Promise<boolean> {
		if (this._activeNodeOpener === undefined) {
			const registered = Event.toPromise(this._onDidRegisterNodeOpenerEmitter.event);
			await raceTimeout(registered, NODE_OPENER_WAIT_MS, () => registered.cancel());
		}
		const opener = this._activeNodeOpener;
		if (opener === undefined) {
			return false;
		}
		await opener.openInDataExplorer(profileId, nodePath, name);
		return true;
	}

	/**
	 * Gets the connections drivers report as already configured on this machine, as ephemeral
	 * profiles. Discoveries the user has already saved are filtered out here rather than at refresh
	 * time, so saving or removing a profile takes effect without waiting for a re-discovery.
	 */
	getDiscoveredProfiles(): readonly IDataConnectionProfile[] {
		return this._unsavedDiscoveries().filter(discovered => !this._hiddenDiscoveryIds.has(discovered.id));
	}

	/**
	 * Hides a discovered connection. See {@link IPositronDataConnectionsService.hideDiscoveredProfile}.
	 * @param id The discovered profile id.
	 */
	hideDiscoveredProfile(id: string): void {
		// Only a discovery that is listed can be hidden: one a saved profile stands in for has no row,
		// and hiding it would store an id the Show Hidden Connections pick never offers back.
		if (this._hiddenDiscoveryIds.has(id) || !this._isUnsavedDiscovery(id)) {
			return;
		}
		this._hiddenDiscoveryIds.add(id);
		this._storeHiddenDiscoveryIds();

		// Like removeProfile, the row going away leaves the connection unreachable, so close it.
		void this.disconnect(id);
		this._onDidChangeDiscoveredProfilesEmitter.fire([...this.getDiscoveredProfiles()]);
	}

	/**
	 * Gets the hidden discoveries that would otherwise be listed.
	 */
	getHiddenDiscoveredProfiles(): readonly IDataConnectionProfile[] {
		return this._unsavedDiscoveries().filter(discovered => this._hiddenDiscoveryIds.has(discovered.id));
	}

	/**
	 * Stops hiding discovered connections. See
	 * {@link IPositronDataConnectionsService.unhideDiscoveredProfiles}.
	 * @param ids The discovered profile ids to show again.
	 */
	unhideDiscoveredProfiles(ids: readonly string[]): void {
		const hidden = ids.filter(id => this._hiddenDiscoveryIds.has(id));
		if (hidden.length === 0) {
			return;
		}
		for (const id of hidden) {
			this._hiddenDiscoveryIds.delete(id);
		}
		this._storeHiddenDiscoveryIds();
		this._onDidChangeDiscoveredProfilesEmitter.fire([...this.getDiscoveredProfiles()]);
	}

	/**
	 * Saves a discovered connection as an ordinary profile. The saved profile gets a fresh id: the
	 * discovered id is scoped to the driver's discovery namespace, and reusing it would tie the
	 * saved profile's identity to a discovery that may later disappear. The discovered id is instead
	 * recorded as `discoveredFromId`, which is what stops the discovery being reported alongside the
	 * profile now saved from it.
	 * @param id The discovered profile id.
	 */
	saveDiscoveredProfile(id: string): string | undefined {
		const discovered = this._discoveredProfiles.find(_ => _.id === id);
		if (!discovered) {
			return undefined;
		}

		// Drop `discovered` and `description`: from here on this is an ordinary saved profile, and
		// leaving the marker on would keep the pane treating it as ephemeral.
		const { discovered: _discovered, description: _description, ...rest } = discovered;
		const profile: IDataConnectionProfile = {
			...rest,
			id: generateUuid(),
			createdAt: Date.now(),
			// Remember which discovery this came from, so getDiscoveredProfiles suppresses that one
			// row and only that one.
			discoveredFromId: id,
			// Re-attach any secret values discovery split out, so addUpdateProfile routes them
			// into secret storage like any other saved secret.
			parameterValues: { ...rest.parameterValues, ...this._discoveredSecretValues.get(id) },
		};

		this.addUpdateProfile(profile);

		// A saved discovery is no longer hidden. Leaving its id in the set would hide the row again
		// if the saved profile were later removed.
		if (this._hiddenDiscoveryIds.delete(id)) {
			this._storeHiddenDiscoveryIds();
		}

		// The discovery is now shadowed by the saved profile, so the pane needs to drop its row.
		this._onDidChangeDiscoveredProfilesEmitter.fire([...this.getDiscoveredProfiles()]);

		return profile.id;
	}

	/**
	 * Adds or updates a data connection profile.
	 * @param profile The data connection profile to add or update.
	 */
	addUpdateProfile(profile: IDataConnectionProfile): void {
		// Whether the edit changes the values a live connection was opened with. Read before
		// sanitizing, because sanitizing writes any submitted secret to secret storage and so erases
		// the difference between an unchanged secret and a freshly typed one.
		const index = this._profiles.findIndex(_ => _.id === profile.id);
		const parameterValuesChanged = index >= 0 && this._parameterValuesChanged(this._profiles[index], profile);

		// Spell the scope out, so an absent scope (a profile saved from a discovery, say) reads as
		// 'global' in memory just as it does when loaded. A workspace-scoped profile needs a workspace
		// to belong to; in a window with no folder open there is none, so it is saved as global.
		profile = { ...profile, scope: profile.scope === 'workspace' && this._canScopeToWorkspace() ? 'workspace' : 'global' };

		// Sanitize the data connection profile by splitting out secret parameter values into
		// secret storage.
		const sanitizedProfile = this._splitAndPersistSecrets(profile);

		// Replace or add the sanitized data connection profile in memory.
		if (index >= 0) {
			this._profiles[index] = sanitizedProfile.profile;
		} else {
			this._profiles.push(sanitizedProfile.profile);
		}

		// Persist the sanitized data connection profile under its own storage key. Anything written
		// here has known provenance -- saveDiscoveredProfile has set `discoveredFromId`, or the user
		// configured this profile themselves and there is none -- so it is never a backfill
		// candidate again, whatever it was before this save.
		this._profilesPredatingProvenance.delete(sanitizedProfile.profile.id);
		this._storageService.store(
			profileStorageKey(sanitizedProfile.profile.id),
			JSON.stringify({ ...sanitizedProfile, provenanceChecked: true } satisfies IPersistedDataConnectionProfile),
			profileStorageScope(sanitizedProfile.profile),
			StorageTarget.USER,
		);

		// If the edit moved the profile between global and workspace scope, remove the copy left in
		// the other storage. Its secrets are keyed by profile id alone, so they stay where they are.
		this._storageService.remove(profileStorageKey(sanitizedProfile.profile.id), otherStorageScope(profileStorageScope(sanitizedProfile.profile)));

		// Log the addition or update.
		this._logService.trace(`[DataConnections] Added or updated profile: ${sanitizedProfile.profile.id}`);

		// A live connection was opened from the old parameter values, so it no longer represents the
		// profile: it is still pointed at the old database file, or -- for a DuckDB connection whose
		// Read Only value changed -- still holds the file lock the new values were chosen to avoid.
		// Close it and let the user reconnect. Fire-and-forget, as elsewhere: callers of
		// addUpdateProfile shouldn't block on the round trip that closes the channel.
		if (parameterValuesChanged) {
			void this.disconnect(sanitizedProfile.profile.id);
		}

		// Raise the onDidChangeProfiles event.
		this._onDidChangeProfilesEmitter.fire([...this._profiles]);
	}

	/**
	 * Whether saving the given profile would close its live connection: true when a connection is
	 * open and the edit changes a value it was opened with. {@link addUpdateProfile} applies the same
	 * test, so a caller can use this to warn the user before a save takes their Data Explorers down
	 * with the connection.
	 * @param profile The edited data connection profile, as it would be passed to addUpdateProfile.
	 */
	wouldCloseConnection(profile: IDataConnectionProfile): boolean {
		if (this.getInstanceForProfile(profile.id) === undefined) {
			return false;
		}
		const existing = this._profiles.find(_ => _.id === profile.id);
		return existing !== undefined && this._parameterValuesChanged(existing, profile);
	}

	/**
	 * Gets all saved data connection profiles.
	 * @returns The data connection profiles array.
	 */
	getProfiles(): readonly IDataConnectionProfile[] {
		return [...this._profiles];
	}

	/**
	 * Gets the full connection catalog: the saved profiles first, then the connections drivers
	 * discovered on this machine. See {@link IPositronDataConnectionsService.getAllProfiles}.
	 */
	getAllProfiles(): readonly IDataConnectionProfile[] {
		return [...this._profiles, ...this.getDiscoveredProfiles()];
	}

	/**
	 * Gets a data connection profile by id. The returned profile's parameterValues never contains
	 * secret parameter values; use {@link getProfileWithSecrets} when those values are required.
	 * @param id The data connection profile id.
	 * @returns The matching data connection profile, or undefined if not found.
	 */
	getProfile(id: string): IDataConnectionProfile | undefined {
		// Discovered profiles are addressable by id too, so a caller holding an id from the pane can
		// resolve it without caring whether the row it came from was saved or discovered. A hidden
		// one is not: it has no row, so every by-id caller treats it as not found.
		return this._profiles.find(p => p.id === id) ?? this._findVisibleDiscovery(id);
	}

	/**
	 * Gets a data connection profile by id with its secret parameter values pulled from secret
	 * storage. Callers should use it for an immediate operation and drop the reference right
	 * afterward, not retain it.
	 * @param id The data connection profile id.
	 * @returns The matching data connection profile, or undefined if not found.
	 */
	async getProfileWithSecrets(id: string): Promise<IDataConnectionProfile | undefined> {
		// Look up the data connection profile by id. If not found, return undefined.
		const profile = this._profiles.find(_ => _.id === id);
		if (!profile) {
			// A discovered profile has nothing in secret storage -- it was never saved. Any secret
			// values its driver reported were split out at discovery time and held in
			// _discoveredSecretValues; merge them back so the connect gets the values the driver
			// reported.
			const discovered = this._findVisibleDiscovery(id);
			if (!discovered) {
				return undefined;
			}
			const secretValues = this._discoveredSecretValues.get(id);
			return secretValues === undefined
				? discovered
				: { ...discovered, parameterValues: { ...discovered.parameterValues, ...secretValues } };
		}

		// The persisted data connection profile tells us which parameter ids are secrets for this
		// profile.
		const persistedProfile = this._readPersistedProfile(id);
		const secretParameterIds = persistedProfile?.secretParameterIds ?? [];

		// Build a fresh parameterValues object so we don't mutate the stored profile.
		const parameterValues: typeof profile.parameterValues = { ...profile.parameterValues };
		for (const secretParameterId of secretParameterIds) {
			try {
				const secretValue = await this._secretStorageService.get(secretKey(id, secretParameterId));
				if (secretValue !== undefined) {
					parameterValues[secretParameterId] = secretValue;
				}
			} catch (err) {
				this._logService.error(`[DataConnections] Failed to read secret for ${id}/${secretParameterId}: ${err}`);
			}
		}

		// Return a new profile object that includes the secret parameter values.
		return { ...profile, parameterValues };
	}

	/**
	 * Gets the parameter ids for which a secret value is stored on the given profile, without
	 * loading the values themselves.
	 * @param id The data connection profile id.
	 * @returns The list of parameter ids with stored secrets. Empty if the profile has no
	 * stored secrets (or no longer exists).
	 */
	getProfileSecretIds(id: string): readonly string[] {
		const persistedProfile = this._readPersistedProfile(id);
		if (persistedProfile) {
			return persistedProfile.secretParameterIds;
		}

		// A discovered profile has nothing persisted, but a driver may well have reported secret
		// values for it; _discoveredSecretValues is its secret storage. Report those ids too, so a
		// caller redacting a discovery's secrets is not told it has none.
		return Object.keys(this._discoveredSecretValues.get(id) ?? {});
	}

	/**
	 * Gets display-safe, redacted forms of stored secret parameter values. Resolves the profile
	 * (with its secret values pulled from secret storage) and the driver/mechanism once, then
	 * redacts every requested parameter from that single resolution -- redacting M secrets this way
	 * costs one profile/secret-storage fetch, not M. See
	 * {@link IPositronDataConnectionsService.getRedactedParameterValues}.
	 * @param id The data connection profile id.
	 * @param parameterIds The ids of the secret parameters to redact.
	 */
	async getRedactedParameterValues(id: string, parameterIds: readonly string[]): Promise<Record<string, string>> {
		const result: Record<string, string> = {};
		if (parameterIds.length === 0) {
			return result;
		}

		// Resolve the profile with its secret values pulled from secret storage.
		const profile = await this.getProfileWithSecrets(id);
		if (!profile) {
			return result;
		}

		// Resolve the driver, and the mechanism the connection was configured with (falling back for
		// profiles persisted before mechanisms existed).
		const driver = this.driverManager.getDriver(profile.driverMetadata.id);
		if (!driver) {
			return result;
		}
		const mechanism = resolveDataConnectionMechanism(driver.metadata, profile.mechanismId);
		if (!mechanism) {
			return result;
		}

		// Ask the driver to redact each value. The cleartext stays within the service/driver; only the
		// redacted string is returned to the caller.
		await Promise.all(parameterIds.map(async parameterId => {
			// Only string secret values can be redacted for display.
			const value = profile.parameterValues[parameterId];
			if (typeof value !== 'string') {
				return;
			}
			const redacted = await this._redactParameterValue(driver, mechanism.id, id, parameterId, value);
			if (redacted !== undefined) {
				result[parameterId] = redacted;
			}
		}));

		return result;
	}

	/**
	 * Gets the profile's full parameter values in display-safe form. Offers every parameter to the
	 * driver for redaction, not only the ones the mechanism declares secret: a credential can sit
	 * inside an ordinary `string` parameter -- an ODBC connection string embedding `PWD=` -- and
	 * only the driver knows its own formats well enough to find it. See
	 * {@link IPositronDataConnectionsService.getDisplayParameterValues}.
	 * @param profile The data connection profile.
	 */
	async getDisplayParameterValues(profile: IDataConnectionProfile): Promise<DataConnectionParameterValues> {
		const id = profile.id;

		// The profile's own values are secret-free already, saved or discovered, so this starts from
		// the answer that leaks nothing and improves on it below.
		const displayValues: DataConnectionParameterValues = { ...profile.parameterValues };

		// Without a driver and mechanism nothing can be redacted, and passing values through
		// unredacted is exactly what this method exists to avoid, so stop at the secret-free set.
		const driver = this.driverManager.getDriver(profile.driverMetadata.id);
		const mechanism = driver && resolveDataConnectionMechanism(driver.metadata, profile.mechanismId);
		if (!driver || !mechanism) {
			return displayValues;
		}

		// Resolve the profile once with its secrets, so the parameters held out of the profile can
		// be offered to the driver too -- a secret it can redact is more useful shown masked than
		// missing. A profile that has since left the catalog -- a discovery a refresh dropped -- has
		// no secrets to look up, so the passed profile stands in and its public values still render.
		const profileWithSecrets = await this.getProfileWithSecrets(id) ?? profile;
		const secretParameterIds = new Set(
			mechanism.parameters.filter(isSecretParameter).map(parameter => parameter.id));

		await Promise.all(Object.entries(profileWithSecrets.parameterValues).map(async ([parameterId, value]) => {
			// Only strings can be redacted. A secret that can't be is dropped, never passed through.
			const redacted = typeof value === 'string'
				? await this._redactParameterValue(driver, mechanism.id, id, parameterId, value)
				: undefined;
			if (redacted !== undefined) {
				displayValues[parameterId] = redacted;
			} else if (secretParameterIds.has(parameterId)) {
				delete displayValues[parameterId];
			}
		}));

		return displayValues;
	}

	/**
	 * Sets the user's preferred connection code variant for a profile and language, persisted
	 * across sessions. A no-op if the profile is not found. Does not fire onDidChangeProfiles: like
	 * the mechanism id backfill, this is metadata that does not affect how the profile is displayed
	 * in the connections list.
	 * @param profileId The data connection profile id.
	 * @param languageId The language id the variant applies to (e.g. 'python', 'r').
	 * @param variantId The id of the preferred variant.
	 */
	setPreferredCodeVariant(profileId: string, languageId: string, variantId: string): void {
		const profile = this._profiles.find(_ => _.id === profileId);
		if (!profile) {
			return;
		}

		profile.preferredCodeVariants = { ...profile.preferredCodeVariants, [languageId]: variantId };
		this._persistProfileMetadata(profile);

		this._logService.trace(`[DataConnections] Set preferred code variant for ${profileId}/${languageId}: ${variantId}`);
	}

	/**
	 * Removes a data connection profile.
	 * @param id The data connection profile id to remove.
	 */
	removeProfile(id: string): void {
		// Find the index of the data connection profile by ID.
		const index = this._profiles.findIndex(_ => _.id === id);
		if (index < 0) {
			return;
		}

		// Close the profile's connection and its Data Explorers. Removing the profile takes its row
		// out of the Data Connections panel, so a connection left open here would stay open and
		// unreachable for the rest of the session. Fire-and-forget: the removal shouldn't wait on the
		// round trips that close the editors and the channel.
		void this.disconnect(id);

		// Remove the data connection profile.
		this._profiles.splice(index, 1);

		// Drop persisted profile metadata and any associated secrets.
		this._removePersistedProfile(id);

		// Log the removal.
		this._logService.trace(`[DataConnections] Removed data connection profile: ${id}`);

		// Raise the onDidChangeProfiles event.
		this._onDidChangeProfilesEmitter.fire([...this._profiles]);
	}

	/**
	 * Opens a connection for the given profile. Looks up the driver, resolves the profile's
	 * secret parameter values, calls driver.connect(), and registers the resulting instance.
	 * If a live instance for this profile already exists, returns it without re-connecting; if a
	 * connect for it is still in flight, returns that connect's result rather than starting another.
	 */
	async connect(profileId: string): Promise<IDataConnectionInstance> {
		// A hidden discovery has no row to disconnect from, so opening one would leave a connection
		// the user cannot reach. Checked before the live-instance reuse below, which would otherwise
		// hand back a connection that hiding is still closing.
		if (this._isHiddenHere(profileId)) {
			throw new Error(`Data connection '${profileId}' is hidden`);
		}

		// If we already have a live instance for this profile, reuse it.
		const existing = this.getInstanceForProfile(profileId);
		if (existing) {
			return existing;
		}

		// Two callers can overlap before the first has registered its instance -- an extension opening
		// a connection while the user expands the same entry, say. Without this both would open a
		// driver connection, and the second would never be found again to be released.
		const pending = this._pendingConnects.get(profileId);
		if (pending) {
			return pending;
		}

		const connecting = this._connect(profileId);
		this._pendingConnects.set(profileId, connecting);
		try {
			return await connecting;
		} finally {
			this._pendingConnects.delete(profileId);
		}
	}

	/**
	 * Does the work of connect() for a profile with no live instance and no connect in flight.
	 */
	private async _connect(profileId: string): Promise<IDataConnectionInstance> {
		// Resolve the profile (with secrets pulled from secret storage).
		const profile = await this.getProfileWithSecrets(profileId);
		if (!profile) {
			throw new Error(`No data connection profile with id '${profileId}'`);
		}

		// Resolve the driver.
		const driver = this.driverManager.getDriver(profile.driverMetadata.id);
		if (!driver) {
			throw new Error(`No data connection driver registered for '${profile.driverMetadata.id}'`);
		}

		// Resolve the mechanism (falling back to the first for pre-mechanisms profiles). Opening a
		// profile that predates mechanisms is a good moment to persist the resolved id, so it is
		// healed lazily without an eager migration pass.
		const mechanism = resolveDataConnectionMechanism(driver.metadata, profile.mechanismId);
		if (mechanism && !profile.mechanismId) {
			this._backfillProfileMechanismId(profileId, mechanism.id);
		}

		// Open the connection. driver.connect throws on failure; let it propagate.
		const handle = await driver.connect(mechanism?.id ?? profile.mechanismId, profile.parameterValues);

		// Checked by id, not identity: a driver re-registered meanwhile still owns this live connection.
		if (!this.driverManager.getDriver(driver.id)) {
			if (isRuntimeDataConnectionDriverId(driver.id)) {
				// Only released, as in _dropRuntimeInstance: closing a runtime comm runs the user's
				// disconnect() in R or Python, which only an explicit Disconnect may do.
				this._logService.warn(`[DataConnections] Runtime driver ${driver.id} was removed while connecting profile ${profileId}; releasing the handle and leaving the comm open`);
				handle.release();
			} else {
				await closeDataConnectionHandle(handle, this._logService, `profile ${profileId} after its driver was removed`);
			}
			throw new Error(`Data connection driver '${driver.id}' was removed while connecting`);
		}

		// Hiding disconnects by profile, which found no instance while this connect was in flight.
		if (this._isHiddenHere(profileId)) {
			await closeDataConnectionHandle(handle, this._logService, `profile ${profileId} after it was hidden`);
			throw new Error(`Data connection '${profileId}' was hidden while connecting`);
		}

		// Build the live instance. Active starts true; an onDidChangeStatus emitter is wired so
		// future status changes can fan out to listeners (currently nothing fires it).
		const statusEmitter = this._register(new Emitter<boolean>());
		const instance: IDataConnectionInstance = {
			id: generateUuid(),
			profileId: profile.id,
			driverId: driver.id,
			driverName: driver.metadata.name,
			iconSvg: driver.metadata.iconSvg,
			connectionHandle: handle,
			active: true,
			onDidChangeStatus: statusEmitter.event,
		};

		this._instances.push(instance);
		this._logService.trace(`[DataConnections] Connected profile ${profile.id} -> instance ${instance.id}`);
		this._onDidChangeInstancesEmitter.fire([...this._instances]);

		return instance;
	}

	/**
	 * Closes the live connection for the given profile (if one exists), along with the Data Explorers
	 * previewed from it. Calls disconnect() on the underlying handle, releases ext host resources, and
	 * removes the instance.
	 */
	async disconnect(profileId: string): Promise<void> {
		const index = this._instances.findIndex(i => i.profileId === profileId);
		if (index < 0) {
			return;
		}

		const instance = this._instances[index];
		this._instances.splice(index, 1);

		// The Data Explorers previewed from the connection close with it, because their backends die
		// with it: a tab left open would show a grid that errors on the next scroll or filter rather
		// than any useful data. Read the list while the record below is still intact.
		const editors = this._openDataExplorers(profileId);

		// The connection is going away, so its previewed datasets are no longer meaningful: the
		// driver tears their backends down, and a later reconnect mints fresh dataset ids. Any
		// pending close is moot for the same reason, whichever route brought us here.
		this._previewedDatasetIds.delete(profileId);
		this._disconnectWhenUnused.delete(profileId);

		// Closing an editor fires onDidCloseEditor, which drains the pending closes and can land back
		// here for this same profile. The splice above is what makes that a no-op, so it has to happen
		// before this await. A failure to close is logged and teardown continues: the instance is
		// already out of _instances, so bailing out here would leak the handle and leave the entry row
		// showing a connection nothing can reach.
		if (editors.length > 0) {
			try {
				await this._editorService.closeEditors(editors);
			} catch (err) {
				this._logService.error(`[DataConnections] Failed to close Data Explorers for profile ${profileId}: ${err}`);
			}
		}

		await closeDataConnectionHandle(instance.connectionHandle, this._logService, `instance ${instance.id}`);

		this._logService.trace(`[DataConnections] Disconnected instance ${instance.id} (profile ${profileId})`);
		this._onDidChangeInstancesEmitter.fire([...this._instances]);
	}

	/**
	 * Previews a node in the Data Explorer, recording the dataset id the driver opened it under
	 * against the connection's profile.
	 */
	async previewNode(handle: IDataConnectionHandle, nodeHandle: number): Promise<string | undefined> {
		const datasetId = await handle.nodePreview(nodeHandle);
		if (datasetId === undefined) {
			return undefined;
		}

		// Attribute the dataset to the profile this handle belongs to. A handle with no live
		// instance (e.g. one already disconnected) has nothing to attribute it to; the preview
		// still happened, it just isn't tracked.
		const profileId = this._instances.find(i => i.connectionHandle === handle)?.profileId;
		if (profileId !== undefined) {
			const datasetIds = this._previewedDatasetIds.get(profileId);
			if (datasetIds) {
				datasetIds.add(datasetId);
			} else {
				this._previewedDatasetIds.set(profileId, new Set([datasetId]));
			}
		}

		return datasetId;
	}

	/**
	 * Gets how many Data Explorers are open on data previewed from the given profile's connection.
	 */
	countOpenDataExplorers(profileId: string): number {
		return this._openDataExplorers(profileId).length;
	}

	/**
	 * Gets the profile of the connection a dataset was previewed from.
	 */
	getProfileForDataset(datasetId: string): IDataConnectionProfile | undefined {
		for (const [profileId, datasetIds] of this._previewedDatasetIds) {
			if (datasetIds.has(datasetId)) {
				return this.getProfile(profileId);
			}
		}
		return undefined;
	}

	/**
	 * Closes the profile's connection as soon as nothing is using it. A runtime connection (one an
	 * R or Python session opened) is left open: it closes only on an explicit disconnect, since
	 * closing its comm runs the user's disconnect() in the session.
	 */
	disconnectWhenUnused(profileId: string): void {
		const instance = this.getInstanceForProfile(profileId);
		if (instance === undefined || isRuntimeDataConnectionDriverId(instance.driverId)) {
			return;
		}

		// Still in use: wait for the last Data Explorer to close. Otherwise close it now. Disconnect
		// is fire-and-forget either way -- callers shouldn't block on the round trip that closes the
		// channel.
		if (this.countOpenDataExplorers(profileId) > 0) {
			this._disconnectWhenUnused.add(profileId);
		} else {
			void this.disconnect(profileId);
		}
	}

	/**
	 * Cancels a pending disconnectWhenUnused for the profile.
	 */
	cancelDisconnectWhenUnused(profileId: string): void {
		this._disconnectWhenUnused.delete(profileId);
	}

	/**
	 * Gets all data connection instances.
	 */
	getInstances(): IDataConnectionInstance[] {
		return [...this._instances];
	}

	/**
	 * Gets a data connection instance by id.
	 */
	getInstance(id: string): IDataConnectionInstance | undefined {
		return this._instances.find(c => c.id === id);
	}

	/**
	 * Gets the live data connection instance for the given profile, or undefined if none exists.
	 */
	getInstanceForProfile(profileId: string): IDataConnectionInstance | undefined {
		return this._instances.find(i => i.profileId === profileId);
	}

	//#endregion IPositronDataConnectionsService Implementation

	//#region Private Methods

	/**
	 * Asks a driver for the redacted form of one parameter value. A driver that throws is treated
	 * as one that cannot redact this value: the caller then masks or drops it, so a broken driver
	 * cannot turn into a cleartext passthrough.
	 * @param driver The profile's registered driver.
	 * @param mechanismId The id of the mechanism the connection was configured with.
	 * @param profileId The data connection profile id, for logging.
	 * @param parameterId The id of the parameter to redact.
	 * @param value The cleartext parameter value.
	 */
	private async _redactParameterValue(
		driver: IDataConnectionDriver,
		mechanismId: string,
		profileId: string,
		parameterId: string,
		value: string,
	): Promise<string | undefined> {
		try {
			return await driver.redactParameterValue(mechanismId, parameterId, value);
		} catch (err) {
			this._logService.error(`[DataConnections] Failed to redact ${profileId}/${parameterId}: ${err}`);
			return undefined;
		}
	}

	/**
	 * Re-reads every registered driver's discovered connections and republishes them as ephemeral
	 * profiles.
	 *
	 * Discovery ids are namespaced by driver, so two drivers reporting a data source of the same
	 * name do not collide. Failures are logged and treated as "this driver found nothing": a driver
	 * whose discovery throws should not take the other drivers' discoveries down with it.
	 */
	private async _refreshDiscoveredProfiles(): Promise<void> {
		const generation = ++this._discoveryGeneration;
		const drivers = this.driverManager.getDrivers();
		const results = await Promise.all(drivers.map(async driver => {
			try {
				const discovered = await driver.discoverConnections();
				return discovered.map(connection => {
					// A discovery's parameterValues come straight from the driver and may include
					// values its mechanism declares secret (e.g. a password embedded in a
					// connection string). Split those out, the discovery-time analogue of
					// _splitAndPersistSecrets: the profile every consumer sees stays secret-free
					// -- the catalog and code commands render its parameterValues verbatim --
					// while getProfileWithSecrets merges the secret values back for connect().
					// A discovery's split-out secrets are still reported by getProfileSecretIds, so
					// the display-safe views redact them the same way a saved profile's are.
					const mechanism = resolveDataConnectionMechanism(driver.metadata, connection.mechanismId);
					const secretParameterIds = new Set(
						mechanism?.parameters.filter(isSecretParameter).map(parameter => parameter.id));
					const parameterValues: DataConnectionParameterValues = {};
					const secretValues: DataConnectionParameterValues = {};
					for (const [parameterId, value] of Object.entries(connection.parameterValues)) {
						(secretParameterIds.has(parameterId) ? secretValues : parameterValues)[parameterId] = value;
					}

					const profile: IDataConnectionProfile = {
						id: discoveredProfileId(driver.id, connection.id),
						driverMetadata: {
							id: driver.metadata.id,
							name: driver.metadata.name,
							iconSvg: driver.metadata.iconSvg,
							supportedLanguageIds: driver.metadata.supportedLanguageIds,
						},
						connectionName: connection.name,
						description: connection.description,
						mechanismId: connection.mechanismId,
						parameterValues,
						discovered: true,
					};
					return { profile, secretValues };
				});
			} catch (err) {
				this._logService.error(`[DataConnections] discoverConnections() threw for driver ${driver.id}: ${err}`);
				return [];
			}
		}));

		// A newer refresh started while this one awaited the drivers; its results are the current
		// ones.
		if (generation !== this._discoveryGeneration) {
			return;
		}

		const discoveries = results.flat();
		this._discoveredProfiles = discoveries.map(discovery => discovery.profile);
		this._discoveredSecretValues = new Map(discoveries
			.filter(discovery => Object.keys(discovery.secretValues).length > 0)
			.map(discovery => [discovery.profile.id, discovery.secretValues]));
		this._logService.trace(`[DataConnections] Discovered ${this._discoveredProfiles.length} connection(s) across ${drivers.length} driver(s)`);
		this._backfillDiscoveredFromIds();
		this._onDidChangeDiscoveredProfilesEmitter.fire([...this.getDiscoveredProfiles()]);
		await this._disconnectVanishedDiscoveries();
	}

	/**
	 * Finds a current discovery by id, unless the user has hidden it. Unlike
	 * getDiscoveredProfiles, this still finds a discovery a saved profile stands in for: a
	 * connection opened from it before it was saved is still backed by it.
	 * @param id The discovered profile id.
	 */
	private _findVisibleDiscovery(id: string): IDataConnectionProfile | undefined {
		return this._isHiddenHere(id) ? undefined : this._discoveredProfiles.find(p => p.id === id);
	}

	/**
	 * Whether a discovery is hidden in this window. The hidden set is shared by every window on the
	 * profile, but a discovery a saved profile stands in for has no row of its own here, so another
	 * window hiding it does not hide the saved connection (or the instance it backs) in this one.
	 * @param id The discovered profile id.
	 */
	private _isHiddenHere(id: string): boolean {
		return this._hiddenDiscoveryIds.has(id) && this._isUnsavedDiscovery(id);
	}

	/**
	 * Whether the id is a current discovery that no saved profile stands in for. Checks the one
	 * discovery rather than building {@link _unsavedDiscoveries}, for callers asking about a single id.
	 * @param id The discovered profile id.
	 */
	private _isUnsavedDiscovery(id: string): boolean {
		const discovered = this._discoveredProfiles.find(p => p.id === id);
		return discovered !== undefined && !this._isStoodInFor(discovered);
	}

	/**
	 * Whether a saved profile stands in for a discovery: one saved from it, or one the user
	 * configured by hand that matches it.
	 * @param discovered The discovered profile.
	 */
	private _isStoodInFor(discovered: IDataConnectionProfile): boolean {
		return this._profiles.some(saved =>
			saved.discoveredFromId === discovered.id || this._isSameConnection(saved, discovered));
	}

	/**
	 * The current discoveries that no saved profile stands in for, hidden or not.
	 */
	private _unsavedDiscoveries(): IDataConnectionProfile[] {
		return this._discoveredProfiles.filter(discovered => !this._isStoodInFor(discovered));
	}

	/**
	 * Reads the hidden discovery ids from storage. Missing or malformed data counts as none hidden.
	 */
	private _readHiddenDiscoveryIds(): Set<string> {
		const raw = this._storageService.get(HIDDEN_DISCOVERIES_STORAGE_KEY, StorageScope.PROFILE);
		if (!raw) {
			return new Set();
		}
		try {
			const parsed: unknown = JSON.parse(raw);
			if (Array.isArray(parsed)) {
				return new Set(parsed.filter((id): id is string => typeof id === 'string'));
			}
		} catch {
			// Falls through to the warning below.
		}
		this._logService.warn(`[DataConnections] Ignoring malformed hidden discoveries in storage.`);
		return new Set();
	}

	/**
	 * Persists the hidden discovery ids, removing the key when none are hidden.
	 */
	private _storeHiddenDiscoveryIds(): void {
		if (this._hiddenDiscoveryIds.size === 0) {
			this._storageService.remove(HIDDEN_DISCOVERIES_STORAGE_KEY, StorageScope.PROFILE);
		} else {
			this._storageService.store(
				HIDDEN_DISCOVERIES_STORAGE_KEY,
				JSON.stringify([...this._hiddenDiscoveryIds]),
				StorageScope.PROFILE,
				StorageTarget.MACHINE);
		}
	}

	/**
	 * Reloads the hidden discovery ids after another window changed them, closing the connections
	 * of newly hidden discoveries since their rows are gone from this window too.
	 */
	private _onHiddenDiscoveriesChangedExternally(): void {
		const previous = this._hiddenDiscoveryIds;
		this._hiddenDiscoveryIds = this._readHiddenDiscoveryIds();
		const changed = previous.size !== this._hiddenDiscoveryIds.size
			|| [...this._hiddenDiscoveryIds].some(id => !previous.has(id));
		if (!changed) {
			return;
		}
		for (const id of this._hiddenDiscoveryIds) {
			if (!previous.has(id) && this._isHiddenHere(id) && this.getInstanceForProfile(id) !== undefined) {
				void this.disconnect(id);
			}
		}
		this._onDidChangeDiscoveredProfilesEmitter.fire([...this.getDiscoveredProfiles()]);
	}

	/**
	 * Closes any live connection whose profile no longer exists -- a discovered connection the user
	 * had open, whose entry was then renamed or removed from the file it was discovered in.
	 *
	 * The row goes away with the discovery, and the row is the only place to disconnect from, so a
	 * session left open here is one the user cannot reach or close. Closing it is also what the user
	 * asked for: the connection they opened is the entry that is now gone.
	 *
	 * A runtime connection is dropped without being closed (see _dropRuntimeInstance): its discovery
	 * goes away only once its comm has closed, and closing a comm that is somehow still open would
	 * run the user's disconnect() in R or Python.
	 */
	private async _disconnectVanishedDiscoveries(): Promise<void> {
		// Resolved against every current discovery: a discovery the user has saved is filtered out of
		// getDiscoveredProfiles but still backs the instance opened from it. A hidden one is not
		// vanished; hiding closes its connection itself.
		const vanished = this._instances.filter(instance =>
			!this._profiles.some(profile => profile.id === instance.profileId)
			&& !this._discoveredProfiles.some(profile => profile.id === instance.profileId));

		await Promise.all(vanished.map(async instance => {
			if (isRuntimeDataConnectionDriverId(instance.driverId)) {
				await this._dropRuntimeInstance(instance, 'its discovery is no longer reported');
				return;
			}
			this._logService.info(`[DataConnections] Disconnecting instance ${instance.id}: its discovered profile ${instance.profileId} is no longer reported`);
			try {
				await this.disconnect(instance.profileId);
			} catch (err) {
				this._logService.error(`[DataConnections] Failed to disconnect vanished profile ${instance.profileId}: ${err}`);
			}
		}));
	}

	/**
	 * Closes the live connections of any driver that is no longer registered; the extension host
	 * leaves them open for the service to close. A runtime connection is dropped without being
	 * closed instead (see _dropRuntimeInstance), since closing its comm would run the user's
	 * disconnect() in R or Python.
	 */
	private _disconnectUnregisteredDrivers(): void {
		const orphaned = this._instances.filter(instance => !this.driverManager.getDriver(instance.driverId));
		for (const instance of orphaned) {
			if (isRuntimeDataConnectionDriverId(instance.driverId)) {
				void this._dropRuntimeInstance(instance, `its driver ${instance.driverId} was unregistered`);
				continue;
			}
			this._logService.info(`[DataConnections] Disconnecting instance ${instance.id}: its driver ${instance.driverId} was unregistered`);
			void this.disconnect(instance.profileId);
		}
	}

	/**
	 * Drops a runtime connection's instance without closing its comm, for the cleanup paths that
	 * would otherwise disconnect it. The instance leaves _instances and the same change event as
	 * disconnect() fires, but the handle is only released. A live runtime comm should never lose
	 * its discovery or its driver, so a handle that still reports itself connected is logged.
	 * @param instance The runtime connection instance to drop.
	 * @param reason Why it is being dropped, for the log.
	 */
	private async _dropRuntimeInstance(instance: IDataConnectionInstance, reason: string): Promise<void> {
		// Removed before any await, so a concurrent disconnect() finds nothing to close.
		const index = this._instances.indexOf(instance);
		if (index < 0) {
			return;
		}
		this._instances.splice(index, 1);
		this._previewedDatasetIds.delete(instance.profileId);
		this._disconnectWhenUnused.delete(instance.profileId);

		let connected = false;
		try {
			connected = await instance.connectionHandle.isConnected();
		} catch (err) {
			this._logService.error(`[DataConnections] isConnected() threw for runtime profile ${instance.profileId}: ${err}`);
		}
		if (connected) {
			this._logService.warn(`[DataConnections] Dropping runtime profile ${instance.profileId} while its comm is still open (${reason}); leaving the comm open`);
		} else {
			this._logService.trace(`[DataConnections] Dropped runtime profile ${instance.profileId}: ${reason}`);
		}

		instance.connectionHandle.release();
		this._onDidChangeInstancesEmitter.fire([...this._instances]);
	}

	/**
	 * Whether a saved profile describes the same connection as a discovery: same driver, same
	 * mechanism, same name, same values. Suppresses the discovery behind a connection the user
	 * configured by hand rather than saving from the pane -- a profile saved from the pane is
	 * matched by `discoveredFromId` instead, which survives renaming and editing.
	 *
	 * The name is part of the comparison, not decoration. Only the public parameter values can be
	 * compared -- a saved profile's secrets live in secret storage and a discovery's are held aside
	 * -- so without it, two data sources differing only in a credential would look identical and
	 * saving either one would hide both. The name is what still tells them apart.
	 */
	private _isSameConnection(saved: IDataConnectionProfile, discovered: IDataConnectionProfile): boolean {
		return saved.connectionName === discovered.connectionName
			&& this._hasSameConnectionShape(saved, discovered);
	}

	/**
	 * Whether a saved profile and a discovery agree on everything but the name: same driver, same
	 * mechanism, same public parameter values. The name-agnostic half of {@link _isSameConnection},
	 * used on its own only by {@link _backfillDiscoveredFromIds}.
	 */
	private _hasSameConnectionShape(saved: IDataConnectionProfile, discovered: IDataConnectionProfile): boolean {
		if (saved.driverMetadata.id !== discovered.driverMetadata.id
			|| saved.mechanismId !== discovered.mechanismId) {
			return false;
		}

		const savedKeys = Object.keys(saved.parameterValues);
		const discoveredKeys = Object.keys(discovered.parameterValues);
		return savedKeys.length === discoveredKeys.length
			&& savedKeys.every(key => saved.parameterValues[key] === discovered.parameterValues[key]);
	}

	/**
	 * Links saved profiles persisted before `discoveredFromId` existed to the discovery they came
	 * from, so a discovery the user saved and then renamed stays suppressed.
	 *
	 * Builds before this one had no provenance to record, and suppressed a saved discovery purely by
	 * comparing driver, mechanism and values -- the name played no part, so renaming the profile
	 * kept the discovery hidden. {@link _isSameConnection} now includes the name, which is what a
	 * profile saved from the pane no longer needs to rely on. Without this backfill, a profile saved
	 * and renamed on an earlier build would match neither route, and its discovery would come back
	 * as a duplicate row in the pane and in the agent-facing catalog.
	 *
	 * Only profiles an older build persisted are eligible, and the match is deliberately the old,
	 * name-agnostic one: every profile this can link is one that build was already suppressing the
	 * discovery for, so adopting the link cannot hide a row that used to be visible. A profile this
	 * build wrote is never a candidate -- its provenance is recorded either way -- so a connection
	 * the user configures by hand today keeps a same-shaped discovery visible beside it. A discovery
	 * another profile has already claimed is left alone, so one discovery is never adopted twice.
	 */
	private _backfillDiscoveredFromIds(): void {
		if (this._profilesPredatingProvenance.size === 0) {
			return;
		}

		const claimedIds = new Set(this._profiles
			.map(saved => saved.discoveredFromId)
			.filter((id): id is string => id !== undefined));

		for (const saved of this._profiles) {
			if (!this._profilesPredatingProvenance.has(saved.id)) {
				continue;
			}

			const discovered = this._discoveredProfiles.find(discovery =>
				!claimedIds.has(discovery.id) && this._hasSameConnectionShape(saved, discovery));
			if (!discovered) {
				continue;
			}

			saved.discoveredFromId = discovered.id;
			claimedIds.add(discovered.id);
			this._profilesPredatingProvenance.delete(saved.id);
			this._persistProfileMetadata(saved);
			this._logService.trace(`[DataConnections] Backfilled discoveredFromId '${discovered.id}' for profile ${saved.id}`);
		}
	}

	/**
	 * Closes the connections of any profiles waiting on their last Data Explorer, now that one has
	 * closed. A profile whose other Data Explorers are still open keeps waiting.
	 */
	private _disconnectUnusedProfiles(): void {
		// Iterate a copy: disconnect() mutates the pending set.
		for (const profileId of [...this._disconnectWhenUnused]) {
			if (this.countOpenDataExplorers(profileId) === 0) {
				void this.disconnect(profileId);
			}
		}
	}

	/**
	 * Gets the editors of the Data Explorers open on data previewed from the given profile's
	 * connection. The editor service is the authority on what is still open: a recorded dataset whose
	 * tab the user has since closed has no editors, so it doesn't appear here.
	 */
	private _openDataExplorers(profileId: string): readonly IEditorIdentifier[] {
		const datasetIds = this._previewedDatasetIds.get(profileId);
		if (datasetIds === undefined) {
			return [];
		}
		return [...datasetIds].flatMap(datasetId =>
			this._editorService.findEditors(PositronDataExplorerUri.generate(datasetId))
		);
	}

	//#endregion Private Methods

	//#region Persistence

	/**
	 * Reads persisted data connection profiles from storage into memory. Secret parameter values
	 * stay in secret storage and are not loaded here; getProfileWithSecrets fetches them on demand.
	 */
	private _loadProfiles(): void {
		// Global profiles are stored with the user's profile. Workspace-scoped profiles are stored
		// with the workspace, so they load only when it is open.
		this._loadProfilesFrom(StorageScope.PROFILE);
		if (this._canScopeToWorkspace()) {
			this._loadProfilesFrom(StorageScope.WORKSPACE);
		}

		// Correct the loaded profiles that predate the DuckDB driver's read-only default.
		this._migrateDuckDBProfilesToReadOnly();
	}

	/**
	 * Reads the profiles persisted in one storage scope into memory. Each profile's scope is set from
	 * the storage it was read from, which is what decides where it is saved back to.
	 * @param storageScope The storage scope to read: PROFILE for global profiles, WORKSPACE for
	 *   workspace-scoped ones.
	 */
	private _loadProfilesFrom(storageScope: ProfileStorageScope): void {
		// Find every storage key for a persisted data connection profile by scanning for the
		// prefix. A bad JSON parse on one entry is logged and skipped; sibling entries still load.
		const allKeys = this._storageService.keys(storageScope, StorageTarget.USER);
		const profileKeys = allKeys.filter(key => key.startsWith(PROFILE_STORAGE_KEY_PREFIX));

		// Seed the in-memory data connection profiles. Secret parameter ids and secret values
		// stay in storage; we look them up on demand.
		for (const profileKey of profileKeys) {
			// Get the raw data connection profile value.
			const rawProfileValue = this._storageService.get(profileKey, storageScope);
			if (!rawProfileValue) {
				continue;
			}

			// Parse the raw profile value and add the data connection profile to the in-memory list.
			try {
				const persistedDataConnectionProfile = JSON.parse(rawProfileValue) as IPersistedDataConnectionProfile;
				const profile: IDataConnectionProfile = {
					...persistedDataConnectionProfile.profile,
					scope: storageScope === StorageScope.WORKSPACE ? 'workspace' : 'global',
				};

				// A profile is stored in one scope at a time, but another window holding a stale
				// global copy of a profile this workspace has since scoped to itself can write the
				// global copy back. Within this workspace the workspace copy wins, in the global
				// copy's place; other windows keep the global one.
				// The replaced copy's provenance goes with it: the check below re-reads it from the
				// workspace copy.
				const index = this._profiles.findIndex(_ => _.id === profile.id);
				if (index >= 0) {
					this._logService.trace(`[DataConnections] Profile ${profile.id} is stored both globally and in this workspace; using the workspace copy`);
					this._profiles[index] = profile;
					this._profilesPredatingProvenance.delete(profile.id);
				} else {
					this._profiles.push(profile);
				}

				// An older build wrote this one and left no provenance behind: remember it, so the
				// first discovery that matches it can supply the link it never got.
				if (!persistedDataConnectionProfile.provenanceChecked
					&& persistedDataConnectionProfile.profile.discoveredFromId === undefined) {
					this._profilesPredatingProvenance.add(persistedDataConnectionProfile.profile.id);
				}
			} catch (error) {
				// Log and skip any unparsable raw profile values so one bad entry doesn't block the whole list.
				this._logService.error(`[DataConnections] Failed to parse persisted profile at ${profileKey}: ${error}`);
			}
		}
	}

	/**
	 * Turns Read Only on for DuckDB profiles saved while the driver's Read Only parameter defaulted
	 * to false.
	 *
	 * DuckDB takes an OS-level lock on a database file and allows it to be open in more than one
	 * process only when every one of them opens it read-only. A read-write profile therefore cannot
	 * be browsed here while the user's Python or R session is connected to the same file, and the
	 * connection code such a profile generates is read-write to match, so neither side works
	 * (posit-dev/positron#15795). The driver now defaults the parameter to true; this brings the
	 * profiles saved before that change to the same place.
	 *
	 * Runs once ever, so a user who deliberately turns Read Only back off keeps that choice. Runs
	 * during load, before anything can be listening, so it does not fire onDidChangeProfiles.
	 */
	private _migrateDuckDBProfilesToReadOnly(): void {
		// Nothing to do if the correction has already been applied.
		if (this._storageService.getBoolean(DUCKDB_READ_ONLY_MIGRATION_KEY, StorageScope.PROFILE, false)) {
			return;
		}

		// Record it up front so a failure partway through cannot re-run against profiles the user
		// has since changed.
		this._storageService.store(DUCKDB_READ_ONLY_MIGRATION_KEY, true, StorageScope.PROFILE, StorageTarget.USER);

		// Turn Read Only on for every read-write DuckDB profile.
		for (const profile of this._profiles) {
			if (profile.driverMetadata.id !== DUCKDB_DRIVER_ID ||
				profile.parameterValues[READ_ONLY_PARAMETER_ID] !== false) {
				continue;
			}
			profile.parameterValues[READ_ONLY_PARAMETER_ID] = true;
			this._persistProfileMetadata(profile);
			this._logService.trace(`[DataConnections] Turned Read Only on for DuckDB profile ${profile.id}`);
		}
	}

	/**
	 * Sets the mechanism id on an in-memory profile that lacks one (persisted before mechanisms
	 * existed) and persists the change, preserving the existing secret parameter ids. A no-op if the
	 * profile is not found. Does not fire onDidChangeProfiles: the mechanism id is internal metadata
	 * and changing it does not affect how the profile is displayed.
	 * @param id The data connection profile id.
	 * @param mechanismId The mechanism id to backfill.
	 */
	private _backfillProfileMechanismId(id: string, mechanismId: string): void {
		const profile = this._profiles.find(_ => _.id === id);
		if (!profile) {
			return;
		}
		profile.mechanismId = mechanismId;
		this._persistProfileMetadata(profile);
		this._logService.trace(`[DataConnections] Backfilled mechanism id '${mechanismId}' for profile ${id}`);
	}

	/**
	 * Persists an in-memory profile's current fields to storage, preserving its existing secret
	 * parameter id list. Used for updates (preferred code variant, mechanism id backfill, the
	 * DuckDB read-only correction) that don't go through {@link addUpdateProfile}'s secret-splitting
	 * logic because they never touch a secret parameter value.
	 * @param profile The in-memory data connection profile to persist.
	 */
	private _persistProfileMetadata(profile: IDataConnectionProfile): void {
		const persisted = this._readPersistedProfile(profile.id);
		const secretParameterIds = persisted?.secretParameterIds ?? [];
		this._storageService.store(
			profileStorageKey(profile.id),
			JSON.stringify({
				profile,
				secretParameterIds,
				provenanceChecked: persisted?.provenanceChecked,
			} satisfies IPersistedDataConnectionProfile),
			profileStorageScope(profile),
			StorageTarget.USER,
		);
	}

	/**
	 * Reads the persisted form of a single data connection profile from storage, or returns
	 * undefined if not found or unparseable. Used to look up the secret parameter id list at the points
	 * where we need it (save / read with secrets).
	 */
	private _readPersistedProfile(id: string): IPersistedDataConnectionProfile | undefined {
		// Read from the storage the in-memory profile is kept in, falling back to the other: a
		// profile not yet in memory is being saved for the first time, and one stored in both (see
		// _loadProfilesFrom) must be read from the copy in use.
		const inMemoryProfile = this._profiles.find(_ => _.id === id);
		const storageScope = inMemoryProfile ? profileStorageScope(inMemoryProfile) : StorageScope.PROFILE;
		return this._readPersistedProfileFrom(id, storageScope) ?? this._readPersistedProfileFrom(id, otherStorageScope(storageScope));
	}

	/**
	 * Reads the persisted form of a single data connection profile from one storage scope, or
	 * returns undefined if not found there or unparseable.
	 * @param id The data connection profile id.
	 * @param storageScope The storage scope to read.
	 */
	private _readPersistedProfileFrom(id: string, storageScope: ProfileStorageScope): IPersistedDataConnectionProfile | undefined {
		// Get the raw data connection profile value. If not found, return undefined.
		const rawProfileValue = this._storageService.get(profileStorageKey(id), storageScope);
		if (!rawProfileValue) {
			return undefined;
		}

		// Parse the raw data connection profile value and return the persisted data connection profile.
		try {
			return JSON.parse(rawProfileValue) as IPersistedDataConnectionProfile;
		} catch (error) {
			// Log and return undefined if the raw data connection profile value is unparseable.
			this._logService.error(`[DataConnections] Failed to parse persisted profile at ${profileStorageKey(id)}: ${error}`);
			return undefined;
		}
	}

	/**
	 * Splits the incoming profile's parameterValues into public values (returned as part of the
	 * sanitized profile) and secret values (written to secret storage).
	 *
	 * Empty secret values are treated as "no change" so the edit dialog can show an asterisk
	 * placeholder without the user being forced to retype the secret each save.
	 */
	/**
	 * Whether an edit changes any parameter value the existing profile's connection was opened with.
	 *
	 * Secrets need their own test rather than a value comparison: `existing` is sanitized, so its
	 * secret values are not there to compare against. The form carries a secret value only when the
	 * user typed one -- an untouched secret field submits nothing and the stored value is preserved
	 * -- so a submitted secret is by definition a new one, and a connection opened with the old
	 * credentials no longer matches the profile.
	 * @param existing The in-memory (sanitized) profile.
	 * @param incoming The edited profile, before sanitizing.
	 */
	private _parameterValuesChanged(existing: IDataConnectionProfile, incoming: IDataConnectionProfile): boolean {
		const previousSecretParameterIds = new Set(this._readPersistedProfile(incoming.id)?.secretParameterIds ?? []);
		const secretParameterIds = this._secretParameterIds(incoming, previousSecretParameterIds);

		// A submitted secret value is a new one.
		for (const secretParameterId of secretParameterIds) {
			const submittedValue = incoming.parameterValues[secretParameterId];
			if (typeof submittedValue === 'string' && submittedValue.length > 0) {
				return true;
			}
		}

		// Compare what is left against the sanitized profile, like for like.
		const incomingPublicParameterValues: typeof incoming.parameterValues = {};
		for (const [key, value] of Object.entries(incoming.parameterValues)) {
			if (!secretParameterIds.has(key)) {
				incomingPublicParameterValues[key] = value;
			}
		}
		return !equals(existing.parameterValues, incomingPublicParameterValues);
	}

	/**
	 * The ids of the profile's secret parameters, per its mechanism's current schema.
	 *
	 * If the mechanism can't be resolved (the driver's extension isn't registered/activated at save
	 * time), falls back to the previously known secret schema instead of treating "unknown" as "no
	 * secrets" -- otherwise already-secret parameter values would be treated as public.
	 * @param profile The data connection profile whose schema to read.
	 * @param previousSecretParameterIds The secret ids recorded the last time the profile was saved.
	 */
	private _secretParameterIds(profile: IDataConnectionProfile, previousSecretParameterIds: Set<string>): Set<string> {
		const driver = this.driverManager.getDriver(profile.driverMetadata.id);
		const mechanism = driver ? resolveDataConnectionMechanism(driver.metadata, profile.mechanismId) : undefined;
		return mechanism
			? new Set(mechanism.parameters
				.filter(_ => (_.type === 'password' || _.type === 'string') && _.secret === true)
				.map(_ => _.id))
			: previousSecretParameterIds;
	}

	private _splitAndPersistSecrets(profile: IDataConnectionProfile): IPersistedDataConnectionProfile {
		// Read the previously-persisted data connection profile so we can preserve any stored
		// secrets the form didn't touch, and clean up orphans when the driver schema changes.
		const previouslyPersistedProfile = this._readPersistedProfile(profile.id);
		const previousSecretParameterIds = new Set(previouslyPersistedProfile?.secretParameterIds ?? []);

		// Identify the current secret parameter ids from the profile's mechanism. A profile is tied to
		// a single mechanism, so only that mechanism's parameters define its secret schema.
		const secretParamIdSet = this._secretParameterIds(profile, previousSecretParameterIds);

		// Build the public parameter values and the new list of secret parameter ids.
		// Iterate the driver's current secret schema (not the form's parameterValues) so an absent
		// secret means "preserve existing," not "clear." A secret is only cleared by removing the
		// whole profile or by the parameter ceasing to be a secret in the driver schema.
		const publicParameterValues: typeof profile.parameterValues = {};
		for (const [key, value] of Object.entries(profile.parameterValues)) {
			if (!secretParamIdSet.has(key)) {
				publicParameterValues[key] = value;
			}
		}
		const secretParameterIds: string[] = [];
		for (const secretParamId of secretParamIdSet) {
			const submittedValue = profile.parameterValues[secretParamId];
			if (typeof submittedValue === 'string' && submittedValue.length > 0) {
				// User typed a new value; write it and record the id.
				this._secretStorageService.set(secretKey(profile.id, secretParamId), submittedValue).catch(err => {
					this._logService.error(`[DataConnections] Failed to write secret for ${profile.id}/${secretParamId}: ${err}`);
				});
				secretParameterIds.push(secretParamId);
			} else if (previousSecretParameterIds.has(secretParamId)) {
				// Form left this secret blank but a value is stored. Preserve it.
				secretParameterIds.push(secretParamId);
			}
			// Otherwise: never had a secret here, still doesn't.
		}

		// Drop orphan secrets: parameters that were previously secret but no longer are in the
		// current driver schema (driver was updated and renamed/removed/non-secreted a field).
		for (const previousSecretParameterId of previousSecretParameterIds) {
			if (!secretParamIdSet.has(previousSecretParameterId)) {
				this._secretStorageService.delete(secretKey(profile.id, previousSecretParameterId)).catch(err => {
					this._logService.error(`[DataConnections] Failed to delete secret for ${profile.id}/${previousSecretParameterId}: ${err}`);
				});
			}
		}

		// Return the sanitized data connection profile and the list of secret parameter ids.
		return {
			profile: { ...profile, parameterValues: publicParameterValues },
			secretParameterIds,
		};
	}

	/**
	 * Whether a workspace is open to hold workspace-scoped profiles. A window with no folder open
	 * has none.
	 */
	private _canScopeToWorkspace(): boolean {
		return this._workspaceContextService.getWorkbenchState() !== WorkbenchState.EMPTY;
	}

	/**
	 * Removes a persisted data connection profile from storage and deletes its associated secrets.
	 */
	private _removePersistedProfile(id: string): void {
		// Obtain the secret parameter ids recorded by every stored copy of the data connection
		// profile. A profile stored both globally and in the workspace (see _loadProfilesFrom) shares
		// one set of secrets, and either copy may be the one that records a given secret.
		const secretParameterIds = new Set([
			...this._readPersistedProfileFrom(id, StorageScope.PROFILE)?.secretParameterIds ?? [],
			...this._readPersistedProfileFrom(id, StorageScope.WORKSPACE)?.secretParameterIds ?? [],
		]);

		// Remove the data connection profile from whichever storage holds it.
		this._storageService.remove(profileStorageKey(id), StorageScope.PROFILE);
		this._storageService.remove(profileStorageKey(id), StorageScope.WORKSPACE);

		// Remove the secret parameters for the data connection profile.
		for (const secretParamId of secretParameterIds) {
			this._secretStorageService.delete(secretKey(id, secretParamId)).catch(err => {
				this._logService.error(`[DataConnections] Failed to delete secret for ${id}/${secretParamId}: ${err}`);
			});
		}
	}

	//#endregion Persistence
}

// Register as a lazily instantiated singleton with the DI system.
registerSingleton(
	IPositronDataConnectionsService,
	PositronDataConnectionsService,
	InstantiationType.Delayed
);
