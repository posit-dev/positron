/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './manageSuspendedSessionsModal.css';

// React.
import { ReactNode, useEffect, useRef, useState } from 'react';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { fromNow } from '../../../../../base/common/date.js';
import { getErrorMessage } from '../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IMemoryUsageSnapshot, IPositronMemoryUsageService } from '../../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { ProgressBar } from '../../../../../base/browser/ui/positronComponents/progressBar.js';
import { PositronDynamicModalDialog } from '../../../../browser/positronComponents/positronDynamicModalDialog/positronDynamicModalDialog.js';
import { FooterButton } from '../../../../browser/positronComponents/positronDynamicModalDialog/components/footerButton.js';
import { RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IPositronModalDialogsService } from '../../../../services/positronModalDialogs/common/positronModalDialogs.js';
import { DELETE_SESSION_COMMAND_ID, IRuntimeSessionService, RESUME_SESSION_COMMAND_ID, SUSPEND_SESSION_COMMAND_ID } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IRuntimeSuspendedSessionInfo, IRuntimeSuspendStoreInfo, IRuntimeSuspendStoreService } from '../../../../services/runtimeSuspendStore/common/runtimeSuspendStoreService.js';
import { buildSessionGroups, formatSize, ISessionGroup, ISessionRow, SessionRowAction } from './suspendedSessionsModel.js';

/** The setting that limits the disk space suspended sessions use. */
const MAX_SIZE_SETTING = 'kernelSupervisor.suspend.maxSizeMB';

