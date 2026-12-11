/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import * as positron from 'positron';
import * as vscode from 'vscode';
import { compileExclusionPatterns, ExclusionMatcher, isPathExcluded } from './exclusionPatterns.js';
import { isSuggestionsAllowed } from './gateState.js';
import { isEnabledForLanguage, LanguageEnablement } from './languageEnablement.js';

/** Positron's AI main switch. */
const AI_ENABLED_KEY = 'ai.enabled';

/** Turns completions on or off per language. */
const ENABLED_KEY = 'copilotCompletions.enabled';

/** The provider catalog id for GitHub Copilot. */
const COPILOT_PROVIDER_ID = 'copilot';

/**
 * Tracks whether Copilot suggestions may be served: true only when Positron's
 * AI main switch (`ai.enabled`) is on, the provider catalog enables the
 * 'copilot' provider, and `copilotCompletions.enabled` leaves at least one
 * language on.
 *
 * The catalog enablement is read asynchronously and starts unknown, which
 * counts as off, so a Copilot provider disabled in providers.json never
 * serves a suggestion during the in-flight first read.
 */
export class CopilotSuggestionsGate implements vscode.Disposable {
	private readonly _disposables: vscode.Disposable[] = [];
	private readonly _onDidChange = new vscode.EventEmitter<void>();
	/** Fires when {@link allowed} or {@link isEnabledFor} may have changed. */
	readonly onDidChange = this._onDidChange.event;

	/** Unknown until the first read succeeds or the enablement changes. */
	private _providerEnabled: boolean | undefined;
	private _ready = false;
	private readonly _whenReady: Promise<void>;
	private _resolveReady!: () => void;

	constructor(log: vscode.LogOutputChannel) {
		this._disposables.push(this._onDidChange);
		this._whenReady = new Promise<void>(resolve => this._resolveReady = resolve);

		positron.ai.isProviderEnabled(COPILOT_PROVIDER_ID).then(
			enabled => {
				this._providerEnabled = enabled;
				this.markReady();
				this._onDidChange.fire();
			},
			err => {
				// Fail closed: leave Copilot suggestions off. A later enablement
				// change corrects it via the listener below.
				log.error(`Failed to read Copilot provider enablement; leaving suggestions disabled: ${err}`);
				this.markReady();
				this._onDidChange.fire();
			}
		);

		this._disposables.push(
			positron.ai.onDidChangeProviderEnablement(e => {
				if (e.id === COPILOT_PROVIDER_ID) {
					this._providerEnabled = e.enabled;
					this.markReady();
					this._onDidChange.fire();
				}
			}),
			vscode.workspace.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration(AI_ENABLED_KEY) || e.affectsConfiguration(ENABLED_KEY)) {
					this._onDidChange.fire();
				}
			}),
		);
	}

	/** Whether suggestions are allowed right now. Read live; never cached. */
	get allowed(): boolean {
		const config = vscode.workspace.getConfiguration();
		return isSuggestionsAllowed({
			aiEnabled: config.get<boolean>(AI_ENABLED_KEY),
			providerEnabled: this._providerEnabled,
			languageConfig: config.get<LanguageEnablement>(ENABLED_KEY),
		});
	}

	/**
	 * Whether `copilotCompletions.enabled` turns completions on for this
	 * document. Read live; never cached. Says nothing about the rest of the
	 * gate: check {@link allowed} too.
	 */
	isEnabledFor(document: vscode.TextDocument): boolean {
		const config = vscode.workspace.getConfiguration().get<LanguageEnablement>(ENABLED_KEY);
		// From the URI path, not `document.fileName`, which uses backslashes on Windows.
		return isEnabledForLanguage(config, document.languageId, path.posix.basename(document.uri.path));
	}

	/**
	 * Whether the first read of the provider enablement has finished. Until
	 * then `allowed` is false whatever the settings say, and `onDidChange`
	 * fires once the read finishes.
	 */
	get ready(): boolean {
		return this._ready;
	}

	/**
	 * Resolves once the first read of the provider enablement has settled,
	 * whether it succeeded or failed. Commands wait for it so they don't
	 * report "turned off" only because the read hasn't answered yet.
	 */
	whenReady(): Promise<void> {
		return this._whenReady;
	}

	private markReady(): void {
		this._ready = true;
		this._resolveReady();
	}

	dispose(): void {
		this._disposables.forEach(d => d.dispose());
	}
}

const AI_EXCLUDES_KEY = 'positron.assistant.aiExcludes';
/** Deprecated predecessor of {@link AI_EXCLUDES_KEY}, honored as a migration aid. */
const INLINE_COMPLETION_EXCLUDES_KEY = 'positron.assistant.inlineCompletionExcludes';

/**
 * Which documents are excluded from all AI features. Excluded documents are
 * never sent to the language server.
 *
 * Mirrors core's `isFileExcludedFromAI` (chat/browser/tools/utils.ts): reads
 * `positron.assistant.aiExcludes`, falling back to the deprecated
 * `positron.assistant.inlineCompletionExcludes` only when the user set that
 * one and not `aiExcludes`. Patterns without a '/' match the basename.
 *
 * The patterns are compiled once and recompiled when either setting changes,
 * since the check runs on every keystroke. Invalid entries are skipped and
 * logged rather than failing the whole setting.
 */
export class AIExclusions implements vscode.Disposable {
	private readonly _disposables: vscode.Disposable[] = [];
	private readonly _onDidChange = new vscode.EventEmitter<void>();
	/** Fires after the patterns change, once {@link isExcluded} reflects them. */
	readonly onDidChange = this._onDidChange.event;

	private _matchers: ExclusionMatcher[];

	constructor(private readonly _log: vscode.LogOutputChannel) {
		this._matchers = this.compile();
		this._disposables.push(
			this._onDidChange,
			vscode.workspace.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration(AI_EXCLUDES_KEY) || e.affectsConfiguration(INLINE_COMPLETION_EXCLUDES_KEY)) {
					this._matchers = this.compile();
					this._onDidChange.fire();
				}
			}),
		);
	}

	private compile(): ExclusionMatcher[] {
		const config = vscode.workspace.getConfiguration();
		// `inspect` separates user-written values from the contributed default.
		// An empty array is still a user value ("exclude nothing").
		const aiInspect = config.inspect<unknown>(AI_EXCLUDES_KEY);
		const inlineInspect = config.inspect<unknown>(INLINE_COMPLETION_EXCLUDES_KEY);
		const aiSetByUser = aiInspect?.globalValue !== undefined || aiInspect?.workspaceValue !== undefined;
		const inlineSetByUser = inlineInspect?.globalValue !== undefined || inlineInspect?.workspaceValue !== undefined;
		const key = !aiSetByUser && inlineSetByUser ? INLINE_COMPLETION_EXCLUDES_KEY : AI_EXCLUDES_KEY;
		const { matchers, problems } = compileExclusionPatterns(config.get<unknown>(key));
		for (const problem of problems) {
			this._log.warn(`${key}: ${problem}`);
		}
		return matchers;
	}

	/** Whether the document at `uri` is excluded from AI features. */
	isExcluded(uri: vscode.Uri): boolean {
		return isPathExcluded(this._matchers, uri.path);
	}

	dispose(): void {
		this._disposables.forEach(d => d.dispose());
	}
}
