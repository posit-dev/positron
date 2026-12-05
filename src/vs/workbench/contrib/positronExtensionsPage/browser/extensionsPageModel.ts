/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { IPagedModel, PagedModel } from '../../../../base/common/paging.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { ExtensionState, IExtension, IExtensionsWorkbenchService } from '../../extensions/common/extensions.js';

/**
 * What the Extensions page's list half shows.
 */
export type ExtensionsPageState =
	// A query is running and nothing has come back yet.
	| { readonly kind: 'loading' }
	// The query found extensions.
	| { readonly kind: 'results'; readonly model: IPagedModel<IExtension> }
	// The query found nothing, or failed. The message says which.
	| { readonly kind: 'message'; readonly message: string };

/**
 * ExtensionsPageModel class.
 * Runs the Extensions page's queries. With no search text, it lists the installed extensions, and
 * lists them again when one is installed or uninstalled. With search text, it searches the
 * Marketplace. A newer query cancels an older one, so a slow search never replaces the results of
 * the one the user typed after it.
 */
export class ExtensionsPageModel extends Disposable {
	private readonly _onDidChangeEmitter = this._register(new Emitter<ExtensionsPageState>());

	/**
	 * Cancels the query in flight when a newer one starts.
	 */
	private _querySource?: CancellationTokenSource;

	private _text = '';
	private _state: ExtensionsPageState = { kind: 'loading' };

	/**
	 * Constructor.
	 * @param _extensionsWorkbenchService The extensions workbench service.
	 */
	constructor(private readonly _extensionsWorkbenchService: IExtensionsWorkbenchService) {
		super();
		this._register(toDisposable(() => this._querySource?.dispose(true)));

		// An install or uninstall changes the installed list. An extension that is only changing
		// state on the way (installing, uninstalling) is left until it settles. A change with no
		// extension is skipped: queryLocal fires one itself, so refreshing on it would cancel the
		// query that fired it and start another, and the list would never load.
		this._register(Event.filter(
			this._extensionsWorkbenchService.onChange,
			extension => extension !== undefined && (extension.state === ExtensionState.Installed || extension.state === ExtensionState.Uninstalled)
		)(() => {
			if (this._text === '') {
				void this._run();
			}
		}));
	}

	/**
	 * Fires with the new state when the list half should change.
	 */
	readonly onDidChange: Event<ExtensionsPageState> = this._onDidChangeEmitter.event;

	/**
	 * Gets what the list half shows now.
	 */
	get state(): ExtensionsPageState {
		return this._state;
	}

	/**
	 * Gets the search text.
	 */
	get text(): string {
		return this._text;
	}

	/**
	 * Sets the search text and runs the query for it. Empty text lists the installed extensions.
	 * @param text The search text.
	 */
	async setText(text: string): Promise<void> {
		this._text = text.trim();
		await this._run();
	}

	/**
	 * Runs the query for the current search text, cancelling any query still in flight.
	 */
	private async _run(): Promise<void> {
		this._querySource?.dispose(true);
		const source = this._querySource = new CancellationTokenSource();
		const token = source.token;
		const text = this._text;

		// Only a first load shows the loading state. A refresh keeps the old list until the new one
		// arrives, so the list does not flash empty after an uninstall.
		if (this._state.kind !== 'results') {
			this._setState({ kind: 'loading' });
		}

		let state: ExtensionsPageState;
		try {
			if (text === '') {
				const installed = (await this._extensionsWorkbenchService.queryLocal())
					.filter(extension => !extension.isBuiltin)
					.sort((a, b) => a.displayName.localeCompare(b.displayName));
				state = installed.length > 0
					? { kind: 'results', model: new PagedModel(installed) }
					: { kind: 'message', message: localize('positron.extensionsPage.noInstalled', "No extensions installed. Search the Marketplace to find one.") };
			} else {
				const pager = await this._extensionsWorkbenchService.queryGallery({ text }, token);
				state = pager.total > 0
					? { kind: 'results', model: new PagedModel(pager) }
					: { kind: 'message', message: localize('positron.extensionsPage.noResults', "No extensions found for '{0}'.", text) };
			}
		} catch (error) {
			if (token.isCancellationRequested || isCancellationError(error)) {
				return;
			}
			state = text === ''
				? { kind: 'message', message: localize('positron.extensionsPage.installedFailed', "Cannot list the installed extensions.") }
				: { kind: 'message', message: localize('positron.extensionsPage.offline', "Cannot reach the Marketplace.") };
		}

		// A newer query started while this one ran. Its result wins.
		if (token.isCancellationRequested) {
			return;
		}
		this._setState(state);
	}

	private _setState(state: ExtensionsPageState): void {
		this._state = state;
		this._onDidChangeEmitter.fire(state);
	}
}