/** The services the dialog uses. */
export interface IManageSuspendedSessionsServices {
	readonly commandService: ICommandService;
	readonly memoryUsageService: IPositronMemoryUsageService;
	readonly modalDialogsService: IPositronModalDialogsService;
	readonly notificationService: INotificationService;
	readonly runtimeSessionService: IRuntimeSessionService;
	readonly suspendStoreService: IRuntimeSuspendStoreService;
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

/** A group's heading; another workspace's group shows a folder icon before its name. */
function renderGroupLabel({ label, folder }: ISessionGroup) {
	if (!folder) {
		return label;
	}
	const [before, after] = localize('positron.suspendedSessions.otherWorkspace', "Suspended in {0}").split('{0}');
	return <>{before}<span aria-hidden='true' className='codicon codicon-folder' />{folder}{after}</>;
}

/** A usage card: a label, the amount used, a bar, and what uses it. */
const UsageCard = (props: { label: string; used: number; max: number; value: string; limit?: string; caption: string; action?: ReactNode }) => (
	<div className='usage-card'>
		<div className='usage-header'>
			<span className='usage-label'>{props.label}</span>
			{props.action}
		</div>
		<div className='usage-amount'>
			<span className='usage-value'>{props.value}</span>
			{props.limit && <span className='usage-limit'>{props.limit}</span>}
		</div>
		<ProgressBar max={props.max} value={props.used} />
		<div className='usage-caption'>{props.caption}</div>
	</div>
);

/** The actions that can run on several selected rows, in the order the footer shows them. */
const batchActions: readonly SessionRowAction[] = ['resume', 'suspend', 'quit', 'delete'];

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
	const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
	const [, setSessionsChanged] = useState(0);
	const sectionsRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const disposables = new DisposableStore();
		const refresh = async () => {
			try {
				const [list, info] = await Promise.all([
					services.suspendStoreService.listSuspendedSessions(),
					services.suspendStoreService.getStoreInfo(),
				]);
				setRecords(list);
				setStoreInfo(info);
				setError(undefined);
			} catch (err) {
				setError(getErrorMessage(err));
			}
		};
		const sessionsChanged = () => setSessionsChanged(n => n + 1);
		disposables.add(services.suspendStoreService.onDidChangeStore(refresh));
		disposables.add(services.runtimeSessionService.onWillStartSession(sessionsChanged));
		disposables.add(services.runtimeSessionService.onDidChangeRuntimeState(e => {
			sessionsChanged();
			if (e.new_state === RuntimeState.Suspended || e.new_state === RuntimeState.Exited) {
				refresh();
			}
		}));
		disposables.add(services.runtimeSessionService.onDidDeleteRuntimeSession(() => {
			sessionsChanged();
			refresh();
		}));
		disposables.add(services.memoryUsageService.onDidUpdateMemoryUsage(setSnapshot));
		refresh();
		return () => disposables.dispose();
	}, [services]);

	const memory = new Map(snapshot?.kernelSessions.map(s => [s.sessionId, s.memoryBytes]) ?? []);
	const groups = buildSessionGroups(services.runtimeSessionService.activeSessions, records, memory);

	const allRows = groups.flatMap(group => group.rows);
	const selectedRows = allRows.filter(row => selected.has(row.sessionId) && row.actions.length);
	const setSelection = (rows: readonly ISessionRow[], on: boolean) => setSelected(current => {
		const next = new Set(current);
		rows.forEach(row => on ? next.add(row.sessionId) : next.delete(row.sessionId));
		return next;
	});

	/** Asks before an action that loses data; true to go ahead. */
	const confirm = (action: SessionRowAction, rows: readonly ISessionRow[]) => {
		if (action !== 'delete' && action !== 'quit') {
			return Promise.resolve(true);
		}
		const quit = action === 'quit';
		const title = rows.length === 1 ?
			(quit ?
				localize('positron.suspendedSessions.confirmQuit', "Quit {0}?", rows[0].name) :
				localize('positron.suspendedSessions.confirmDelete', "Delete {0}?", rows[0].name)) :
			(quit ?
				localize('positron.suspendedSessions.confirmQuitMany', "Quit {0} sessions?", rows.length) :
				localize('positron.suspendedSessions.confirmDeleteMany', "Delete {0} sessions?", rows.length));
		return services.modalDialogsService.showSimpleModalDialogPrompt(
			title,
			quit ?
				localize('positron.suspendedSessions.confirmQuitDetail', "The session will end and its data in memory will be lost.") :
				localize('positron.suspendedSessions.confirmDeleteDetail', "Its saved data will be deleted."),
			actionLabels[action],
		);
	};

	const perform = async (row: ISessionRow, action: SessionRowAction) => {
		setPending(current => new Set(current).add(row.sessionId));
		try {
			switch (action) {
				case 'suspend':
					await services.commandService.executeCommand(SUSPEND_SESSION_COMMAND_ID, row.sessionId);
					break;
				case 'resume':
					if (row.session) {
						await services.commandService.executeCommand(RESUME_SESSION_COMMAND_ID, row.sessionId);
					} else {
						await services.suspendStoreService.adoptSuspendedSession(row.sessionId);
					}
					break;
				case 'adopt':
					await services.suspendStoreService.adoptSuspendedSession(row.sessionId);
					break;
				case 'open':
					await services.commandService.executeCommand('vscode.openFolder',
						URI.parse(row.workspaceUri!), { forceNewWindow: true });
					break;
				case 'quit':
				case 'delete':
					if (row.session) {
						await services.commandService.executeCommand(DELETE_SESSION_COMMAND_ID, row.sessionId);
					} else {
						await services.suspendStoreService.deleteSuspendedSession(row.sessionId);
					}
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

	/** Runs an action on one row, or on each selected row that offers it. */
	const run = async (action: SessionRowAction, rows: readonly ISessionRow[], batch = false) => {
		if (!await confirm(action, rows)) {
			return;
		}
		// The buttons used go away with their row, or with the selection, so keep focus in the dialog.
		const row = rows[0];
		if (batch || action === 'delete' || action === 'quit' || action === 'adopt' || (action === 'resume' && !row.session)) {
			sectionsRef.current?.focus();
		}
		if (batch) {
			setSelection(rows, false);
		}
		await Promise.all(rows.map(r => perform(r, action)));
	};

	const renderRow = (row: ISessionRow) => {
		const busy = pending.has(row.sessionId);
		const checkboxId = `manage-sessions-${row.sessionId}`;
		const details = [
			busy ? localize('positron.suspendedSessions.working', "Working...") : row.status,
			describeSize(row),
			row.lastUsed !== undefined ?
				localize('positron.suspendedSessions.used', "Used {0}", fromNow(row.lastUsed, true)) : undefined,
		].filter((detail): detail is string => !!detail);
		const isSelected = selectedRows.includes(row);
		return (
			<li key={row.sessionId} aria-label={row.name} className={`session-row${isSelected ? ' selected' : ''}`}>
				<input
					aria-label={localize('positron.suspendedSessions.select', "Select {0}", row.name)}
					checked={isSelected}
					className='session-checkbox'
					disabled={!row.actions.length}
					id={checkboxId}
					type='checkbox'
					onChange={e => setSelection([row], e.target.checked)}
				/>
				<span aria-hidden='true' className={`session-icon codicon codicon-${row.suspended ? 'debug-pause' : 'circle-filled'}`} />
				<label className='session-text' htmlFor={checkboxId}>
					<span className='session-name'>{row.name}</span>
					<span className='session-details'>
						{details.map(detail => <span key={detail}>{detail}</span>)}
					</span>
				</label>
				<div className='session-actions'>
					{row.actions.map(action =>
						<button
							key={action}
							aria-label={`${actionLabels[action]} ${row.name}`}
							className={`session-action${action === 'delete' || action === 'quit' ? ' destructive' : ''}`}
							disabled={busy}
							type='button'
							onClick={() => run(action, [row])}
						>
							{actionLabels[action]}
						</button>
					)}
				</div>
			</li>
		);
	};

	const renderGroup = (group: ISessionGroup) => {
		const selectable = group.rows.filter(row => row.actions.length);
		return (
			<section key={group.label} aria-label={group.label} className='session-group'>
				<div className='session-group-header'>
					<input
						aria-label={localize('positron.suspendedSessions.selectAll', "Select all in {0}", group.label)}
						checked={selectable.length > 0 && selectable.every(row => selectedRows.includes(row))}
						className='session-checkbox'
						disabled={!selectable.length}
						type='checkbox'
						onChange={e => setSelection(selectable, e.target.checked)}
					/>
					<h3 className='session-section'>{renderGroupLabel(group)}</h3>
				</div>
				<ul className='session-list'>{group.rows.map(renderRow)}</ul>
			</section>
		);
	};

	const activeRows = allRows.filter(row => !row.suspended);
	const activeMemory = activeRows.reduce((sum, row) => sum + (row.size?.memoryBytes ?? 0), 0);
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
							max={snapshot.totalSystemMemory}
							used={activeMemory}
							value={formatSize(activeMemory)}
						/>}
						{storeInfo && <UsageCard
							action={<button
								aria-label={localize('positron.suspendedSessions.configureSize', "Configure Disk Space")}
								className='configure-size'
								type='button'
								onClick={() => services.commandService.executeCommand('workbench.action.openSettings', `@id:${MAX_SIZE_SETTING}`)}
							>
								{localize('positron.suspendedSessions.configure', "Configure...")}
							</button>}
							caption={records.length === 1 ?
								localize('positron.suspendedSessions.diskUsageOne', "used by 1 suspended session") :
								localize('positron.suspendedSessions.diskUsage', "used by {0} suspended sessions", records.length)}
							label={localize('positron.suspendedSessions.diskLabel', "Disk")}
							limit={localize('positron.suspendedSessions.diskLimit', "of {0}", formatSize(storeInfo.maxBytes))}
							max={storeInfo.maxBytes}
							used={storeInfo.usedBytes}
							value={formatSize(storeInfo.usedBytes)}
						/>}
					</div>
					{error && <div className='store-error' role='alert'>{error}</div>}
					<div ref={sectionsRef} className='session-sections positron-scrollbar' tabIndex={-1}>
						{groups.length === 0 &&
							<div className='no-sessions'>{localize('positron.suspendedSessions.none', "There are no sessions.")}</div>}
						{groups.map(renderGroup)}
					</div>
				</div>
			}
			footer={
				<div className='manage-sessions-footer'>
					{selectedRows.length > 0 && <>
						<span className='selection-count'>
							{localize('positron.suspendedSessions.selected', "{0} selected", selectedRows.length)}
						</span>
						{batchActions.map(action => {
							const rows = selectedRows.filter(row => row.actions.includes(action) && !pending.has(row.sessionId));
							return rows.length > 0 &&
								<FooterButton key={action} onPressed={() => run(action, rows, true)}>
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
