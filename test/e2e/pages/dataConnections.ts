/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import test, { expect, Locator } from '@playwright/test';
import { Code } from '../infra/code';
import { QuickAccess } from './quickaccess';
import { fillSecretValue } from '../utils/secretInput.js';

// The focus command for the Data Connections view (gated behind `dataConnections.enabled`).
const DATA_CONNECTIONS_VIEW_FOCUS_COMMAND = 'workbench.panel.positronDataConnections.focus';

// The "Add Data Connection" -> "Configure Data Connection" dialog and its surrounding modal.
const MODAL_DIALOG = '.positron-dynamic-modal-dialog-box';
const PARAMETER_FIELD = '.parameter-field';
const MECHANISM_CARD = '.mechanism-card';
const DATA_CONNECTION_ENTRY_ROW = '.data-connection-entry-row';

// Badge on a connection discovered from the machine's ODBC configuration (odbc.ini) rather than one
// the user saved. See `dataConnectionEntryRow.tsx`.
const DISCOVERED_BADGE = '.data-connection-entry-discovered';

// The "Connect With" dialog, opened from a connection entry's Actions menu.
const CONNECT_WITH_DIALOG_CONTENT = '.connect-data-connection-with';
const CUSTOM_CONTEXT_MENU_ITEMS = '.custom-context-menu-items';

// Tree row selectors. The tree renders inside a virtualized data grid; each row exposes a twisty
// button (aria-label "Expand" when collapsed) and a content area holding the node label.
const TREE_ROW = '.positron-tree-row';
const TREE_TWISTY_COLLAPSED = '.positron-tree-twisty-collapsed';
const TREE_TWISTY_EXPANDED = '.positron-tree-twisty-expanded';

// The container that hosts the connection tree, and the virtualized grid inside it. The grid renders
// only the rows that fit in the viewport (no overscan), so rows below the fold are absent from the
// DOM until scrolled into view.
const TREE_CONTAINER = '#data-connection-profiles-list';
const TREE_WAFFLE = `${TREE_CONTAINER} .data-grid-waffle`;

// Version (pin bundle) nodes render with the history codicon; the active bundle carries an "active"
// type badge. Scoped to the tree container so the icon can't collide with history icons elsewhere in
// the workbench.
const VERSION_ROW = `${TREE_CONTAINER} ${TREE_ROW}:has(.codicon-history)`;
const NODE_TYPE_BADGE = '.data-connection-node-type';

/**
 * The subset of node kinds a caller can disambiguate on, mapped to the codicon class the row renders
 * for that kind (see `dataConnectionNodeRow.tsx`). Two nodes can share a label across levels (e.g. a
 * Redshift database and a table both named `flights`); passing a kind narrows the exact-text match to
 * the row with the matching icon.
 */
export type DataConnectionNodeKind = 'database' | 'schema' | 'table' | 'view' | 'semantic-view' | 'logical-table' | 'time-dimension' | 'metric';
const NODE_KIND_ICON: Record<DataConnectionNodeKind, string> = {
	database: 'codicon-positron-db-database',
	schema: 'codicon-positron-db-schema',
	table: 'codicon-positron-db-table',
	view: 'codicon-positron-db-view',
	'semantic-view': 'codicon-type-hierarchy',
	'logical-table': 'codicon-positron-db-table',
	'time-dimension': 'codicon-calendar',
	metric: 'codicon-graph',
};

// The details editor a node with details opens (see `dataConnectionNodeDetailsPage.tsx`).
const DETAILS_PAGE = '.data-connection-node-details-page';
const DETAILS_NAME = '.data-connection-node-details-name';
const DETAILS_DESCRIPTION = '.data-connection-node-details-description';
const DETAILS_CODE = '.data-connection-node-details-code';
const DETAILS_OPEN = '.data-connection-node-details-open';

/**
 * Reusable Positron Data Connections panel functionality for tests to leverage.
 *
 * Covers the panel gated behind the `dataConnections.enabled` setting: opening the view, adding a
 * connection through the new-connection flow (select provider -> configure -> save), and asserting
 * the resulting profile shows up in the tree.
 */
export class DataConnections {

	addConnectionButton: Locator;
	dialog: Locator;
	saveButton: Locator;
	nextButton: Locator;
	connectionEntries: Locator;
	connectWithDialog: Locator;

