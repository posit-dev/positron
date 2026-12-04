/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './packageDetail.css';
import '../packageVulnerabilities.css';
import '../../../../../base/browser/ui/positronComponents/positronScrollbar.css';

// React.
import { ReactNode, useEffect, useRef, useState } from 'react';

// Other dependencies.
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { positronClassNames } from '../../../../../base/common/positronUtilities.js';
import { Button } from '../../../../../base/browser/ui/positronComponents/button/button.js';
import { PositronTab, PositronTabs } from '../../../../../base/browser/ui/positronComponents/tabs/positronTabs.js';
import { usePositronConfiguration } from '../../../../../base/browser/positronReactHooks.js';
import { usePositronReactServicesContext } from '../../../../../base/browser/positronReactRendererContext.js';
import { ILanguageRuntimePackage, IPackageVulnerability, isBundledOnly } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IPositronPackagesService } from '../interfaces/positronPackagesService.js';
import { BUNDLED_IPYKERNEL_SETTING, IPositronPackagesInstance } from '../positronPackagesInstance.js';
import { derivePackageViewState, PackageAction } from '../packageViewState.js';
import { showPackageHelp } from '../packageHelp.js';
import { usePositronHoverManager } from '../../../../../platform/positronActionBar/browser/usePositronHoverManager.js';
import { maxVulnerabilityScore, PACKAGES_VULNERABILITIES_ENABLED_SETTING, severityBand, severityBandLabel } from '../packageVulnerabilities.js';

export interface PackageDetailProps {
	readonly languageId: string;
	readonly sessionId: string;
	readonly packageName: string;
	readonly packagesService: IPositronPackagesService;
}

/**
 * Normalize a runtime-provided published date to YYYY-MM-DD. Handles the common
 * case where the value already begins with an ISO date (e.g. R's
 * "2024-11-17 08:30:05 UTC"), falls back to Date parsing, and otherwise passes
 * the original string through unchanged.
 */
function formatPublishedDate(raw: string): string {
	const isoPrefix = /^(\d{4}-\d{2}-\d{2})/.exec(raw);
	if (isoPrefix) {
		return isoPrefix[1];
	}
	const parsed = new Date(raw);
	if (!Number.isNaN(parsed.getTime())) {
		return parsed.toISOString().slice(0, 10);
	}
	return raw;
}

/**
 * Format a lookup timestamp (epoch ms) as YYYY-MM-DD for display. Read in the
 * reader's own time zone, unlike the advisory dates above: this one is a local
 * event ("when Positron asked"), so a UTC rendering would show tomorrow's date
 * to anyone who refreshed in the evening west of UTC.
 */
function formatFetchedDate(fetchedAt: number): string {
	const fetched = new Date(fetchedAt);
	const month = `${fetched.getMonth() + 1}`.padStart(2, '0');
	const day = `${fetched.getDate()}`.padStart(2, '0');
	return `${fetched.getFullYear()}-${month}-${day}`;
}

/**
 * Renders a localized message whose {0} placeholder is the bundled ipykernel
 * setting, with the setting name in code font as a link that opens the setting.
 * @param message The localized message, with its {0} placeholder left unformatted.
 * @returns The rendered message.
 */
const MessageWithBundledSetting = ({ message }: { message: string }) => {
	const services = usePositronReactServicesContext();
	const [before, after] = message.split('{0}');
	return <>
		{before}
		<Button
			ariaLabel={localize('positron.packages.detail.openSetting', "Open the {0} setting", BUNDLED_IPYKERNEL_SETTING)}
			className='package-detail-setting-link'
			onPressed={() => services.commandService.executeCommand('workbench.action.openSettings', BUNDLED_IPYKERNEL_SETTING)}
		>
			<code>{BUNDLED_IPYKERNEL_SETTING}</code>
		</Button>
		{after}
	</>;
};

/**
 * Explains how a bundled package differs from an ordinary one: in the header,
 * why its actions are limited; in the Security tab, why updating the
 * environment's copy does not fix advisories on the copy the console imports.
 * Only Python bundles packages today, so only a Python session gets advice on
 * using the environment's own copy.
 * @param pkg The package.
 * @param languageId The session's language.
 * @param place Where the explanation is shown.
 * @returns The explanation, or undefined for a package that is not bundled.
 */
