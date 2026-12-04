/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './dataConnectionEntryRow.css';

// React.
import { MouseEvent as ReactMouseEvent, useEffect, useRef } from 'react';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { IHoverManager } from '../../../../../platform/hover/browser/hoverManager.js';
import { ConfigureDataConnection } from '../dialogs/configureDataConnection.js';
import { showConnectDataConnectionWith } from '../dialogs/connectDataConnectionWith.js';
import { showHideDataConnectionConfirmation } from '../dialogs/hideDataConnectionConfirmation.js';
import { showIncludeSecretsConfirmation } from '../dialogs/includeSecretsConfirmation.js';
import { showRemoveDataConnectionConfirmation } from '../dialogs/removeDataConnectionConfirmation.js';
import { showSaveDataConnectionConfirmation } from '../dialogs/saveDataConnectionConfirmation.js';
import { DataConnectionEntry } from '../classes/dataConnectionsTreeInstance.js';
import { usePositronReactServicesContext } from '../../../../../base/browser/positronReactRendererContext.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { GGSQL_ICON_BASE64, PYTHON_ICON_BASE64, R_ICON_BASE64 } from '../../../../services/positronDataConnections/common/languageIcons.js';
import { CustomContextMenuItem } from '../../../../browser/positronComponents/customContextMenu/customContextMenuItem.js';
import { CustomContextMenuSeparator } from '../../../../browser/positronComponents/customContextMenu/customContextMenuSeparator.js';
import { CustomContextMenuEntry, showCustomContextMenu } from '../../../../browser/positronComponents/customContextMenu/customContextMenu.js';
import { AnchorPoint } from '../../../../browser/positronComponents/positronModalPopup/positronModalPopup.js';
import { IDataConnectionDriver, IDataConnectionProfile, isSecretParameter, resolveDataConnectionMechanism } from '../../../../services/positronDataConnections/common/interfaces/dataConnectionDriver.js';
import { isRuntimeDataConnectionDriverId } from '../../../../services/positronConnections/common/runtimeDataConnections.js';

/**
 * DataConnectionEntryRowProps interface.
 */
interface DataConnectionEntryRowProps {
	// The data connection entry to render.
	entry: DataConnectionEntry;

	// The hover manager for the actions button. Owned by the tree and shared by every row.
	hoverManager: IHoverManager;

	// Closes this connection and the Data Explorers previewed from it, and collapses the row.
	// Supplied by the tree, which binds it to this row's node id.
	onDisconnect: () => void;

	// Reloads this connection's subtree. Supplied by the tree, which binds it to this row's node id.
	onRefresh: () => void;

	// Tells the tree this row is opening a menu, so it can select the row and hold its focused
	// appearance. Dispose the returned handle when the menu closes.
	onMenuOpening: () => IDisposable;
}

/**
 * Counts the menu requests of every row, so a request that a newer one replaced while it waited for
 * its driver shows no menu. Shared by the rows because one menu shows at a time: a menu for a row the
 * user has left must not open over the menu of the row they went to.
 */
let latestMenuRequest = 0;

/**
 * DataConnectionEntryRow component. Renders a root-level entry: the saved profile plus, when
 * connected, a live-status indicator. Twistie click (handled by PositronTree) opens the connection;
 * collapsing closes it only when nothing else is using it (see DataConnectionsTreeInstance). The
 * actions menu -- reachable from the actions button or by right-clicking the row -- exposes
 * refresh, edit, runtime-language connect options, and disconnect (when connected) / remove. A
 * detected (discovered) row offers save and hide in place of remove.
 */