	/**
	 * Optional override (in ms) for the built-in waits in this page object. Slow backends need more
	 * than the global 15s expect timeout: a serverless Redshift workgroup can cold-start on the first
	 * connect, and each tree expansion issues a metadata query that may be slow to return. Set this
	 * once (e.g. in `beforeAll`) to widen every wait for connecting, expanding, and node assertions.
	 * Leave undefined to use Playwright's default expect timeout.
	 */
	actionTimeout?: number;

	constructor(private code: Code, private quickaccess: QuickAccess) {
		const page = code.driver.currentPage;
		this.addConnectionButton = page.locator('.codicon-positron-add-connection');
		this.dialog = page.locator(MODAL_DIALOG);
		this.saveButton = this.dialog.getByRole('button', { name: 'Save' });
		this.nextButton = this.dialog.getByRole('button', { name: 'Next' });
		this.connectionEntries = page.locator(DATA_CONNECTION_ENTRY_ROW);
		this.connectWithDialog = page.locator('.positron-dynamic-modal-dialog-box-container')
			.filter({ has: page.locator(CONNECT_WITH_DIALOG_CONTENT) });
	}

	/**
	 * Focuses the Data Connections view. Requires `dataConnections.enabled` to be true.
	 */
	async openDataConnectionsView(): Promise<void> {
		await this.quickaccess.runCommand(DATA_CONNECTIONS_VIEW_FOCUS_COMMAND);
		await expect(this.addConnectionButton).toBeVisible();
	}

	/**
	 * Opens the new-connection flow by clicking the Add Connection action.
	 */
	async clickAddConnection(): Promise<void> {
		await this.addConnectionButton.click();
		await expect(this.dialog).toBeVisible();
	}

	/**
	 * The provider row's Connect button in the "Add Data Connection" dialog. Keyed off the button's
	 * exact accessible name rather than the row's text, because the row renders the driver's
	 * description too: filtering rows on a substring of 'ODBC' would also match every per-database
	 * ODBC driver, which describe themselves as "Connect to a {name} database over ODBC".
	 * @param providerName The driver name shown on the provider row, e.g. 'PostgreSQL'.
	 */
	private providerConnectButton(providerName: string): Locator {
		return this.dialog.getByRole('button', { name: `Connect to ${providerName}`, exact: true });
	}

	/**
	 * Asserts that a provider's row is present in the "Add Data Connection" dialog.
	 * @param providerName The driver name shown on the provider row, e.g. 'PostgreSQL'.
	 */
	async expectProviderVisible(providerName: string): Promise<void> {
		await expect(this.providerConnectButton(providerName)).toBeVisible();
	}

	/**
	 * Selects a provider in the "Add Data Connection" dialog and advances to the configure step.
	 * @param providerName The driver name shown on the provider row, e.g. 'PostgreSQL'.
	 */
	async selectProvider(providerName: string): Promise<void> {
		await test.step(`Select provider: ${providerName}`, async () => {
			// The row's own Connect button advances the flow; the dialog has no Next button.
			await this.providerConnectButton(providerName).click();
		});
	}

	/**
	 * Selects a connection mechanism in the "Select how to connect" dialog and advances to the
	 * configure step. This dialog only appears for providers that expose more than one mechanism.
	 * @param mechanismLabel The label shown on the mechanism card, e.g. 'User & Password'.
	 */
	async selectConnectionMechanism(mechanismLabel: string): Promise<void> {
		await test.step(`Select connection mechanism: ${mechanismLabel}`, async () => {
			await this.dialog.locator(MECHANISM_CARD)
				.filter({ has: this.code.driver.currentPage.getByText(mechanismLabel, { exact: true }) })
				.click();
			await this.nextButton.click();
		});
	}

	/**
	 * Fills the connection form fields in the "Configure Database" dialog. Labels (e.g. 'Connection
	 * Name', 'Host', 'Port', 'Database', 'User', 'Password') map to the text to enter. Pass an object
	 * for plain string labels, or an array of `[label, value]` entries when a label needs a RegExp
	 * (e.g. `/^User/` to match a field rendered with an "(optional)" suffix). Note that `exact` is
	 * ignored for RegExp matchers, so anchor the pattern yourself.
	 * @param fields A map of field label to value, as an object or an array of entries.
	 */
	async fillConnectionInputs(fields: Record<string, string> | [string | RegExp, string][]): Promise<void> {
		const entries = Array.isArray(fields) ? fields : Object.entries(fields);
		await test.step('Fill connection inputs', async () => {
			for (const [label, value] of entries) {
				await this.connectionInput(label).fill(value);
			}
		});
	}