function bundledExplanation(pkg: ILanguageRuntimePackage, languageId: string, place: 'header' | 'advisories'): ReactNode {
	if (!pkg.bundled) {
		return undefined;
	}
	if (!isBundledOnly(pkg)) {
		return place === 'header'
			? localize(
				'positron.packages.detail.bundledShadowed',
				"Your environment has {0}, but the console imports the bundled {1}. Update and Uninstall act on the environment copy.",
				pkg.environmentVersion,
				pkg.version
			)
			: localize(
				'positron.packages.detail.bundledShadowedAdvisory',
				"These advisories are for the bundled {0} the console imports. Updating the environment copy does not fix them; a fix comes with a Positron update.",
				pkg.version
			);
	}
	if (languageId !== 'python') {
		return place === 'header'
			? localize('positron.packages.detail.bundledOnlyGeneric', "This package ships with Positron and can't be uninstalled from the Packages pane.")
			: localize('positron.packages.detail.bundledAdvisoryGeneric', "A fix for the bundled copy comes with a Positron update.");
	}
	return <MessageWithBundledSetting message={place === 'header'
		? localize(
			'positron.packages.detail.bundledOnly',
			"This package ships with Positron and can't be uninstalled from the Packages pane. To use your environment's own copy, turn off the {0} setting, install ipykernel in the environment, and start a new Python session."
		)
		: localize(
			'positron.packages.detail.bundledAdvisory',
			"A fix for the bundled copy comes with a Positron update. To use your environment's own copy instead, turn off the {0} setting, install ipykernel in the environment, and start a new Python session."
		)} />;
}

/**
 * A single stat in the Overview's top stat strip: an uppercase label above a
 * prominent value. Renders nothing if there is no value. The Overview is hidden
 * until the detail fetch resolves, so this never sees a pending value.
 */
const Stat = (props: { label: string; value: string | number | undefined }) => {
	const hasValue = props.value !== undefined && props.value !== '';
	if (!hasValue) {
		return null;
	}
	return (
		<div className='package-detail-stat'>
			<div className='package-detail-stat-label'>{props.label}</div>
			<div className='package-detail-stat-value'>{props.value}</div>
		</div>
	);
};

/**
 * A label/value row in the Metadata section. Renders nothing if there is no
 * value. The Overview is hidden until the detail fetch resolves, so this never
 * sees a pending value.
 */
const MetaRow = (props: { label: string; value: string | number | undefined }) => {
	const hasValue = props.value !== undefined && props.value !== '';
	if (!hasValue) {
		return null;
	}
	return (
		<>
			<div className='package-detail-meta-label'>{props.label}</div>
			<div className='package-detail-meta-value'>{props.value}</div>
		</>
	);
};

/**
 * A single advisory in the Security tab: severity + score, the advisory
 * id (linked to its NVD/OSV page when a URL is available), summary, and the
 * fixed-in / published metadata line.
 */
