/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './manageSuspendedSessionsModal.css';

// React.
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { disposableWindowInterval, getActiveWindow } from '../../../../../base/browser/dom.js';
import { fromNow } from '../../../../../base/common/date.js';
import { getErrorMessage } from '../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { positronClassNames } from '../../../../../base/common/positronUtilities.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IMemoryUsageSnapshot } from '../../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { ProgressBar } from '../../../../../base/browser/ui/positronComponents/progressBar.js';
import { PositronDynamicModalDialog } from '../../../../browser/positronComponents/positronDynamicModalDialog/positronDynamicModalDialog.js';
import { FooterButton } from '../../../../browser/positronComponents/positronDynamicModalDialog/components/footerButton.js';
import { PositronList } from '../../../../browser/positronList/positronList.js';
import { ListEntry, PositronListInstance, PositronListItemContext } from '../../../../browser/positronList/classes/positronListInstance.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronModalDialogsService } from '../../../../services/positronModalDialogs/common/positronModalDialogs.js';
import { IDeleteConsoleOptions } from '../../../../services/positronConsole/browser/interfaces/positronConsoleService.js';
import { DELETE_SESSION_COMMAND_ID, IRuntimeSessionService, RESUME_SESSION_COMMAND_ID, SUSPEND_MAX_SIZE_SETTING, SUSPEND_SESSION_COMMAND_ID } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreInfo } from '../../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { describeSuspendStoreSpace, formatSize, suspendStoreSpace } from '../../../../services/runtimeSuspendStore/common/suspendStoreSpace.js';
import { MemoryUsageDropdown } from '../../../positronVariables/browser/components/memoryUsageDropdown.js';
import { confirmResumeMemory, IResumeMemoryServices } from './resumeMemoryCheck.js';
import { chooseResumeInterpreter, IMissingInterpreterServices } from './missingInterpreterModal.js';
import { buildSessionGroups, ISessionGroup, ISessionRow, SessionRowAction } from './suspendedSessionsModel.js';

/** The services the dialog uses. */
export interface IManageSuspendedSessionsServices extends IResumeMemoryServices, IMissingInterpreterServices {
	readonly commandService: ICommandService;
	readonly editorService: IEditorService;
	readonly modalDialogsService: IPositronModalDialogsService;
	readonly notificationService: INotificationService;
	readonly runtimeSessionService: IRuntimeSessionService;
}

interface ManageSuspendedSessionsModalProps {
	readonly renderer: PositronModalReactRenderer;
	readonly services: IManageSuspendedSessionsServices;
}

const actionLabels: Record<SessionRowAction, string> = {
	suspend: localize('positron.suspendedSessions.suspend', "Suspend"),
	resume: localize('positron.suspendedSessions.resume', "Resume"),
	adopt: localize('positron.suspendedSessions.adopt', "Open Here"),
	open: localize('positron.suspendedSessions.open', "Open Workspace"),
	quit: localize('positron.suspendedSessions.quit', "Quit"),
	delete: localize('positron.suspendedSessions.delete', "Delete"),
};

/** Describes a row's memory and disk use. */
function describeSize(row: ISessionRow): string | undefined {
	const memory = row.size?.memoryBytes;
	const disk = row.size?.diskBytes;
	if (!row.suspended) {
		return memory !== undefined ?
			localize('positron.suspendedSessions.memory', "{0} memory", formatSize(memory)) : undefined;
	}
	if (disk === undefined) {
		return undefined;
	}
	return memory !== undefined ?
		localize('positron.suspendedSessions.diskAndMemory', "{0} on disk ({1} in memory)",
			formatSize(disk), formatSize(memory)) :
		localize('positron.suspendedSessions.disk', "{0} on disk", formatSize(disk));
}

/** A heading in the session list: a foldable section, or a workspace in the other workspaces' section. */
type SessionSection =
	| { readonly kind: 'fold'; readonly key: string; readonly text: string }
	| { readonly kind: 'workspace'; readonly group: ISessionGroup };

/** The key of the section that holds other workspaces' sessions, folded at first. */
const OTHER_WORKSPACES = 'other-workspaces';