	/**
	 * Fills one secret field (password, API key) of the "Configure Database" dialog without putting
	 * the value in a step title, which {@link fillConnectionInputs} would do.
	 */
	async fillSecretConnectionInput(label: string | RegExp, value: string): Promise<void> {
		await test.step('Fill secret connection input', async () => {
			await fillSecretValue(this.connectionInput(label), value);
		});
	}

	private connectionInput(label: string | RegExp): Locator {
		return this.dialog.locator(PARAMETER_FIELD).filter({
			has: this.code.driver.currentPage.getByText(label, { exact: true })
		}).locator('.parameter-input');
	}

	/**
	 * Picks a value in an Option-type field of the "Configure Database" dialog. Option parameters
	 * render as a native select rather than a text input, so {@link fillConnectionInputs} cannot set
	 * them.
	 * @param label The field label, e.g. 'Connection'.
	 * @param value The option to select.
	 */
	async selectConnectionOption(label: string, value: string): Promise<void> {
		await test.step(`Select ${label}: ${value}`, async () => {
			const field = this.dialog.locator(PARAMETER_FIELD).filter({
				has: this.code.driver.currentPage.getByText(label, { exact: true })
			});
			await field.locator('.parameter-select').selectOption(value);
		});
	}

	/**
	 * Saves the connection in the "Configure Database" dialog and waits for it to close.
	 */
	async save(): Promise<void> {
		await this.saveButton.click();
		// Saving opens the live connection, so this wait spans the backend connect (a cold-starting
		// serverless workgroup can take a while); honor actionTimeout when set.
		await expect(this.dialog).toBeHidden({ timeout: this.actionTimeout });
	}

	/**
	 * Clicks Save in the "Configure Database" dialog and asserts that the driver rejects a field: the
	 * dialog stays open and shows the validation message beneath that field.
	 * @param label The field label, e.g. 'Host'.
	 * @param message The validation message, or a pattern for it.
	 */
	async saveAndExpectFieldError(label: string | RegExp, message: string | RegExp): Promise<void> {
		await test.step(`Save and expect a validation error on ${label}`, async () => {
			await this.saveButton.click();
			const field = this.dialog.locator(PARAMETER_FIELD).filter({
				has: this.code.driver.currentPage.getByText(label, { exact: true })
			});
			await expect(field.getByRole('alert')).toContainText(message, { timeout: this.actionTimeout });
		});
	}

	/**
	 * Closes the new-connection dialog via its Cancel action, without saving.
	 */
	async cancel(): Promise<void> {
		await this.dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(this.dialog).toBeHidden({ timeout: this.actionTimeout });
	}

	/**
	 * Asserts that a connection profile is present in the tree.
	 * @param connectionName The connection name shown in the tree, or a pattern for the entry's text.
	 */
	async expectConnectionInTree(connectionName: string | RegExp): Promise<void> {
		await expect(
			this.connectionEntries.filter({ hasText: connectionName })
		).toBeVisible({ timeout: this.actionTimeout });
	}

	/**
	 * Asserts that a connection profile is present in the tree and badged "Detected": one the
	 * machine's ODBC configuration provides, rather than one the user saved. Asserting the badge
	 * (not just the row) is what distinguishes a discovery from a saved connection of the same name.
	 * @param connectionName The connection name shown in the tree, i.e. the DSN name.
	 */
	async expectConnectionDetected(connectionName: string): Promise<void> {
		const row = this.connectionEntries.filter({ hasText: connectionName });
		await expect(row).toBeVisible({ timeout: this.actionTimeout });
		await expect(row.locator(DISCOVERED_BADGE)).toBeVisible({ timeout: this.actionTimeout });
	}

