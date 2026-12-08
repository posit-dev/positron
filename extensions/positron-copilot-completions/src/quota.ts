/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { CopilotQuota, QuotaSnapshot } from './client.js';

/**
 * Combine a pushed quota update with what is already known. A push may leave
 * out buckets, the reset date, and whether token-based billing is on, so
 * those keep their earlier values.
 */
export function mergeQuota(previous: CopilotQuota | undefined, next: CopilotQuota): CopilotQuota {
	return {
		plan: next.plan ?? previous?.plan,
		tokenBasedBilling: next.tokenBasedBilling ?? previous?.tokenBasedBilling,
		resetDate: next.resetDate ?? previous?.resetDate,
		chat: next.chat ?? previous?.chat,
		completions: next.completions ?? previous?.completions,
		premiumInteractions: next.premiumInteractions ?? previous?.premiumInteractions,
	};
}

/**
 * The status bar tooltip: the status message, followed by the quotas that
 * apply to the user's plan, if known.
 */
export function createStatusTooltip(message: string, quota: CopilotQuota | undefined): string | vscode.MarkdownString {
	const summary = summarizeQuota(quota);
	if (!summary) {
		return message;
	}

	const tooltip = new vscode.MarkdownString();
	tooltip.appendText(message);
	tooltip.appendMarkdown('\n\n');
	for (const line of summary.buckets) {
		tooltip.appendMarkdown('- ');
		tooltip.appendText(line);
		tooltip.appendMarkdown('\n');
	}
	if (summary.reset) {
		tooltip.appendMarkdown('\n');
		tooltip.appendText(summary.reset);
	}
	return tooltip;
}

/**
 * The status bar item's screen reader label: the same content as the
 * tooltip, as plain text. Without it, the label is built from the icon's
 * name and the tooltip's markdown source.
 */
export function createStatusLabel(message: string, quota: CopilotQuota | undefined): string {
	const summary = summarizeQuota(quota);
	if (!summary) {
		return message;
	}
	return [message, ...summary.buckets, ...(summary.reset ? [summary.reset] : [])].join(', ');
}

/** The quota lines shown for the user's plan, as plain text. */
interface QuotaSummary {
	/** One line per quota that applies to the plan. */
	readonly buckets: string[];
	/** When the limited quotas reset, if any are limited. */
	readonly reset?: string;
}

function summarizeQuota(quota: CopilotQuota | undefined): QuotaSummary | undefined {
	if (!quota) {
		return undefined;
	}

	// Like the server's own quota warnings: Free plans are limited by chat
	// and completions, paid plans by premium requests (or AI credits).
	const buckets: [string, QuotaSnapshot | undefined][] = quota.plan === 'free'
		? [
			[vscode.l10n.t('Completions'), quota.completions],
			[vscode.l10n.t('Chat'), quota.chat],
		]
		: [
			[vscode.l10n.t('Completions'), quota.completions],
			[quota.tokenBasedBilling ? vscode.l10n.t('AI credits') : vscode.l10n.t('Premium requests'), quota.premiumInteractions],
		];
	const shown = buckets.filter((entry): entry is [string, QuotaSnapshot] => entry[1] !== undefined);
	if (shown.length === 0) {
		return undefined;
	}

	const resetDate = quota.resetDate && shown.some(([, snapshot]) => !snapshot.unlimited)
		? formatDate(quota.resetDate)
		: undefined;
	return {
		buckets: shown.map(([label, snapshot]) => describeSnapshot(label, snapshot)),
		reset: resetDate ? vscode.l10n.t('Resets on {0}', resetDate) : undefined,
	};
}

function describeSnapshot(label: string, snapshot: QuotaSnapshot): string {
	if (snapshot.unlimited) {
		return vscode.l10n.t('{0}: unlimited', label);
	}
	if (snapshot.percentRemaining <= 0 && snapshot.overageEnabled) {
		return vscode.l10n.t('{0}: included amount used, now on paid usage', label);
	}
	const remaining = formatPercent(snapshot.percentRemaining);
	if (snapshot.entitlement !== undefined && snapshot.used !== undefined) {
		return vscode.l10n.t('{0}: {1} of {2} used ({3} left)', label, formatNumber(snapshot.used), formatNumber(snapshot.entitlement), remaining);
	}
	return vscode.l10n.t('{0}: {1} left', label, remaining);
}

function formatNumber(value: number): string {
	return new Intl.NumberFormat(vscode.env.language, { maximumFractionDigits: 1 }).format(value);
}

/**
 * Format the percentage of a quota left, rounded down so it never claims more
 * than is left: 99.95% is "99%", not "100%". A remainder under 1% is "<1%"
 * rather than "0%", which would read as used up.
 */
function formatPercent(percent: number): string {
	const format = new Intl.NumberFormat(vscode.env.language, { style: 'percent', maximumFractionDigits: 0 });
	if (percent > 0 && percent < 1) {
		return vscode.l10n.t('<{0}', format.format(0.01));
	}
	return format.format(Math.floor(percent) / 100);
}

function formatDate(value: string): string | undefined {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) {
		return undefined;
	}
	// A bare date parses as midnight UTC; format it in UTC so it isn't shown
	// as the day before in time zones west of UTC.
	const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
	return date.toLocaleDateString(vscode.env.language, {
		year: 'numeric',
		month: 'long',
		day: 'numeric',
		timeZone: dateOnly ? 'UTC' : undefined,
	});
}
