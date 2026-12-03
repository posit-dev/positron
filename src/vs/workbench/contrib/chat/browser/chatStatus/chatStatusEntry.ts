/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatStatus.css';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment, StatusbarEntryKind, ToggleTooltipCommand } from '../../../../services/statusbar/browser/statusbar.js';
import { ChatEntitlement, ChatEntitlementContextKeys, ChatEntitlementService, getQuotaReset, IChatEntitlementService, isProUser } from '../../../../services/chat/common/chatEntitlementService.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { disposableLongTimeout, disposableTimeout } from '../../../../../base/common/async.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { getCodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { IInlineCompletionsService } from '../../../../../editor/browser/services/inlineCompletionsService.js';

import { ChatStatusDashboard } from './chatStatusDashboard.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { $ as h, disposableWindowInterval, getWindow } from '../../../../../base/browser/dom.js';
import { isNewUser, SHOW_CHAT_STATUS_DASHBOARD_COMMAND_ID } from './chatStatus.js';
import product from '../../../../../platform/product/common/product.js';
import { isCompletionsEnabled } from '../../../../../editor/common/services/completionsEnablement.js';
import { CHAT_SETUP_ACTION_ID } from '../actions/chatActions.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { InEditorZenModeContext } from '../../../../common/contextkeys.js';
import { UpdateTitleBarEditorVisibleContext } from '../../../update/common/update.js';
import { ChatConfiguration } from '../../common/constants.js';
// --- Start Positron ---
import { AI_ENABLED_KEY } from '../../../positronAssistant/common/positronAIConfiguration.js';
import { IAiProviderService } from '../../../../services/positronAiProvider/common/aiProviderService.js';
// --- End Positron ---
import { IWorkbenchLayoutService, Parts } from '../../../../services/layout/browser/layoutService.js';
import { ChatStatusPromo } from './chatStatusPromo.js';
import { ILifecycleService, LifecyclePhase } from '../../../../services/lifecycle/common/lifecycle.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';

/**
 * Tracks whether Copilot is currently blocked by a reached quota limit, has
 * resumed after a limit reset, or neither. Persisted across sessions so a reset
 * that happens while VS Code is closed can still be surfaced on next launch.
 */
export type ChatQuotaResumeState = 'none' | 'blocked' | 'resumed';

type ChatQuotas = IChatEntitlementService['quotas'];

/**
 * Whether this entry tracks quota for the given entitlement. All signed-up plans
 * are tracked via the unified premium chat quota. Transient states (signed out,
 * unresolved, not entitled) are not tracked.
 */
function isTrackedEntitlement(entitlement: ChatEntitlement): boolean {
	switch (entitlement) {
		case ChatEntitlement.Free:
		case ChatEntitlement.EDU:
		case ChatEntitlement.Pro:
		case ChatEntitlement.ProPlus:
		case ChatEntitlement.Business:
		case ChatEntitlement.Enterprise:
			return true;
		default:
			return false;
	}
}

function isQuotaBlocked(quotas: ChatQuotas): boolean {
	const premiumChat = quotas.premiumChat;
	if (premiumChat === undefined) {
		return false;
	}

	return premiumChat.unlimited ? premiumChat.hasQuota === false : premiumChat.percentRemaining === 0;
}

function hasResolvedQuota(quotas: ChatQuotas): boolean {
	return quotas.premiumChat !== undefined;
}

/**
 * Pure state transition for the Copilot quota "resumed" indicator:
 * - Enters `blocked` while a limit is reached and the user is not on additional spend.
 * - Moves `blocked` -> `resumed` only on a genuine limit reset (fresh quota, no additional spend).
 * - Moves `blocked` -> `none` when unblocked via additional spend (not a reset).
 * - Keeps `blocked` while fresh quota has not been resolved yet (e.g. offline) to avoid false positives.
 * - Otherwise preserves the previous state, so `resumed` persists until dismissed.
 * - Resets to `none` for entitlements this entry doesn't track, so the state can't get stuck (e.g. upgrading from Free while `blocked`).
 */
export function computeQuotaResumeState(previous: ChatQuotaResumeState, entitlement: ChatEntitlement, quotas: ChatQuotas): ChatQuotaResumeState {
	if (!isTrackedEntitlement(entitlement)) {
		return 'none';
	}

	const additionalSpend = quotas.additionalUsageEnabled === true;

	if (!additionalSpend && isQuotaBlocked(quotas)) {
		return 'blocked';
	}

	if (previous !== 'blocked') {
		return previous;
	}

	if (additionalSpend) {
		return 'none';
	}

	return hasResolvedQuota(quotas) ? 'resumed' : 'blocked';
}

export class ChatStatusBarEntry extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.chatStatusBarEntry';

	private static readonly TITLE_BAR_CONTEXT_KEYS = new Set([...UpdateTitleBarEditorVisibleContext.keys(), ChatEntitlementContextKeys.hasByokModels.key]);

	private static readonly QUOTA_RESUME_STATE_KEY = 'chat.quotaResumeState';
	private static readonly QUOTA_RESET_RETRY_DELAY = 5 * 60 * 1000; // re-check 5 min after a passed reset time

	private entry: IStatusbarEntryAccessor | undefined = undefined;

	private readonly activeCodeEditorListener = this._register(new MutableDisposable());
	private readonly entryAnchor = h('span');
	private promo: ChatStatusPromo | undefined;

	private quotaResumeState: ChatQuotaResumeState;
	private readonly quotaResetTimer = this._register(new MutableDisposable());
	private readonly quotaRefresh = this._register(new MutableDisposable());
	private readonly clearResumedScheduler = this._register(new MutableDisposable());

	constructor(
		@IChatEntitlementService private readonly chatEntitlementService: ChatEntitlementService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
		@IEditorService private readonly editorService: IEditorService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IInlineCompletionsService private readonly completionsService: IInlineCompletionsService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IStorageService private readonly storageService: IStorageService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IHoverService private readonly hoverService: IHoverService,
		// --- Start Positron ---
		@IAiProviderService private readonly aiProviderService: IAiProviderService,
		// --- End Positron ---
	) {
		super();

		this.quotaResumeState = this.readPersistedQuotaResumeState();
		lifecycleService.when(LifecyclePhase.Restored).then(() => {
			if (!this._store.isDisposed) {
				this.promo = this._register(this.instantiationService.createInstance(ChatStatusPromo));
				this._register(this.promo.onDidChange(() => this.update()));
				this.update();
			}
		}).catch(onUnexpectedError);
		this._register(this.statusbarService.onDidChangeEntryVisibility(e => {
			if (e.id === 'chat.statusBarEntry') {
				this.update();
			}
		}));
		this._register(this.layoutService.onDidChangePartVisibility(e => {
			if (e.partId === Parts.STATUSBAR_PART) {
				this.update();
			}
		}));

		this.update();

		this.registerListeners();
		this._register(CommandsRegistry.registerCommand(SHOW_CHAT_STATUS_DASHBOARD_COMMAND_ID, () => this.showDashboard()));

		this.initializeQuotaResumeState();
	}

	private update(): void {
		const sentiment = this.chatEntitlementService.sentiment;
		// --- Start Positron ---
		// When chat is hidden only because of `chat.disableAIFeatures`, keep the
		// status entry so the user can still see and control inline completions.
		// `isCompletionsOnlyMode` already implies `sentiment.hidden`, so we don't
		// re-check it here.
		/*
		if (!sentiment.hidden) {
			const props = this.getEntryProps();
		*/
		const completionsOnly = this.chatEntitlementService.isCompletionsOnlyMode;
		if (!sentiment.hidden || completionsOnly) {
			const props = this.getEntryProps(completionsOnly);
			// --- End Positron ---
			if (this.entry) {
				this.entry.update(props);
			} else {
				this.entry = this.statusbarService.addEntry(props, 'chat.statusBarEntry', StatusbarAlignment.RIGHT, { location: { id: 'status.editor.mode', priority: 100.1 }, alignment: StatusbarAlignment.RIGHT });
			}
		} else {
			this.entry?.dispose();
			this.entry = undefined;
		}
	}

	private showDashboard(): boolean {
		// The entry renders the anchor, so its parent is the entry, which the hover belongs to
		const element = this.entryAnchor.parentElement;
		if (!this.entry || !element || !this.statusbarService.isEntryVisible('chat.statusBarEntry') || !this.layoutService.isVisible(Parts.STATUSBAR_PART, getWindow(element))) {
			return false;
		}
		this.hoverService.showManagedHover(element);
		return true;
	}

	private registerListeners(): void {
		this._register(this.chatEntitlementService.onDidChangeQuotaExceeded(() => this.onQuotaChanged()));
		this._register(this.chatEntitlementService.onDidChangeQuotaRemaining(() => this.onQuotaChanged()));
		this._register(this.chatEntitlementService.onDidChangeSentiment(() => this.update()));
		this._register(this.chatEntitlementService.onDidChangeEntitlement(() => this.onQuotaChanged()));
		this._register(this.contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(ChatStatusBarEntry.TITLE_BAR_CONTEXT_KEYS)) {
				this.update();
			}
		}));

		this._register(this.completionsService.onDidChangeIsSnoozing(() => this.update()));

		this._register(this.editorService.onDidActiveEditorChange(() => this.onDidActiveEditorChange()));

		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(product.defaultChatAgent?.completionsEnablementSetting) || e.affectsConfiguration(ChatConfiguration.TitleBarSignInEnabled)
				// --- Start Positron ---
				// Toggling either the chat-hiding setting or the AI main switch adds or
				// removes the completions-only entry, so re-run without a reload.
				|| e.affectsConfiguration(ChatConfiguration.AIDisabled) || e.affectsConfiguration(AI_ENABLED_KEY)
				// --- End Positron ---
			) {
				this.update();
			}
		}));

		// --- Start Positron ---
		// The Copilot provider's catalog-backed enablement changes the disabled
		// state below, so re-run when the catalog reports it changed.
		this._register(this.aiProviderService.onDidChangeProviders(e => {
			if (e.enabledChanged) {
				this.update();
			}
		}));
		// --- End Positron ---
	}

	private onDidActiveEditorChange(): void {
		this.update();

		this.activeCodeEditorListener.clear();

		// Listen to language changes in the active code editor
		const activeCodeEditor = getCodeEditor(this.editorService.activeTextEditorControl);
		if (activeCodeEditor) {
			this.activeCodeEditorListener.value = activeCodeEditor.onDidChangeModelLanguage(() => {
				this.update();
			});
		}
	}

	// --- Start Positron ---
	// One stable tooltip per mode, matching upstream's single `dashboardTooltip`, so
	// re-rendering an entry does not replace an open hover.
	private readonly dashboardTooltips = new Map<boolean, IStatusbarEntry['tooltip']>();

	private getDashboardTooltip(completionsOnly: boolean): IStatusbarEntry['tooltip'] {
		let tooltip = this.dashboardTooltips.get(completionsOnly);
		if (!tooltip) {
			tooltip = this.createDashboardTooltip(completionsOnly);
			this.dashboardTooltips.set(completionsOnly, tooltip);
		}
		return tooltip;
	}

	// Builds the status dashboard tooltip. In completions-only mode (chat hidden,
	// inline completions available) it passes `disableChatSections` so the dashboard
	// suppresses the chat usage/setup rows and keeps the completions controls.
	private createDashboardTooltip(completionsOnly = false): IStatusbarEntry['tooltip'] {
		return {
			element: (token: CancellationToken) => {
				this.onDashboardOpened();

				const store = new DisposableStore();
				store.add(token.onCancellationRequested(() => {
					store.dispose();
				}));
				const dashboardOptions = completionsOnly ? { disableChatSections: true } : undefined;
				const elem = ChatStatusDashboard.instantiateInContents(this.instantiationService, store, dashboardOptions);

				// todo@connor4312/@benibenj: workaround for #257923
				store.add(disposableWindowInterval(mainWindow, () => {
					if (!elem.isConnected) {
						store.dispose();
					}
				}, 2000));

				return elem;
			}
		};
	}
	// --- End Positron ---

	//#region --- Quota Resume Tracking

	private onQuotaChanged(): void {
		this.evaluateQuotaResumeState();
		this.update();
	}

	private evaluateQuotaResumeState(): void {
		const next = computeQuotaResumeState(this.quotaResumeState, this.chatEntitlementService.entitlement, this.chatEntitlementService.quotas);
		this.setQuotaResumeState(next);

		// While blocked, schedule a refresh for when the limit is expected to reset.
		if (next === 'blocked') {
			this.scheduleQuotaResetRefresh();
		} else {
			this.quotaResetTimer.clear();
		}
	}

	private getQuotaResetTime(): number | undefined {
		const quotas = this.chatEntitlementService.quotas;
		return getQuotaReset(quotas.premiumChat, quotas)?.date.getTime();
	}

	private scheduleQuotaResetRefresh(): void {
		const resetAt = this.getQuotaResetTime();
		if (resetAt === undefined) {
			this.quotaResetTimer.clear(); // no known reset time: rely on quota events and next launch
			return;
		}

		// Back off when the reset time has already passed but we are still blocked,
		// so we re-check periodically instead of hammering the service.
		const delay = resetAt > Date.now() ? resetAt - Date.now() : ChatStatusBarEntry.QUOTA_RESET_RETRY_DELAY;
		this.quotaResetTimer.value = disposableLongTimeout(() => this.refreshQuotaAndEvaluate(), delay);
	}

	private refreshQuotaAndEvaluate(): void {
		const cts = new CancellationTokenSource();
		this.quotaRefresh.value = toDisposable(() => cts.dispose(true));

		(async () => {
			try {
				await this.chatEntitlementService.update(cts.token);
			} catch {
				// Ignore refresh failures: keep the last known state and let a future
				// quota update or the next launch re-evaluate.
			}

			if (cts.token.isCancellationRequested) {
				return;
			}

			this.evaluateQuotaResumeState();
			this.update();
		})();
	}

	private initializeQuotaResumeState(): void {
		if (this.quotaResumeState === 'blocked') {
			// A blocked state was recorded in a previous session: verify against fresh
			// quota data whether the limit has since reset while VS Code was closed.
			this.refreshQuotaAndEvaluate();
		} else {
			this.evaluateQuotaResumeState();
		}
	}

	private readPersistedQuotaResumeState(): ChatQuotaResumeState {
		const stored = this.storageService.get(ChatStatusBarEntry.QUOTA_RESUME_STATE_KEY, StorageScope.PROFILE);
		return stored === 'blocked' || stored === 'resumed' ? stored : 'none';
	}

	private setQuotaResumeState(state: ChatQuotaResumeState): void {
		if (this.quotaResumeState === state) {
			return;
		}

		this.quotaResumeState = state;
		if (state === 'none') {
			this.storageService.remove(ChatStatusBarEntry.QUOTA_RESUME_STATE_KEY, StorageScope.PROFILE);
		} else {
			this.storageService.store(ChatStatusBarEntry.QUOTA_RESUME_STATE_KEY, state, StorageScope.PROFILE, StorageTarget.MACHINE);
		}
	}

	private onDashboardOpened(): void {
		if (this.quotaResumeState !== 'resumed') {
			return;
		}

		// Defer clearing to avoid re-entrant status bar updates while the dashboard
		// tooltip is being built.
		this.clearResumedScheduler.value = disposableTimeout(() => {
			this.setQuotaResumeState('none');
			this.update();
		}, 0);
	}

	//#endregion

	// --- Start Positron ---
	// `completionsOnly` gates out the chat-specific states below when chat is
	// hidden but inline completions stay available.
	private getEntryProps(completionsOnly = false): IStatusbarEntry {
		// --- End Positron ---
		let text = '$(copilot)';
		let ariaLabel = localize('chatStatusAria', "Copilot status");
		let kind: StatusbarEntryKind | undefined;
		// --- Start Positron ---
		// In completions-only mode, suppress the chat usage/setup rows and keep the
		// completions controls (settings, model, snooze, quota).
		// let tooltip = this.dashboardTooltip;
		let tooltip = this.getDashboardTooltip(completionsOnly);
		// --- End Positron ---

		// --- Start Positron ---
		// When the GitHub Copilot provider is disabled in the catalog, Copilot
		// (chat and inline completions) is off, so show the disabled state below
		// rather than a sign-in/entitlement state ("Signed out", "Finish Setup"),
		// which would be misleading.
		const copilotProviderDisabled = !this.aiProviderService.isEnabled('copilot');
		// --- End Positron ---

		// --- Start Positron ---
		// In completions-only mode chat is hidden, so skip the chat-specific states
		// (Finish Setup) and keep only the completions-relevant ones below. Also skip
		// it when the Copilot provider is disabled (handled by the disabled state).
		if (!completionsOnly && !copilotProviderDisabled && isNewUser(this.chatEntitlementService)) {
			// --- End Positron ---
			const entitlement = this.chatEntitlementService.entitlement;

			// Sign In
			if (
				this.chatEntitlementService.sentiment.later ||	// user skipped setup
				entitlement === ChatEntitlement.Available ||	// user is entitled
				isProUser(entitlement) ||						// user is already pro
				entitlement === ChatEntitlement.Free			// user is already free
			) {
				return this.getSetupEntryProps();
			}
		} else {
			const quotas = this.chatEntitlementService.quotas;

			// Disabled
			// --- Start Positron ---
			// `copilotProviderDisabled` added: the Copilot provider being off maps to
			// the disabled state, and (being first) takes precedence over the
			// signed-out and quota states below.
			if (copilotProviderDisabled || this.chatEntitlementService.sentiment.disabled || this.chatEntitlementService.sentiment.untrusted) {
				// --- End Positron ---
				text = '$(copilot-unavailable)';
				ariaLabel = localize('copilotDisabledStatus', "Copilot disabled");
			}

			// Signed out — keep showing Sign-in affordance even when BYOK models are present
			// so air-gapped users can still authenticate to unlock the full Copilot experience.
			else if (this.chatEntitlementService.entitlement === ChatEntitlement.Unknown) {
				return this.getSetupEntryProps();
			}

			// Quota Exceeded (all tracked plans share the premium chat quota)
			else if (isTrackedEntitlement(this.chatEntitlementService.entitlement) && isQuotaBlocked(quotas)) {
				const quotaWarning = localize('chatQuotaExceededStatus', "Quota reached");
				text = `$(copilot-warning) ${quotaWarning}`;
				ariaLabel = quotaWarning;
				kind = 'prominent';
			}

			// Copilot Resumed (limit reset after the user was previously blocked)
			else if (this.quotaResumeState === 'resumed') {
				const resumedLabel = localize('chatResumedStatus', "Copilot Resumed");
				text = `$(copilot) ${resumedLabel}`;
				ariaLabel = resumedLabel;
				kind = 'prominent';
			}

			// Completions Disabled
			else if (this.editorService.activeTextEditorLanguageId && !isCompletionsEnabled(this.configurationService, this.editorService.activeTextEditorLanguageId)) {
				text = '$(copilot-unavailable)';
				ariaLabel = localize('completionsDisabledStatus', "Inline suggestions disabled");
			}

			// Completions Snoozed
			else if (this.completionsService.isSnoozing()) {
				text = '$(copilot-snooze)';
				ariaLabel = localize('completionsSnoozedStatus', "Inline suggestions snoozed");
			}

			else {
				const promo = this.promo?.getEntryProps(this.layoutService.isVisible(Parts.STATUSBAR_PART, mainWindow)
					&& this.statusbarService.isEntryVisible('chat.statusBarEntry'));
				if (promo) {
					text = promo.showPip ? '$(copilot-dot)' : '$(copilot)';
					ariaLabel = promo.ariaLabel;
					tooltip = promo.tooltip;
				}
			}
		}

		const baseResult = {
			name: localize('chatStatus', "Copilot Status"),
			text,
			ariaLabel,
			command: ToggleTooltipCommand,
			showInAllWindows: true,
			kind,
			content: this.entryAnchor,
			tooltip
		} satisfies IStatusbarEntry;

		return baseResult;
	}

	private getSetupEntryProps(): IStatusbarEntry {
		const showSignInLabel = !this.isSignInTitleBarAffordanceVisible();
		const signInLabel = localize('signIn', "Sign In");
		return {
			name: localize('chatStatus', "Copilot Status"),
			text: showSignInLabel ? `$(copilot) ${signInLabel}` : '$(copilot)',
			ariaLabel: showSignInLabel ? signInLabel : localize('chatStatusAria', "Copilot status"),
			command: CHAT_SETUP_ACTION_ID,
			showInAllWindows: true,
			kind: undefined,
			content: this.entryAnchor,
		};
	}

	private isSignInTitleBarAffordanceVisible(): boolean {
		if (isWeb) {
			return false;
		}

		// Title bar sign-in button only shows when user is signed out
		if (this.chatEntitlementService.entitlement !== ChatEntitlement.Unknown) {
			return false;
		}

		if (this.chatEntitlementService.sentiment.hidden || this.chatEntitlementService.sentiment.disabledInWorkspace) {
			return false;
		}

		if (this.contextKeyService.contextMatchesRules(UpdateTitleBarEditorVisibleContext)) {
			return false;
		}

		const inZenMode = Boolean(this.contextKeyService.getContextKeyValue(InEditorZenModeContext.key));
		if (inZenMode) {
			return false;
		}

		const signInTitleBarEnabled = this.configurationService.getValue<boolean>(ChatConfiguration.TitleBarSignInEnabled) !== false;
		return signInTitleBarEnabled;
	}

	override dispose(): void {
		super.dispose();

		this.entry?.dispose();
		this.entry = undefined;
	}
}