	/**
	 * Opens the "Connect With" dialog for a connection's language, via the connection entry's
	 * Actions menu.
	 * @param connectionName The connection name shown in the tree.
	 * @param languageName The connect-with menu item label, e.g. 'Python', 'R', 'SQL'.
	 */
	async openConnectWith(connectionName: string, languageName: string): Promise<void> {
		await test.step(`Open Connect With ${languageName} for ${connectionName}`, async () => {
			const row = this.connectionEntries.filter({ hasText: connectionName });
			await this.revealNode(row);
			await expect(row).toBeVisible();
			await row.getByRole('button', { name: 'Actions' }).click();

			const menu = this.code.driver.currentPage.locator(CUSTOM_CONTEXT_MENU_ITEMS);
			await expect(menu).toBeVisible();
			await menu.locator('.custom-context-menu-item', {
				has: this.code.driver.currentPage.locator('.title', { hasText: new RegExp(`^${languageName}$`) })
			}).click();

			await expect(this.connectWithDialog).toBeVisible();
		});
	}

	/**
	 * Selects an item from a connection entry's Actions menu, e.g. 'Refresh' or 'Disconnect'.
	 * @param connectionName The connection name shown in the tree.
	 * @param menuItem The menu item's title.
	 */
	async selectConnectionMenuItem(connectionName: string, menuItem: string): Promise<void> {
		await test.step(`Select ${menuItem} on connection: ${connectionName}`, async () => {
			const page = this.code.driver.currentPage;
			const row = this.connectionEntries.filter({ hasText: connectionName });
			await this.revealNode(row);
			await expect(row).toBeVisible();
			await row.getByRole('button', { name: 'Actions' }).click();

			const menu = page.locator(CUSTOM_CONTEXT_MENU_ITEMS);
			await expect(menu).toBeVisible();
			await menu.locator('.custom-context-menu-item', {
				has: page.locator('.title', { hasText: new RegExp(`^${menuItem}$`) })
			}).click();
			await expect(menu).toBeHidden();
		});
	}

	/**
	 * Asserts that no connection entry with the given name is in the tree.
	 * @param connectionName The connection name shown in the tree.
	 */
	async expectConnectionAbsent(connectionName: string): Promise<void> {
		await expect(this.connectionEntries.filter({ hasText: connectionName })).toHaveCount(0);
	}

	/**
	 * Selects a connection code variant (e.g. a package like 'SQLAlchemy') by its label in the
	 * open Connect With dialog.
	 * @param label The variant's label.
	 */
	async selectConnectionCodeVariant(label: string): Promise<void> {
		await test.step(`Select connection code variant: ${label}`, async () => {
			await this.connectWithDialog.getByRole('option', { name: label }).click();
		});
	}

	/**
	 * Asserts that the given connection code variant is currently selected in the open Connect
	 * With dialog.
	 * @param label The variant's label.
	 */
	async expectConnectionCodeVariantSelected(label: string): Promise<void> {
		await expect(this.connectWithDialog.getByRole('option', { name: label })).toHaveAttribute('aria-selected', 'true');
	}

	/**
	 * Copies the code of the open Connect With dialog to the clipboard. Copy also closes the dialog.
	 */
	async copyConnectionCode(): Promise<void> {
		await this.connectWithDialog.getByRole('button', { name: 'Copy' }).click();
		await expect(this.connectWithDialog).toBeHidden({ timeout: this.actionTimeout });
	}

	/**
	 * Closes the open Connect With dialog via its Cancel action.
	 */
	async closeConnectWith(): Promise<void> {
		await this.connectWithDialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(this.connectWithDialog).toBeHidden();
	}

	/**
	 * Returns the tree row whose node label exactly matches the given text. Exact matching avoids
	 * false matches between names that share a substring (e.g. 'actor' vs 'actor_info'). Pass a
	 * `kind` to further narrow the match by node icon when the same label appears at more than one
	 * level (e.g. a Redshift database and a table both named 'flights').
	 * @param label The node label, e.g. 'Schemas', 'public', 'Tables', 'actor'. A RegExp matches
	 * a label that varies by environment.
	 * @param kind Optional node kind to disambiguate rows that share a label.
	 */
	private treeRow(label: string | RegExp, kind?: DataConnectionNodeKind): Locator {
		const page = this.code.driver.currentPage;
		let row = page.locator(TREE_ROW).filter({ has: page.getByText(label, { exact: true }) });
		if (kind) {
			row = row.filter({ has: page.locator(`.${NODE_KIND_ICON[kind]}`) });
		}
		return row;
	}