/** The disk space the rows' saved state uses. */
function diskTotal(rows: readonly ISessionRow[]) {
	return rows.reduce((sum, row) => sum + (row.size?.diskBytes ?? 0), 0);
}

/** A heading's text: its label, and for suspended sessions the disk space they use. */
function sectionText(label: string, rows: readonly ISessionRow[]) {
	return !rows.some(row => row.suspended) ? label :
		localize('positron.suspendedSessions.sectionSize', "{0} ({1})", label, formatSize(diskTotal(rows)));
}


/** A usage card: a label with links, the amount used, a bar, what uses it, and a note, which can be a warning. */
const UsageCard = (props: { label: string; used: number; max?: number; value: string; limit?: string; caption: string; links: ReactNode; note?: string; warning?: boolean }) => (
	<div className='usage-card'>
		<div className='usage-header'>
			<span className='usage-label'>{props.label}</span>
			<span className='usage-links'>{props.links}</span>
		</div>
		<div className='usage-amount'>
			<span className='usage-value'>{props.value}</span>
			{props.limit && <span className='usage-limit'>{props.limit}</span>}
		</div>
		{props.max !== undefined && <ProgressBar max={props.max} value={props.used} />}
		<div className='usage-caption'>{props.caption}</div>
		{props.note && <div className={positronClassNames('usage-note', { warning: props.warning })}>
			{props.warning && <span aria-hidden='true' className='codicon codicon-warning' />}
			{props.note}
		</div>}
	</div>
);

/**
 * The disk card's limit, bar size, and note. The bar measures what the store
 * can hold: its limit, or less when the disk or quota has less room; the note
 * says how much room that is and where.
 */
function diskUsage(info: IRuntimeSuspendStoreInfo) {
	const space = suspendStoreSpace(info);
	if (!space) {
		return { limit: localize('positron.suspendedSessions.noLimit', "no limit") };
	}
	const capacity = info.usedBytes + space.bytes;
	const limit = localize('positron.suspendedSessions.diskLimit', "of {0}", formatSize(capacity));
	if (space.limit === 'cache') {
		return { limit, capacity };
	}
	const room = describeSuspendStoreSpace(info, space);
	return info.maxBytes > 0 ?
		{
			limit, capacity, warning: true,
			note: localize('positron.suspendedSessions.lessThanLimit', "Only {0}, less than the {1} limit", room, formatSize(info.maxBytes)),
		} :
		{ limit, capacity, note: room };
}

/** The actions the footer can run on the selected rows, in the order it shows them. */
const batchActions: readonly SessionRowAction[] = ['resume', 'suspend', 'quit', 'delete'];

/** Row heights in the session list. */
const ITEM_HEIGHT = 52;
const SECTION_HEIGHT = 36;
const LIST_MAX_HEIGHT = 360;
const LIST_EMPTY_HEIGHT = 72;

/** How often to list the store again; other windows' changes to it fire no event here. */
const REFRESH_INTERVAL_MS = 5000;

/**
 * The Manage Suspended Sessions dialog: this window's sessions, and the
 * suspended sessions of every workspace, with what can be done to each.
 */