export const DataConnectionEntryRow = ({ entry, hoverManager, onDisconnect, onMenuOpening, onRefresh }: DataConnectionEntryRowProps) => {
	// Services.
	const { notificationService, positronDataConnectionsService } = usePositronReactServicesContext();

	// Reference hooks.
	const rowRef = useRef<HTMLDivElement>(null);
	const actionsButtonRef = useRef<HTMLButtonElement>(null);
	const actionsHoveredRef = useRef(false);

	// The shared manager outlives this row, and a row that unmounts under the pointer gets no
	// mouseleave, so retire a hover this row's button owns.
	useEffect(() => () => {
		if (actionsHoveredRef.current) {
			hoverManager.hideHover();
		}
	}, [hoverManager]);

	// Extract the profile from the entry for easy access.
	const { profile } = entry;

	// Whether the row is a connection an R or Python session opened. Such a row is the session's
	// own connection object: it has nothing to edit, save, or remove, and no code to connect with.
	const isRuntime = isRuntimeDataConnectionDriverId(profile.driverMetadata.id);

	/**
	 * Reports a driver access error to the user.
	 */
	const reportDriverAccessError = () => {
		notificationService.error(positronDataConnectionsService.driverManager.driversLoaded
			? localize(
				'positron.dataConnections.driverNotInstalled',
				"Driver '{0}' is not available for connection '{1}'. The extension that provides it may not be installed or enabled.",
				profile.driverMetadata.name,
				profile.connectionName
			)
			: localize(
				'positron.dataConnections.driverStillLoading',
				"Driver '{0}' is still loading for connection '{1}'. Please try again in a moment.",
				profile.driverMetadata.name,
				profile.connectionName
			)
		);
	};

	/**
	 * Opens the edit dialog for this connection profile.
	 *
	 * Editing a discovered connection saves it first. A discovery is derived from the machine's ODBC
	 * configuration and is rebuilt from it on every refresh, so there is nowhere for an edit to be
	 * kept; saving turns it into an ordinary profile that the edit can then be written to.
	 */
	const editProfile = () => {
		const driver = positronDataConnectionsService.driverManager.getDriver(profile.driverMetadata.id);
		if (!driver) {
			reportDriverAccessError();
			return;
		}

		if (profile.discovered) {
			const savedId = positronDataConnectionsService.saveDiscoveredProfile(profile.id);
			const saved = savedId === undefined ? undefined : positronDataConnectionsService.getProfile(savedId);
			if (!saved) {
				return;
			}
			// The saved profile replaces this row, and the edit dialog opens on it instead.
			editSavedProfile(driver, saved);
			return;
		}

		editSavedProfile(driver, profile);
	};

	/**
	 * Opens the edit dialog for a saved profile.
	 */
	const editSavedProfile = (driver: IDataConnectionDriver, target: IDataConnectionProfile) => {
		// Resolve the mechanism the profile was configured with (falling back to the first for
		// pre-mechanisms profiles); its parameters drive the form.
		const mechanism = resolveDataConnectionMechanism(driver.metadata, target.mechanismId);
		if (!mechanism) {
			reportDriverAccessError();
			return;
		}

		// Render the ConfigureDataConnection dialog for this profile.
		const renderer = new PositronModalReactRenderer();
		renderer.render(
			<ConfigureDataConnection
				driver={driver}
				mechanism={mechanism}
				profile={target}
				renderer={renderer}
				onSave={async updatedProfile => {
					// Saving a value the connection was opened with closes it, and the Data Explorers
					// previewed from it with it. Confirm before taking the user's grids down; with
					// none open there is nothing to warn about. Leaving the edit dialog up on a
					// cancel keeps the user's unsaved changes.
					if (positronDataConnectionsService.wouldCloseConnection(updatedProfile)) {
						const openDataExplorerCount = positronDataConnectionsService.countOpenDataExplorers(target.id);
						if (openDataExplorerCount > 0 &&
							!await showSaveDataConnectionConfirmation(target.connectionName, openDataExplorerCount)) {
							return;
						}
					}

					positronDataConnectionsService.addUpdateProfile(updatedProfile);
					renderer.dispose();
				}}
			/>
		);
	};

	/**
	 * Confirms removing this connection profile, then removes it. Removal deletes the profile's saved
	 * settings and secrets, and closes its connection along with any Data Explorers previewed from it,
	 * so the count of those goes into the prompt.
	 */
	const confirmRemoveProfile = async () => {
		const confirmed = await showRemoveDataConnectionConfirmation(
			profile.connectionName,
			positronDataConnectionsService.countOpenDataExplorers(profile.id)
		);
		if (confirmed) {
			positronDataConnectionsService.removeProfile(profile.id);
		}
	};

	/**
	 * Hides this detected connection. Hiding closes the connection, and the Data Explorers previewed
	 * from it with it; Show Hidden Connections brings the row back but not those grids. So confirm
	 * first when any are open, and hide right away when none are.
	 */
	const confirmHideProfile = async () => {
		try {
			const openDataExplorerCount = positronDataConnectionsService.countOpenDataExplorers(profile.id);
			if (openDataExplorerCount > 0 &&
				!await showHideDataConnectionConfirmation(profile.connectionName, openDataExplorerCount)) {
				return;
			}
			positronDataConnectionsService.hideDiscoveredProfile(profile.id);
		} catch (error) {
			// The menu that ran this has already closed, so nothing else would tell the user.
			notificationService.error(localize(
				'positron.dataConnections.hideFailed',
				"Could not hide '{0}': {1}",
				profile.connectionName,
				error instanceof Error ? error.message : String(error)
			));
		}
	};

	/**
	 * Shows the actions menu for this connection entry, anchored to the supplied element (the
	 * actions button when the menu was opened from it; the row itself on right-click). A right
	 * click also supplies the pointer position, so the menu opens where the user clicked rather
	 * than at the row's edge; opening from the button has no pointer position to honor and lines
	 * up with the button instead.
	 */
	const showActionsMenu = async (anchorElement: HTMLElement, anchorPoint?: AnchorPoint) => {
		// Either entry point may be under the actions button's hover, whether a menu or an error follows.
		hoverManager.hideHover();

		// This request replaces any request that still waits for its driver, on this row or another.
		const menuRequest = ++latestMenuRequest;

		// A runtime row offers only Refresh and, while it is live, Disconnect, which closes the
		// connection in its session. Once disconnected the row is gone, so there is nothing else.
		if (isRuntime) {
			const runtimeEntries: CustomContextMenuEntry[] = [
				new CustomContextMenuItem({
					icon: 'refresh',
					label: localize('positron.dataConnections.refresh', "Refresh"),
					onSelected: onRefresh,
				}),
			];
			if (entry.instance) {
				runtimeEntries.push(
					new CustomContextMenuSeparator(),
					new CustomContextMenuItem({
						icon: 'positron-disconnect-connection',
						label: localize('positron.dataConnections.disconnect', "Disconnect"),
						onSelected: onDisconnect,
					}),
				);
			}
			showMenu(anchorElement, runtimeEntries, anchorPoint);
			return;
		}

		// Get the driver.
		const driver = positronDataConnectionsService.driverManager.getDriver(profile.driverMetadata.id);
		if (!driver) {
			reportDriverAccessError();
			return;
		}

		// Resolve the mechanism id (falling back to the first for pre-mechanisms profiles) once for
		// all code generation calls below.
		const mechanismId = resolveDataConnectionMechanism(driver.metadata, profile.mechanismId)?.id ?? profile.mechanismId;

		// Generates the connection code variants for the given language and, if any are available,
		// opens the Connect dialog to preview and run them.
		const connectWith = async (languageId: string) => {
			// Regenerates the code with secret values (e.g. passwords) pulled from secret storage.
			// Invoked after the user confirms an Include Secrets prompt, either the dialog's own action
			// or the one shown below when there is no secret-free preview to show at all.
			const generateSecretVariants = async () => {
				const profileWithSecrets = await positronDataConnectionsService.getProfileWithSecrets(profile.id);
				if (!profileWithSecrets) {
					return [];
				}
				return driver.generateConnectionCode(mechanismId, languageId, profileWithSecrets.parameterValues);
			};

			const reportFailure = () => notificationService.error(localize(
				'positron.dataConnections.codeGenerationFailed',
				"Could not generate connection code for '{0}'.",
				profile.connectionName
			));

			// The in-memory profile's parameterValues never contains secret values (those live in
			// secret storage), so this is the default, secret-free preview.
			let variants = await driver.generateConnectionCode(mechanismId, languageId, profile.parameterValues);
			let initialIncludeSecrets = false;

			if (variants.length === 0) {
				// A mechanism whose only parameters are secret (e.g. a pasted connection string) has no
				// secret-free preview at all -- ask up front whether to include the secrets Connect
				// needs, instead of reporting a hard failure. A mechanism with a genuine but incomplete
				// preview (e.g. missing just a password) is instead covered by the dialog's own Include
				// Secrets action.
				//
				// Both halves are required, matching the dialog: the schema must declare a secret
				// parameter and the profile must have a value stored for one of them. On the schema
				// alone, a connection whose preview is empty for some other reason (a Postgres
				// key=value DSN, which has no structured form to render) would prompt for secrets and
				// then fail anyway, having promised the prompt would help.
				const mechanism = resolveDataConnectionMechanism(driver.metadata, mechanismId);
				const secretParameterIds = mechanism?.parameters.filter(isSecretParameter).map(parameter => parameter.id) ?? [];
				const storedSecretIds = positronDataConnectionsService.getProfileSecretIds(profile.id);
				if (!secretParameterIds.some(id => storedSecretIds.includes(id))) {
					reportFailure();
					return;
				}

				const confirmed = await showIncludeSecretsConfirmation({ requiredForConnect: true });
				if (!confirmed) {
					return;
				}

				variants = await generateSecretVariants();
				if (variants.length === 0) {
					reportFailure();
					return;
				}
				initialIncludeSecrets = true;
			}

			showConnectDataConnectionWith({
				languageId,
				connectionName: profile.connectionName,
				driver,
				generateSecretVariants,
				initialIncludeSecrets,
				mechanismId,
				profileId: profile.id,
				variants,
			});
		};

		// Find out which languages this connection supports. A driver can support a language for only
		// some of its connections, and a language this connection can't generate code for would be a
		// dead end. The secret-free parameter values are enough for the driver to tell.
		const languageIds = await driver.getSupportedLanguageIds(mechanismId, profile.parameterValues);
		// While the driver answered, the user can ask for a menu again, on this row or another, or the
		// row can re-render without this anchor. Either way, this menu is out of date.
		if (menuRequest !== latestMenuRequest || !anchorElement.isConnected) {
			return;
		}
		// The connection can also open or close during the wait, so read it as it is now.
		const instance = positronDataConnectionsService.getInstanceForProfile(profile.id);
		const pythonSupported = languageIds.includes('python');
		const rSupported = languageIds.includes('r');
		const sqlSupported = languageIds.includes('sql');
		const ggsqlSupported = languageIds.includes('ggsql');

		// Build the menu entries. Refresh leads, separated from the profile actions below it --
		// Edit Connection is always present, so the separator always has something under it.
		const entries: CustomContextMenuEntry[] = [
			new CustomContextMenuItem({
				icon: 'refresh',
				label: localize('positron.dataConnections.refresh', "Refresh"),
				onSelected: onRefresh,
			}),
			new CustomContextMenuSeparator(),
			new CustomContextMenuItem({
				icon: 'edit',
				label: localize('positron.dataConnections.editConnection', "Edit Connection"),
				onSelected: () => editProfile(),
			}),
		];

		// If any language is supported, add a separator before the language-specific connect options.
		if (pythonSupported || rSupported || sqlSupported || ggsqlSupported) {
			// Add a separator with a label before the language-specific connect options.
			entries.push(new CustomContextMenuSeparator(localize('positron.dataConnections.connectWith', "Connect With")));

			// If Python is supported, add a "Connect with Python" entry with the Python icon.
			if (pythonSupported) {
				entries.push(new CustomContextMenuItem({
					iconSrc: `data:image/svg+xml;base64,${PYTHON_ICON_BASE64}`,
					label: localize('positron.dataConnections.connectWithPython', "Python"),
					onSelected: () => connectWith('python'),
				}));
			}

			// If R is supported, add a "Connect with R" entry with the R icon.
			if (rSupported) {
				entries.push(new CustomContextMenuItem({
					iconSrc: `data:image/svg+xml;base64,${R_ICON_BASE64}`,
					label: localize('positron.dataConnections.connectWithR', "R"),
					onSelected: () => connectWith('r'),
				}));
			}

			// If SQL is supported, add a "Connect with SQL" entry with the SQL icon.
			if (sqlSupported) {
				entries.push(new CustomContextMenuItem({
					icon: 'database',
					label: localize('positron.dataConnections.connectWithSQL', "SQL"),
					onSelected: () => connectWith('sql'),
				}));
			}

			// If ggsql is supported, add a "Connect with ggsql" entry with the ggsql icon.
			if (ggsqlSupported) {
				entries.push(new CustomContextMenuItem({
					iconSrc: `data:image/svg+xml;base64,${GGSQL_ICON_BASE64}`,
					label: localize('positron.dataConnections.connectWithGgsql', "ggsql"),
					onSelected: () => connectWith('ggsql'),
				}));
			}
		}

		// Finally, add a separator and the options that change what the pane holds: disconnect (only
		// while there is a live connection to close), then save or remove.
		entries.push(new CustomContextMenuSeparator());
		if (instance) {
			entries.push(new CustomContextMenuItem({
				icon: 'positron-disconnect-connection',
				label: localize('positron.dataConnections.disconnect', "Disconnect"),
				onSelected: onDisconnect,
			}));
		}

		// A discovered connection is still not the user's to remove -- it comes from the machine's
		// own configuration and would simply reappear -- so it offers Save (keep it, as an ordinary
		// saved connection that can then be edited and removed like any other) and Hide (stop
		// showing it). Only Remove is marked destructive; disconnecting gives up the connection but
		// keeps the saved profile, saving takes nothing away, and hiding is reversible from the
		// Show Hidden Connections quick pick. Hiding confirms only when it would close open Data
		// Explorers.
		if (profile.discovered) {
			entries.push(new CustomContextMenuItem({
				icon: 'save',
				label: localize('positron.dataConnections.saveConnection', "Save Connection"),
				onSelected: () => positronDataConnectionsService.saveDiscoveredProfile(profile.id),
			}));
			entries.push(new CustomContextMenuItem({
				icon: 'eye-closed',
				label: localize('positron.dataConnections.hide', "Hide"),
				onSelected: () => void confirmHideProfile(),
			}));
		} else {
			entries.push(new CustomContextMenuItem({
				destructive: true,
				icon: 'trash',
				label: localize('positron.dataConnections.remove', "Remove"),
				onSelected: () => confirmRemoveProfile(),
			}));
		}

		showMenu(anchorElement, entries, anchorPoint);
	};

	/**
	 * Shows a menu of the given entries for this row.
	 */
	const showMenu = (anchorElement: HTMLElement, entries: CustomContextMenuEntry[], anchorPoint?: AnchorPoint) => {
		// Announced before the menu shows so the row is already selected and the tree still reads
		// as focused when the menu paints over it. Acquired here rather than on entry to
		// showActionsMenu so its early returns can't leave a hold outstanding.
		const menuHold = onMenuOpening();

		// Show the menu.
		showCustomContextMenu({
			anchorElement,
			anchorPoint,
			popupPosition: 'auto',
			popupAlignment: 'auto',
			width: 'auto',
			entries,
			onClose: () => menuHold.dispose()
		});
	};

	/**
	 * Opens the actions menu from the actions button.
	 */
	const onActionsClick = () => {
		// Guard: if the ref isn't set, we have no anchor for the menu, so do nothing.
		if (actionsButtonRef.current) {
			void showActionsMenu(actionsButtonRef.current);
		}
	};

	/**
	 * Opens the actions menu from a right-click anywhere on the row.
	 */
	const onContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
		// Guard: if the ref isn't set, we have no anchor for the menu, so do nothing.
		if (!rowRef.current) {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		void showActionsMenu(rowRef.current, { clientX: e.clientX, clientY: e.clientY });
	};

	// The connected indicator's label, used as both its tooltip and its accessible name.
	const connectedLabel = localize('positron.dataConnections.connected', "Connected");

	// The discovered badge's label, used as both its tooltip and its accessible name.
	const discoveredLabel = localize(
		'positron.dataConnections.discovered',
		"Detected from this computer's configuration. Save it to keep and edit it."
	);

	// The actions button's label, used as both its hover and its accessible name.
	const actionsLabel = localize('positron.dataConnections.actions', "Actions");

	/**
	 * Shows the actions button's hover.
	 */
	const onActionsMouseEnter = () => {
		// Guard: if the ref isn't set, we have nothing to anchor the hover to.
		if (actionsButtonRef.current) {
			actionsHoveredRef.current = true;
			hoverManager.showHover(actionsButtonRef.current, actionsLabel);
		}
	};

	/**
	 * Hides the actions button's hover.
	 */
	const onActionsMouseLeave = () => {
		actionsHoveredRef.current = false;
		hoverManager.hideHover();
	};

	// The driver's own logo tells a Snowflake row from a Databricks row at a glance, which the
	// label alone often cannot: a detected connection's label is its description, not its driver.
	// A saved profile carries the icon it was created with; a detected one, or a profile saved
	// before its driver had an icon, asks the driver. Both are base64-encoded SVG.
	const driverIconSvg = profile.driverMetadata.iconSvg
		|| positronDataConnectionsService.driverManager.getDriver(profile.driverMetadata.id)?.metadata.iconSvg;

	// Render.
	return (
		// The row is a presentational element inside a tree that owns focus and keyboard
		// navigation; right-click is a pointer affordance for the actions menu, which the
		// keyboard-reachable actions button also opens. Matches VS Code's tree behavior.
		// eslint-disable-next-line jsx-a11y/no-static-element-interactions
		<div ref={rowRef} className='data-connection-entry-row' onContextMenu={onContextMenu}>
			{driverIconSvg ? (
				<img
					alt={profile.driverMetadata.name}
					className='data-connection-entry-icon driver-icon'
					src={`data:image/svg+xml;base64,${driverIconSvg}`}
					title={profile.driverMetadata.name}
				/>
			) : (
				<div className='codicon codicon-positron-db-database data-connection-entry-icon' title={profile.driverMetadata.name} />
			)}
			<div className='data-connection-entry-text'>
				{profile.connectionName}
				{' · '}
				{/*
					A discovered connection's summary ("localhost:5432/pagila") says more than the
					driver name would: every discovered row in the pane comes from the same driver,
					so the name is the one thing that cannot tell them apart.
				*/}
				{(profile.discovered && profile.description) || profile.driverMetadata.name}
			</div>
			{profile.discovered && !isRuntime && (
				// Marks a connection the machine's own configuration provides rather than one the
				// user saved, so it is clear why it is there and why it offers Save over Remove. A
				// runtime row is not detected from configuration; its description names its session.
				<div
					aria-label={discoveredLabel}
					className='data-connection-entry-discovered'
					title={discoveredLabel}
				>
					{localize('positron.dataConnections.discoveredBadge', "Detected")}
				</div>
			)}
			{entry.instance ? (
				// Shown whenever the profile has a live connection, including while the entry is
				// collapsed -- collapsing does not necessarily disconnect, so this is how the user
				// tells a live connection from a saved-but-closed one.
				<div
					aria-label={connectedLabel}
					className='data-connection-entry-connected'
					role='img'
					title={connectedLabel}
				/>
			) : (
				// Every row reserves the dot's slot, so the dot and the badge before it each hold
				// one column down the pane whether or not a given row is connected.
				<div aria-hidden='true' className='data-connection-entry-connected disconnected' />
			)}
			<button
				ref={actionsButtonRef}
				aria-label={actionsLabel}
				className='data-connection-entry-actions'
				onClick={onActionsClick}
				onMouseEnter={onActionsMouseEnter}
				onMouseLeave={onActionsMouseLeave}
			>
				<div className='codicon codicon-ellipsis' />
			</button>
		</div>
	);
};