	/**
	 * Expands a row's twisty, if it is currently collapsed. No-op if already expanded (toggling an
	 * expanded twisty would collapse it). Waits for the twisty to leave the collapsed state so child
	 * rows have begun loading before returning.
	 *
	 * Uses `dispatchEvent('click')` rather than `click()`: the tree renders inside a virtualized
	 * data grid that uses `clip-path` (not native scrolling) and absolutely-positioned rows. A
	 * coordinate-based `click()` on a row pushed below the clip edge lands on whichever row is
	 * visually there, toggling the wrong node. Dispatching the event directly fires the twisty's
	 * onClick handler on the correct element regardless of its scroll position.
	 */
	private async expandRow(row: Locator, label: string): Promise<void> {
		await test.step(`Expand node: ${label}`, async () => {
			// Reveal the row before acting on it. The grid renders no overscan, so a row below the
			// fold is absent from the DOM entirely -- which happens for a deep node in a short panel
			// (e.g. a Redshift table, one level below Postgres's because of the extra Databases node).
			// revealNode scrolls it into the rendered range (or back to the top if it is a child still
			// loading after its parent expanded); toBeVisible then waits for that load to finish before
			// we click its twisty.
			await this.revealNode(row);
			await expect(row).toBeVisible({ timeout: this.actionTimeout });

			const collapsedTwisty = row.locator(TREE_TWISTY_COLLAPSED);
			if (await collapsedTwisty.count() > 0) {
				await collapsedTwisty.first().dispatchEvent('click');
				// Children load asynchronously (a metadata query) after the twisty is clicked, so this
				// wait can span a slow backend response; honor actionTimeout when set.
				await expect(row.locator(TREE_TWISTY_COLLAPSED)).toHaveCount(0, { timeout: this.actionTimeout });
			}
		});
	}

	/**
	 * Expands the root connection entry, opening the live connection.
	 * @param connectionName The connection name shown in the tree.
	 */
	async expandConnection(connectionName: string): Promise<void> {
		const row = this.code.driver.currentPage.locator(TREE_ROW)
			.filter({ has: this.connectionEntries.filter({ hasText: connectionName }) });
		await this.expandRow(row, connectionName);
	}

	/**
	 * Collapses the root connection entry, removing its subtree from the grid. Use when a suite
	 * drives more than one connection: node labels such as 'Databases' repeat under every expanded
	 * connection, and the label-based lookups above are strict. No-op if already collapsed.
	 * @param connectionName The connection name shown in the tree.
	 */
	async collapseConnection(connectionName: string): Promise<void> {
		await test.step(`Collapse connection: ${connectionName}`, async () => {
			const row = this.code.driver.currentPage.locator(TREE_ROW)
				.filter({ has: this.connectionEntries.filter({ hasText: connectionName }) });
			// revealNode can return before the row renders; checking the twisty then would see none
			// and skip the collapse.
			await this.revealNode(row);
			await expect(row).toBeVisible({ timeout: this.actionTimeout });
			const expandedTwisty = row.locator(TREE_TWISTY_EXPANDED);
			if (await expandedTwisty.count() > 0) {
				await expandedTwisty.first().dispatchEvent('click');
				await expect(row.locator(TREE_TWISTY_COLLAPSED)).toHaveCount(1);
			}
		});
	}

	/**
	 * Expands a tree node by its label.
	 * @param label The node label to expand, e.g. 'Schemas', 'public', 'Tables', 'Views', or a
	 * RegExp for a label that varies by environment.
	 * @param kind Optional node kind to disambiguate rows that share a label (see {@link treeRow}).
	 */
	async expandNode(label: string | RegExp, kind?: DataConnectionNodeKind): Promise<void> {
		await this.expandRow(this.treeRow(label, kind), String(label));
	}

	/**
	 * Double-clicks a previewable node (table, view, or column) to open it in the Data Explorer.
	 * Reveals the row first so it is rendered, then dispatches the dblclick event directly on the
	 * node row. Like {@link expandRow}, this uses `dispatchEvent` rather than a coordinate-based
	 * click because the tree is a virtualized grid with absolutely-positioned rows.
	 * @param label The node label, e.g. 'actor' or 'first_name'.
	 * @param kind Optional node kind to disambiguate rows that share a label (see {@link treeRow}).
	 */
	async doubleClickNode(label: string, kind?: DataConnectionNodeKind): Promise<void> {
		await test.step(`Double-click node: ${label}`, async () => {
			const row = this.treeRow(label, kind);
			await this.revealNode(row);
			await expect(row).toBeVisible({ timeout: this.actionTimeout });
			await row.locator('.data-connection-node-row').dispatchEvent('dblclick');
		});
	}