const ManageSuspendedSessionsModal = ({ renderer, services }: ManageSuspendedSessionsModalProps) => {
	const [records, setRecords] = useState<IRuntimeSuspendedSessionInfo[]>([]);
	const [storeInfo, setStoreInfo] = useState<IRuntimeSuspendStoreInfo | undefined>();
	const [error, setError] = useState<string | undefined>();
	const [snapshot, setSnapshot] = useState<IMemoryUsageSnapshot | undefined>(() => services.memoryUsageService.currentSnapshot);
	const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
	const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
	const [sessions, setSessions] = useState(() => [...services.runtimeSessionService.activeSessions]);
	const detailsRef = useRef<HTMLButtonElement>(null);

	const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set([OTHER_WORKSPACES]));

	const list = useMemo(() => new PositronListInstance<ISessionRow, SessionSection>({
		itemRenderer: () => null,
		itemHeight: ITEM_HEIGHT,
		sectionRenderer: () => null,
		sectionHeight: SECTION_HEIGHT,
		selectionMode: 'list-multiple-selection',
		getItemKey: row => row.sessionId,
		// The rows draw their own selection and focus.
		useDefaultStyling: false,
	}), []);

	useEffect(() => {
		const disposables = new DisposableStore();
		const refresh = async () => {
			try {
				const [records, info] = await Promise.all([
					services.suspendStoreService.listSuspendedSessions(),
					services.suspendStoreService.getStoreInfo(),
				]);
				setRecords(records);
				setStoreInfo(info);
				setError(undefined);
			} catch (err) {
				setError(getErrorMessage(err));
			}
		};
		// The sessions change in place, so copy them to get a new state value.
		const changed = () => setSessions([...services.runtimeSessionService.activeSessions]);
		disposables.add(services.suspendStoreService.onDidChangeStore(refresh));
		disposables.add(disposableWindowInterval(getActiveWindow(), refresh, REFRESH_INTERVAL_MS));
		disposables.add(services.runtimeSessionService.onWillStartSession(changed));
		disposables.add(services.runtimeSessionService.onDidChangeRuntimeState(e => {
			changed();
			if (e.new_state === RuntimeState.Suspended || e.new_state === RuntimeState.Exited) {
				refresh();
			}
		}));
		disposables.add(services.runtimeSessionService.onDidDeleteRuntimeSession(() => {
			changed();
			refresh();
		}));
		disposables.add(services.memoryUsageService.onDidUpdateMemoryUsage(setSnapshot));
		let lastSelected = '';
		disposables.add(list.onDidUpdate(() => {
			const ids = list.getSelectedItems().map(row => row.sessionId);
			if (ids.join('\n') !== lastSelected) {
				lastSelected = ids.join('\n');
				setSelectedIds(ids);
			}
		}));
		disposables.add(list);
		refresh();
		// Deleting a session fires a store change, which refreshes the list.
		services.runtimeSessionService.pruneSuspendedSessions();
		return () => disposables.dispose();
	}, [services, list]);

	// Rebuild the rows as suspends and resumes make progress.
	const sessionIds = sessions.map(session => session.sessionId).join('\n');
	useEffect(() => {
		const disposables = new DisposableStore();
		const changed = () => setSessions([...services.runtimeSessionService.activeSessions]);
		for (const session of services.runtimeSessionService.activeSessions) {
			if (session.onDidChangeSuspendProgress) {
				disposables.add(session.onDidChangeSuspendProgress(changed));
			}
			if (session.onDidChangeRestoreProgress) {
				disposables.add(session.onDidChangeRestoreProgress(changed));
			}
		}
		return () => disposables.dispose();
	}, [services, sessionIds]);

	const groups = useMemo(() => {
		const memory = new Map(snapshot?.kernelSessions.map(s => [s.sessionId, s.memoryBytes]) ?? []);
		return buildSessionGroups(sessions, records, memory);
	}, [sessions, records, snapshot]);

	// Each section folds; other workspaces' sessions, which rarely matter here, share one section.
	const entries = useMemo(() => {
		type Entry = ListEntry<ISessionRow, SessionSection>;
		const items = (rows: readonly ISessionRow[]): Entry[] => rows.map(row => ({ kind: 'item', item: row }));
		const fold = (key: string, label: string, rows: readonly ISessionRow[], content: Entry[]): Entry[] => [
			{ kind: 'section', section: { kind: 'fold', key, text: sectionText(label, rows) } },
			...collapsed.has(key) ? [] : content,
		];
		const others = groups.filter(group => group.otherWorkspace);
		return [
			...groups.filter(group => !group.otherWorkspace).flatMap(group => fold(group.label, group.label, group.rows, items(group.rows))),
			...others.length ? fold(
				OTHER_WORKSPACES,
				localize('positron.suspendedSessions.otherWorkspaces', "Suspended in Other Workspaces"),
				others.flatMap(group => group.rows),
				others.flatMap((group): Entry[] => [{ kind: 'section', section: { kind: 'workspace', group } }, ...items(group.rows)]),
			) : [],
		];
	}, [groups, collapsed]);

	useEffect(() => list.setEntries(entries), [list, entries]);

	const allRows = groups.flatMap(group => group.rows);
	const selectedRows = allRows.filter(row => selectedIds.includes(row.sessionId) && row.actions.length);

	/** Asks before an action that loses data; true to go ahead. */
	const confirm = (action: SessionRowAction, rows: readonly ISessionRow[]) => {
		if (action !== 'delete' && action !== 'quit') {
			return Promise.resolve(true);
		}
		const one = rows.length === 1;
		const sessions = one ? rows[0].name :
			localize('positron.suspendedSessions.sessionCount', "{0} sessions", rows.length);
		const undo = localize('positron.suspendedSessions.cantUndo', "You can't undo this action.");
		if (action === 'quit') {
			return services.modalDialogsService.showSimpleModalDialogPrompt(
				one ?
					localize('positron.suspendedSessions.quitSessionTitle', "Quit Session") :
					localize('positron.suspendedSessions.quitSessionsTitle', "Quit Sessions"),
				`${one ?
					localize('positron.suspendedSessions.confirmQuitOne', "Quit {0}? The data in its memory will be lost.", sessions) :
					localize('positron.suspendedSessions.confirmQuitMany', "Quit {0}? The data in their memory will be lost.", sessions)}\n\n${undo}`,
				actionLabels[action],
			);
		}
		// Name the workspace the sessions belong to, or how many there are.
		const workspaces = new Set(rows.map(row => {
			const group = groups.find(group => group.rows.some(r => r.sessionId === row.sessionId));
			return group?.otherWorkspace ? group.label :
				localize('positron.suspendedSessions.thisWorkspace', "this workspace");
		}));
		const from = workspaces.size === 1 ? [...workspaces][0] :
			localize('positron.suspendedSessions.workspaceCount', "{0} workspaces", workspaces.size);
		const disk = diskTotal(rows);
		const question = disk > 0 ?
			localize('positron.suspendedSessions.confirmDeleteSize', "Permanently delete {0} from {1} to free {2} of disk space?", sessions, from, formatSize(disk)) :
			localize('positron.suspendedSessions.confirmDeleteNoSize', "Permanently delete {0} from {1}?", sessions, from);
		return services.modalDialogsService.showSimpleModalDialogPrompt(
			one ?
				localize('positron.suspendedSessions.deleteSessionTitle', "Delete Session") :
				localize('positron.suspendedSessions.deleteSessionsTitle', "Delete Sessions"),
			`${question}\n\n${undo}`,
			actionLabels[action],
		);
	};

	const remove = async (row: ISessionRow) => {
		if (row.session) {
			await services.commandService.executeCommand(DELETE_SESSION_COMMAND_ID, row.sessionId,
				{ skipConfirmation: true } satisfies IDeleteConsoleOptions);
		} else {
			await services.suspendStoreService.deleteSuspendedSession(row.sessionId);
		}
	};

	const perform = async (row: ISessionRow, action: SessionRowAction) => {
		setPending(current => new Set(current).add(row.sessionId));
		try {
			switch (action) {
				case 'suspend':
					await services.commandService.executeCommand(SUSPEND_SESSION_COMMAND_ID, row.sessionId);
					break;
				case 'resume':
				case 'adopt': {
					if (row.session && !row.notebookUri) {
						await services.commandService.executeCommand(RESUME_SESSION_COMMAND_ID, row.sessionId);
						break;
					}
					const saved = row.session?.runtimeMetadata ??
						records.find(record => record.sessionId === row.sessionId)?.runtimeMetadata;
					const runtime = saved && await chooseResumeInterpreter(services, saved, row.name);
					if (runtime === 'delete') {
						if (await confirm('delete', [row])) {
							await remove(row);
						}
						break;
					}
					if ((saved && !runtime) || !await confirmResumeMemory(services, row.sessionId, row.name)) {
						break;
					}
					if (row.notebookUri) {
						// A notebook's session resumes in its notebook.
						await services.editorService.openEditor({ resource: row.notebookUri, options: { pinned: true } });
						await services.runtimeSessionService.resumeNotebookSession(row.notebookUri, row.runtimeId, runtime);
					} else {
						const record = await services.suspendStoreService.adoptSuspendedSession(row.sessionId);
						await services.runtimeSessionService.restoreRuntimeSession(
							record.runtimeMetadata, record.sessionMetadata, record.sessionName, true, true);
						await services.runtimeSessionService.resumeSession(record.sessionId, runtime);
					}
					break;
				}
				case 'open':
					await services.commandService.executeCommand('vscode.openFolder',
						URI.parse(row.workspaceUri!), { forceNewWindow: true });
					break;
				case 'quit':
				case 'delete':
					await remove(row);
					break;
			}
		} catch (err) {
			services.notificationService.error(getErrorMessage(err));
		} finally {
			setPending(current => {
				const next = new Set(current);
				next.delete(row.sessionId);
				return next;
			});
		}
	};

	/** Runs an action on the given rows, then returns focus to the list. */
	const run = async (action: SessionRowAction, rows: readonly ISessionRow[]) => {
		if (!await confirm(action, rows)) {
			return;
		}
		// A footer button goes away when no selected row offers its action anymore.
		list.requestFocus();
		await Promise.all(rows.map(row => perform(row, action)));
	};

	// Row buttons are shortcuts for the pointer; the keyboard selects rows and uses the footer.
	const renderItem = (row: ISessionRow, { selected, cursor, listFocused }: PositronListItemContext) => {
		const busy = pending.has(row.sessionId);
		const details = [
			row.progress ?? (busy ? localize('positron.suspendedSessions.working', "Working...") : row.status),
			describeSize(row),
			row.lastUsed !== undefined ?
				localize('positron.suspendedSessions.used', "Used {0}", fromNow(row.lastUsed, true)) : undefined,
		].filter((detail): detail is string => !!detail);
		return (
			<div className={positronClassNames('session-row', { selected, focused: cursor && listFocused })}>
				<span aria-hidden='true' className={`session-icon codicon codicon-${row.suspended ? 'debug-pause' : 'circle-filled'}`} />
				<div className='session-text'>
					<div className='session-title'>
						<span className='session-name'>{row.name}</span>
						<div className='session-actions'>
							{row.actions.map(action =>
								<button
									key={action}
									aria-label={`${actionLabels[action]} ${row.name}`}
									className={positronClassNames('session-action', { destructive: action === 'delete' || action === 'quit' })}
									disabled={busy}
									tabIndex={-1}
									type='button'
									onClick={() => run(action, [row])}
								>
									{actionLabels[action]}
								</button>
							)}
						</div>
					</div>
					<span className='session-details'>
						{details.map(detail => <span key={detail}>{detail}</span>)}
					</span>
				</div>
			</div>
		);
	};
	useEffect(() => list.setItemRenderer(renderItem));

	const renderSection = (section: SessionSection) => {
		if (section.kind === 'workspace') {
			const { label, otherWorkspace, rows } = section.group;
			return (
				<h4 className='session-section nested'>
					{otherWorkspace?.hasFolder && <span aria-hidden='true' className='codicon codicon-folder' />}
					{sectionText(label, rows)}
				</h4>
			);
		}
		const expanded = !collapsed.has(section.key);
		const toggle = () => setCollapsed(current => {
			const next = new Set(current);
			expanded ? next.add(section.key) : next.delete(section.key);
			return next;
		});
		// The list handles Enter and Space for its rows; keep them for the button.
		return (
			<h3 className='session-section'>
				<button
					aria-expanded={expanded}
					className='session-fold'
					type='button'
					onClick={toggle}
					onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && e.stopPropagation()}
				>
					<span aria-hidden='true' className={`codicon codicon-chevron-${expanded ? 'down' : 'right'}`} />
					{section.text}
				</button>
			</h3>
		);
	};
	useEffect(() => list.setSectionRenderer(renderSection));

	const showMemoryDetails = () => {
		if (!detailsRef.current || !snapshot) {
			return;
		}
		const popup = new PositronModalReactRenderer({ parent: detailsRef.current });
		popup.render(
			<MemoryUsageDropdown
				hideManageSessions
				anchorElement={detailsRef.current}
				renderer={popup}
				snapshot={snapshot}
				onDidUpdateMemoryUsage={services.memoryUsageService.onDidUpdateMemoryUsage}
			/>
		);
	};

	const disk = storeInfo && diskUsage(storeInfo);
	const selectedMemory = selectedRows.reduce((sum, row) => sum + (row.size?.memoryBytes ?? 0), 0);
	const activeRows = allRows.filter(row => !row.suspended);
	const activeMemory = activeRows.reduce((sum, row) => sum + (row.size?.memoryBytes ?? 0), 0);
	const listHeight = entries.length === 0 ? LIST_EMPTY_HEIGHT : Math.min(LIST_MAX_HEIGHT,
		entries.reduce((sum, entry) => sum + (entry.kind === 'section' ? SECTION_HEIGHT : ITEM_HEIGHT), 0));
	return (
		<PositronDynamicModalDialog
			content={
				<div className='manage-suspended-sessions'>
					<div className='usage-cards'>
						{snapshot && <UsageCard
							caption={activeRows.length === 1 ?
								localize('positron.suspendedSessions.memoryUsageOne', "used by 1 active session") :
								localize('positron.suspendedSessions.memoryUsage', "used by {0} active sessions", activeRows.length)}
							label={localize('positron.suspendedSessions.memoryLabel', "Memory")}
							links={<button ref={detailsRef} className='usage-link' type='button' onClick={showMemoryDetails}>
								{localize('positron.suspendedSessions.memoryDetails', "Details...")}
							</button>}
							max={snapshot.totalSystemMemory}
							used={activeMemory}
							value={formatSize(activeMemory)}
						/>}
						{storeInfo && disk && <UsageCard
							caption={records.length === 1 ?
								localize('positron.suspendedSessions.diskUsageOne', "used by 1 suspended session") :
								localize('positron.suspendedSessions.diskUsage', "used by {0} suspended sessions", records.length)}
							label={localize('positron.suspendedSessions.diskLabel', "Disk")}
							limit={disk.limit}
							links={<button
								aria-label={localize('positron.suspendedSessions.configureSize', "Configure Disk Space")}
								className='usage-link'
								type='button'
								onClick={() => services.commandService.executeCommand('workbench.action.openSettings', `@id:${SUSPEND_MAX_SIZE_SETTING}`)}
							>
								{localize('positron.suspendedSessions.configure', "Configure...")}
							</button>}
							max={disk.capacity}
							note={disk.note}
							used={storeInfo.usedBytes}
							value={formatSize(storeInfo.usedBytes)}
							warning={disk.warning}
						/>}
					</div>
					{error && <div className='store-error' role='alert'>{error}</div>}
					<div className='session-list' style={{ height: listHeight }}>
						<PositronList
							emptyListRenderer={() => localize('positron.suspendedSessions.none', "There are no sessions.")}
							instance={list}
						/>
					</div>
				</div>
			}
			footer={
				<div className='manage-sessions-footer'>
					{selectedRows.length > 0 && <>
						<span className='selection-count'>
							{selectedMemory > 0 ?
								localize('positron.suspendedSessions.selectedSize', "{0} selected ({1})", selectedRows.length, formatSize(selectedMemory)) :
								localize('positron.suspendedSessions.selected', "{0} selected", selectedRows.length)}
						</span>
						{batchActions.map(action => {
							const rows = selectedRows.filter(row => row.actions.includes(action) && !pending.has(row.sessionId));
							return rows.length > 0 &&
								<FooterButton key={action} onPressed={() => run(action, rows)}>
									{actionLabels[action]}
								</FooterButton>;
						})}
					</>}
					<span className='footer-spacer' />
					<FooterButton default type='submit' onPressed={() => renderer.dispose()}>
						{localize('positron.suspendedSessions.close', "Close")}
					</FooterButton>
				</div>
			}
			renderer={renderer}
			title={localize('positron.suspendedSessions.title', "Manage Sessions")}
			width={640}
			onCancel={() => renderer.dispose()}
		/>
	);
};

/**
 * Shows the Manage Suspended Sessions dialog.
 */
export function showManageSuspendedSessionsModal(services: IManageSuspendedSessionsServices) {
	const renderer = new PositronModalReactRenderer();
	renderer.render(<ManageSuspendedSessionsModal renderer={renderer} services={services} />);
}