const VulnerabilityRow = (props: { vulnerability: IPackageVulnerability }) => {
	const services = usePositronReactServicesContext();
	const vulnerability = props.vulnerability;
	const band = severityBand(vulnerability.score);
	const severityText = vulnerability.score !== undefined
		? localize('positron.packages.detail.severityScored', "{0} {1}", severityBandLabel(band), vulnerability.score.toFixed(1))
		: severityBandLabel(band);
	return (
		<div className='package-detail-vulnerability'>
			<div className='package-detail-vulnerability-header'>
				<span className={positronClassNames('package-detail-vulnerability-severity', `severity-${band}`)}>
					{severityText}
				</span>
				{vulnerability.url ? (
					<Button
						ariaLabel={localize('positron.packages.detail.openAdvisory', "Open advisory {0}", vulnerability.id)}
						className='package-detail-vulnerability-id package-detail-vulnerability-link'
						onPressed={() => { void services.openerService.open(URI.parse(vulnerability.url!), { openExternal: true }); }}
					>
						{vulnerability.id}
					</Button>
				) : (
					<span className='package-detail-vulnerability-id'>{vulnerability.id}</span>
				)}
				{vulnerability.score !== undefined && vulnerability.scoreVersion && (
					<span className='package-detail-vulnerability-cvss'>
						{vulnerability.scoreVersion === 'v4'
							? localize('positron.packages.detail.cvssV4', "CVSS v4")
							: localize('positron.packages.detail.cvssV3', "CVSS v3")}
					</span>
				)}
			</div>
			{vulnerability.summary && (
				<div className='package-detail-vulnerability-summary'>{vulnerability.summary}</div>
			)}
			{(vulnerability.fixedIn || vulnerability.published) && (
				<div className='package-detail-vulnerability-meta'>
					{vulnerability.fixedIn && (
						<span>{localize('positron.packages.detail.fixedIn', "Fixed in {0}", vulnerability.fixedIn)}</span>
					)}
					{vulnerability.published && (
						<span>{localize('positron.packages.detail.advisoryPublished', "Published {0}", formatPublishedDate(vulnerability.published))}</span>
					)}
				</div>
			)}
		</div>
	);
};

/**
 * PackageDetail component.
 * Renders the detail view for a package: header with actions, optional banners,
 * and an Overview metadata list.
 */