	/**
	 * Single-clicks a node to open its details editor in preview mode. Dispatched like
	 * {@link doubleClickNode}, with `detail: 1` because the row only opens details on the first click
	 * of a sequence, and a dispatched event's detail is otherwise 0.
	 * @param label The node label, e.g. 'LOG_DT'.
	 * @param kind Optional node kind to disambiguate rows that share a label (see {@link treeRow}).
	 */
	async clickNode(label: string, kind?: DataConnectionNodeKind): Promise<void> {
		await test.step(`Click node: ${label}`, async () => {
			const row = this.treeRow(label, kind);
			await this.revealNode(row);
			await expect(row).toBeVisible({ timeout: this.actionTimeout });
			await row.locator('.data-connection-node-row').dispatchEvent('click', { detail: 1 });
		});
	}

	/**
	 * Right-clicks a node and selects an item from its context menu, e.g. 'Copy Path'. Both events are
	 * dispatched like {@link doubleClickNode}: a row past the grid's clip edge anchors the menu
	 * outside the viewport, where a coordinate-based click cannot reach it.
	 * @param label The node label.
	 * @param kind Optional node kind to disambiguate rows that share a label (see {@link treeRow}).
	 * @param menuItem The menu item's title.
	 */
	async selectNodeMenuItem(label: string, kind: DataConnectionNodeKind | undefined, menuItem: string): Promise<void> {
		await test.step(`Select ${menuItem} on node: ${label}`, async () => {
			const page = this.code.driver.currentPage;
			const row = this.treeRow(label, kind);
			await this.revealNode(row);
			await expect(row).toBeVisible({ timeout: this.actionTimeout });
			const node = row.locator('.data-connection-node-row');
			const box = await node.boundingBox();
			await node.dispatchEvent('contextmenu', {
				clientX: box ? box.x + box.width / 2 : 0,
				clientY: box ? box.y + box.height / 2 : 0,
			});

			const menu = page.locator(CUSTOM_CONTEXT_MENU_ITEMS);
			await expect(menu).toBeVisible();
			await menu.locator('.custom-context-menu-item', {
				has: page.locator('.title', { hasText: new RegExp(`^${menuItem}$`) })
			}).dispatchEvent('click');
			await expect(menu).toBeHidden();
		});
	}

	/**
	 * Presses Open in Data Explorer in the open details editor.
	 */
	async clickDetailsOpenInDataExplorer(): Promise<void> {
		await this.code.driver.currentPage.locator(DETAILS_PAGE).locator(DETAILS_OPEN).click();
	}

	/**
	 * Asserts that the details editor is showing the given node.
	 * @param name The node's name, shown as the page heading.
	 * @param description The description shown under the name, e.g. 'Semantic view'.
	 */
	async expectDetailsOpen(name: string, description: string): Promise<void> {
		const page = this.code.driver.currentPage.locator(DETAILS_PAGE);
		await expect(page.locator(DETAILS_NAME)).toHaveText(name, { timeout: this.actionTimeout });
		await expect(page.locator(DETAILS_DESCRIPTION)).toHaveText(description);
	}

	/**
	 * Selects a tab in the open details editor, e.g. 'Definition'.
	 * @param title The tab's title.
	 */
	async selectDetailsTab(title: string): Promise<void> {
		await this.code.driver.currentPage.locator(DETAILS_PAGE).getByRole('tab', { name: title }).click();
	}

	/**
	 * Asserts that the open details editor's visible content contains the given text.
	 * @param text The text, or a pattern for it.
	 */
	async expectDetailsToContain(text: string | RegExp): Promise<void> {
		await expect(this.code.driver.currentPage.locator(DETAILS_PAGE)).toContainText(text, { timeout: this.actionTimeout });
	}

	/**
	 * Asserts that a code block in the open details editor contains the given text.
	 * @param text The text, or a pattern for it.
	 */
	async expectDetailsCodeToContain(text: string | RegExp): Promise<void> {
		await expect(this.code.driver.currentPage.locator(DETAILS_PAGE).locator(DETAILS_CODE)).toContainText(text, { timeout: this.actionTimeout });
	}

	/**
	 * Scrolls the virtualized tree to the top by hovering the grid and wheeling up past the start
	 * (the offset is clamped to zero).
	 */
	private async scrollToTop(): Promise<void> {
		const page = this.code.driver.currentPage;
		await page.locator(TREE_WAFFLE).hover();
		await page.mouse.wheel(0, -100000);
	}

	/**
	 * Scrolls the virtualized tree until the given row is rendered. The grid renders no overscan, so
	 * a row below the fold is absent from the DOM; without this it would never become visible. Resets
	 * to the top first, then wheels down so the search is deterministic regardless of current scroll.
	 * Returns immediately if the row is already rendered.
	 */
	private async revealNode(row: Locator): Promise<void> {
		if (await row.count() > 0) {
			return;
		}

		const page = this.code.driver.currentPage;
		await this.scrollToTop();
		for (let i = 0; i < 60 && await row.count() === 0; i++) {
			await page.mouse.wheel(0, 200);
		}

		// If the scan reached the end without rendering the row, it is not below the fold -- it is a
		// child still loading after its parent expanded. Return to the top so it renders in the visible
		// range once the load completes (the nodes this drives all live near the top of the tree),
		// rather than being stranded off-screen where the scan left the grid scrolled to the bottom.
		if (await row.count() === 0) {
			await this.scrollToTop();
		}
	}

	/**
	 * Asserts that a tree node with the given label is visible, scrolling it into view if needed.
	 * @param label The node label.
	 * @param kind Optional node kind to disambiguate rows that share a label (see {@link treeRow}).
	 */
	async expectNodeVisible(label: string, kind?: DataConnectionNodeKind): Promise<void> {
		const row = this.treeRow(label, kind);
		await this.revealNode(row);
		await expect(row).toBeVisible({ timeout: this.actionTimeout });
	}

	/**
	 * Asserts that a tree node with the given label does not exist in the virtualized tree.
	 * Scans the tree first (see {@link revealNode}), so a matching row below the fold is not missed.
	 * @param label The node label.
	 * @param kind Optional node kind to disambiguate rows that share a label (see {@link treeRow}).
	 */
	async expectNodeAbsent(label: string, kind?: DataConnectionNodeKind): Promise<void> {
		const row = this.treeRow(label, kind);
		await this.revealNode(row);
		await expect(row, `Expected node "${label}" to be absent`).toHaveCount(0);
	}

	/**
	 * Asserts that a column node is visible with the expected name and data type.
	 * @param name The column name, e.g. 'actor_id'.
	 * @param dataType The column data type as shown in the tree, e.g. 'integer'.
	 */
	async expectColumn(name: string, dataType: string): Promise<void> {
		const row = this.treeRow(name);
		await this.revealNode(row);
		await expect(row).toBeVisible({ timeout: this.actionTimeout });
		await expect(row.locator(NODE_TYPE_BADGE)).toHaveText(dataType, { timeout: this.actionTimeout });
	}

	/**
	 * Asserts the number of version (pin bundle) nodes currently shown in the tree. Use after
	 * expanding a single pin so the count reflects that pin's versions. Version node labels are
	 * dynamic (creation time + bundle id), so tests key off the count and the active badge rather
	 * than exact names. Reveals a version row first so the count isn't taken while the expanded
	 * pin's versions are still below the virtualized fold.
	 * @param count The expected number of version nodes.
	 */
	async expectVersionCount(count: number): Promise<void> {
		const versionRows = this.code.driver.currentPage.locator(VERSION_ROW);
		await this.revealNode(versionRows.first());
		await expect(versionRows).toHaveCount(count);
	}

	/**
	 * Asserts that a version node badged "active" is visible: the pin's currently served bundle. This
	 * is the deterministic anchor on version nodes (their names carry a dynamic timestamp/bundle id),
	 * so it works against a real server where the version count is unknown. Reveals the row first, as
	 * an expanded pin's versions can sit below the fold.
	 */
	async expectActiveVersionVisible(): Promise<void> {
		const activeVersion = this.code.driver.currentPage.locator(VERSION_ROW)
			.filter({ has: this.code.driver.currentPage.locator(NODE_TYPE_BADGE, { hasText: 'active' }) });
		await this.revealNode(activeVersion);
		await expect(activeVersion).toBeVisible();
	}
}