export const PackageDetail = (props: PackageDetailProps) => {
	const services = usePositronReactServicesContext();
	const hoverManager = usePositronHoverManager();
	const { packagesService, sessionId, packageName } = props;

	// Bump on any relevant service/instance event to recompute from the service.
	const [, setTick] = useState(0);
	useEffect(() => {
		const store = new DisposableStore();
		const bump = () => setTick(t => t + 1);

		const instanceStore = store.add(new DisposableStore());
		const wireInstance = () => {
			instanceStore.clear();
			const instance = packagesService.getInstances()
				.find(i => i.session.metadata.sessionId === sessionId);
			if (instance) {
				instanceStore.add(instance.onDidRefreshPackagesInstance(bump));
			}
			bump();
		};

		store.add(packagesService.onDidChangeActivePackagesInstance(() => { wireInstance(); }));
		store.add(packagesService.onDidStopPackagesInstance(() => { wireInstance(); }));
		wireInstance();

		return () => store.dispose();
	}, [packagesService, sessionId]);

	// Detail fetch: call getPackageDetail when the package/session changes.
	// Initialize `detailLoading` to true when a live session exists so the very
	// first paint already reflects the pending fetch -- otherwise the Overview
	// would flash in (with no detail) for one frame before the effect runs.
	const [detail, setDetail] = useState<Partial<ILanguageRuntimePackage> | undefined>(undefined);
	const [detailLoading, setDetailLoading] = useState<boolean>(() =>
		!!packagesService.getInstances().find(i => i.session.metadata.sessionId === sessionId));
	useEffect(() => {
		const inst = packagesService.getInstances().find(i => i.session.metadata.sessionId === sessionId);
		if (!inst) {
			setDetail(undefined);
			setDetailLoading(false);
			return;
		}
		let cancelled = false;
		setDetail(undefined);
		setDetailLoading(true);
		inst.getPackageDetail(packageName)
			.then(d => { if (!cancelled) { setDetail(d); setDetailLoading(false); } })
			.catch(() => { if (!cancelled) { setDetail(undefined); setDetailLoading(false); } });
		return () => { cancelled = true; };
	}, [packagesService, sessionId, packageName]);

	const instance: IPositronPackagesInstance | undefined = packagesService.getInstances()
		.find(i => i.session.metadata.sessionId === sessionId);
	const sessionAlive = !!instance;
	const isActive = packagesService.activePackagesInstance?.session.metadata.sessionId === sessionId;
	const livePkg = instance?.packages.find(p => p.name.toLowerCase() === packageName.toLowerCase());

	// Retain the last-known package so the header/website survive uninstall/session-end.
	// A ref updated during render (always the same value within a render) avoids the
	// extra render cycles a state+effect would cause, since `instance.packages` returns
	// freshly-constructed objects on every read.
	const lastKnownRef = useRef<ILanguageRuntimePackage | undefined>(livePkg);
	if (livePkg) { lastKnownRef.current = livePkg; }
	const pkg = livePkg ?? lastKnownRef.current;

	const view = derivePackageViewState(pkg, { installed: !!livePkg, sessionAlive, isActive });

	const interpreter = instance?.session.runtimeMetadata.runtimeName ?? props.languageId.toUpperCase();
	const languageBadge = props.languageId === 'r' ? 'R' : props.languageId === 'python' ? 'Py' : props.languageId.slice(0, 2);

	const runAction = (action: PackageAction) => {
		switch (action) {
			case 'update':
				// Pass the target version so the update runs directly without
				// prompting for a version in a quick-pick.
				services.commandService.executeCommand('positronPackages.updatePackage', packageName, pkg?.latestVersion);
				break;
			case 'uninstall':
				services.commandService.executeCommand('positronPackages.uninstallPackage', packageName);
				break;
			case 'install':
				// Reinstall the previously-installed version directly. `pkg` resolves
				// to the last-known package after an uninstall, so `pkg.version` is the
				// version that was installed. If we have no last-known package, pass no
				// version and let the command fall through to the version quick-pick.
				services.commandService.executeCommand('positronPackages.installPackage', packageName, pkg?.version);
				break;
			case 'help':
				if (instance) {
					void showPackageHelp(instance.session, services.positronHelpService, services.notificationService, packageName);
				}
				break;
			case 'website':
				if (pkg?.url) {
					void services.openerService.open(URI.parse(pkg.url), { openExternal: true });
				}
				break;
		}
	};

	const actionLabel = (action: PackageAction): string => {
		switch (action) {
			case 'update':
				return localize('positron.packages.detail.update', "Update to {0}", pkg?.latestVersion ?? '');
			case 'uninstall':
				return localize('positron.packages.detail.uninstall', "Uninstall");
			case 'install':
				return localize('positron.packages.detail.install', "Install");
			case 'help':
				return localize('positron.packages.detail.help', "Show Help");
			case 'website':
				return localize('positron.packages.detail.action.website', "Website");
		}
	};

	// Update/Install use the prominent (primary) button colour; Uninstall is a
	// plain (secondary) button; Help and Website are icon-only buttons matching
	// the Packages list. Website is never disabled (opening a URL is not a
	// session operation).
	const renderActionButton = (action: PackageAction) => {
		const disabled = action !== 'website' && !view.actionsEnabled;
		switch (action) {
			case 'update':
			case 'install':
				return (
					<Button
						key={action}
						className='package-detail-action package-detail-action-primary'
						disabled={disabled}
						onPressed={() => runAction(action)}
					>
						{actionLabel(action)}
					</Button>
				);
			case 'uninstall':
				return (
					<Button
						key={action}
						className='package-detail-action'
						disabled={disabled}
						onPressed={() => runAction(action)}
					>
						{actionLabel(action)}
					</Button>
				);
			case 'help':
				return (
					<Button
						key={action}
						ariaLabel={actionLabel('help')}
						className='package-detail-action package-detail-action-icon'
						disabled={disabled}
						hoverManager={hoverManager}
						tooltip={actionLabel('help')}
						onPressed={() => runAction(action)}
					>
						<span className='codicon codicon-book' />
					</Button>
				);
			case 'website':
				return (
					<Button
						key={action}
						ariaLabel={actionLabel('website')}
						className='package-detail-action package-detail-action-icon'
						hoverManager={hoverManager}
						tooltip={actionLabel('website')}
						onPressed={() => runAction(action)}
					>
						<span className='codicon codicon-link-external' />
					</Button>
				);
		}
	};

	// Merge detail fields over the list entry. Detail-only fields (author,
	// sourceRepository, title, and potentially license/publishedDate)
	// are undefined until the fetch resolves; the list-derived fields are present
	// immediately.
	const merged = { ...pkg, ...detail };

	// Advisories ride in with the list metadata (Stage 2), not the detail
	// fetch, so they read off the merged entry and may appear after the
	// Overview first renders. `undefined` means no data (no PPM resolved, or
	// this package/version is unknown to it): render no Security section at
	// all rather than an affirmative "no vulnerabilities" that isn't earned.
	const vulnerabilitiesEnabled = usePositronConfiguration<boolean>(PACKAGES_VULNERABILITIES_ENABLED_SETTING) !== false;
	const vulnerabilities = vulnerabilitiesEnabled ? merged.vulnerabilities : undefined;

	// Which instance reported them, and when. An instance whose advisory data is
	// stale or absent reports every package as clean and nothing in its response
	// says so, so "no advisories" is only meaningful with the source attached.
	const vulnerabilitySource = vulnerabilitiesEnabled ? instance?.vulnerabilitySource : undefined;

	// Highest-severity first; unscored advisories sort after scored ones.
	const sortedVulnerabilities = vulnerabilities === undefined ? undefined : [...vulnerabilities].sort(
		(a, b) => (b.score ?? -1) - (a.score ?? -1));

	// Advisory count carried on the Security tab, coloured by the worst
	// advisory. Moving the advisories behind a tab would otherwise hide the one
	// thing about them worth noticing at a glance.
	const vulnerabilityCount = sortedVulnerabilities?.length ?? 0;
	const vulnerabilityBand = severityBand(maxVulnerabilityScore(sortedVulnerabilities ?? []));

	// Header subtitle: prefer the short one-line title (R's `Title`, Python's
	// `Summary`) over the longer list `description` (R's full Description).
	const subtitle = merged.title || pkg?.description;

	// Installed version, with "(latest)" appended when the runtime reports the
	// installed version is the latest (so we omit a separate Latest version row).
	// For a bundled package the version is the bundled copy the console
	// imports, and "(latest)" belongs to the environment's copy, if any.
	const withLatest = (version: string) => view.latest
		? localize('positron.packages.detail.versionLatest', "{0} (latest)", version)
		: version;
	const installedVersionText = livePkg
		? (livePkg.bundled
			? localize('positron.packages.detail.versionBundled', "{0}, bundled", livePkg.version)
			: withLatest(livePkg.version))
		: undefined;
	const environmentVersionText = livePkg?.environmentVersion !== undefined
		? withLatest(livePkg.environmentVersion)
		: undefined;

	// Why a bundled package's actions differ from an ordinary one's.
	const bundledNote = livePkg && bundledExplanation(livePkg, props.languageId, 'header');

	// Hold the Overview back until the detail fetch resolves, then render it all
	// at once. Half-rendering it with the list entry and filling in detail-only
	// fields afterwards made the panel jump. The advisories ride in with the
	// list metadata instead, so the Security tab has nothing to wait for.
	const overviewContent = !detailLoading &&
		<div className='package-detail-overview'>
			<div className='package-detail-stats'>
				<Stat label={localize('positron.packages.detail.version', "Version")} value={installedVersionText} />
				{environmentVersionText !== undefined &&
					<Stat label={localize('positron.packages.detail.environmentVersion', "Environment")} value={environmentVersionText} />
				}
				<Stat label={localize('positron.packages.detail.license', "License")} value={merged.license} />
			</div>

			<div className='package-detail-section'>
				<div className='package-detail-section-title'>{localize('positron.packages.detail.metadata', "Metadata")}</div>
				<div className='package-detail-meta-grid'>
					<MetaRow label={localize('positron.packages.detail.repository', "Source repository")} value={merged.sourceRepository} />
					<MetaRow label={localize('positron.packages.detail.published', "Date published")} value={merged.publishedDate ? formatPublishedDate(merged.publishedDate) : undefined} />
					<MetaRow label={localize('positron.packages.detail.interpreter', "Interpreter")} value={interpreter} />
				</div>
			</div>
		</div>;

	// Tab strip. Security is offered only when there is advisory data to show:
	// `undefined` means no data (no PPM configured, or this package/version is
	// unknown to it), which is neither a warning nor an earned all-clear. If the
	// Security tab goes away while it is selected -- e.g. the user turns the
	// vulnerabilities setting off -- PositronTabs falls back to the Overview.
	const tabs: PositronTab[] = [{
		id: 'overview',
		label: localize('positron.packages.detail.overview', "Overview"),
		content: overviewContent,
	}];
	if (sortedVulnerabilities !== undefined) {
		tabs.push({
			id: 'security',
			label: <>
				{localize('positron.packages.detail.security', "Security")}
				{vulnerabilityCount > 0 &&
					<span className={positronClassNames('package-detail-tab-badge', `severity-${vulnerabilityBand}`)}>
						{vulnerabilityCount}
					</span>
				}
			</>,
			// Announce the count along with the tab name rather than leaving the
			// badge to be read as a bare number.
			ariaLabel: vulnerabilityCount === 0
				? undefined
				: vulnerabilityCount === 1
					? localize('positron.packages.detail.securityTabOne', "Security, 1 known vulnerability")
					: localize('positron.packages.detail.securityTabMany', "Security, {0} known vulnerabilities", vulnerabilityCount),
			content: <div className='package-detail-security'>
				{sortedVulnerabilities.length === 0
					? <div className='package-detail-security-clean'>
						{vulnerabilitySource
							? localize('positron.packages.detail.noVulnerabilitiesFrom', "No advisories reported by {0} as of {1}.", vulnerabilitySource.host, formatFetchedDate(vulnerabilitySource.fetchedAt))
							: localize('positron.packages.detail.noVulnerabilities', "No advisories were reported for this version.")}
					</div>
					: <div className='package-detail-vulnerabilities'>
						{sortedVulnerabilities.map(vulnerability =>
							<VulnerabilityRow key={vulnerability.osvId} vulnerability={vulnerability} />)}
					</div>
				}
				{sortedVulnerabilities.length > 0 && livePkg?.bundled &&
					<div className='package-detail-security-bundled'>
						{bundledExplanation(livePkg, props.languageId, 'advisories')}
					</div>
				}
				{sortedVulnerabilities.length > 0 && vulnerabilitySource &&
					<div className='package-detail-security-source'>
						{localize('positron.packages.detail.advisorySource', "Reported by {0} as of {1}.", vulnerabilitySource.host, formatFetchedDate(vulnerabilitySource.fetchedAt))}
					</div>
				}
			</div>,
		});
	}

	return (
		<div className='positron-package-detail positron-scrollbar'>
			<div className='package-detail-header'>
				<div aria-hidden='true' className='package-detail-icon'>{languageBadge}</div>
				<div className='package-detail-header-main'>
					<div className='package-detail-title-row'>
						<h2 className='package-detail-title'>{packageName}</h2>
						{pkg?.version && <span className='package-detail-version'>{pkg.version}</span>}
						{pkg?.attached && <span className='package-detail-attached-pill'>{localize('positron.packages.detail.attached', "Attached")}</span>}
						{pkg?.bundled && <span className='package-detail-bundled-pill'>{localize('positron.packages.detail.bundled', "Bundled with Positron")}</span>}
					</div>
					{detailLoading
						? <div className='package-detail-author'><span className='package-detail-skeleton' data-testid='package-detail-loading' /></div>
						: merged.author && <div className='package-detail-author'>{merged.author}</div>}
					{detailLoading
						? <div className='package-detail-description'><span className='package-detail-skeleton' data-testid='package-detail-loading' /></div>
						: subtitle && <div className='package-detail-description'>{subtitle}</div>}
					<div className='package-detail-actions'>
						{view.actions.map(renderActionButton)}
					</div>
				</div>
			</div>

			{bundledNote &&
				<div className='package-detail-bundled-note'>{bundledNote}</div>
			}

			{view.showNotActiveHint &&
				<div className='package-detail-banner'>
					{localize('positron.packages.detail.notActive', "Viewing {0} - not the active session", interpreter)}
				</div>
			}

			{view.installState === 'session-ended' &&
				<div className='package-detail-banner'>
					{localize('positron.packages.detail.sessionEnded', "This session has ended. Reopen the package after starting a new session.")}
				</div>
			}

			<PositronTabs
				ariaLabel={localize('positron.packages.detail.tabs', "Package details")}
				className='package-detail-tabs'
				tabs={tabs}
			/>
		</div>
	);
};
