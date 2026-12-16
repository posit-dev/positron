/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './consoleInstanceInfoButton.css';

// React.
import { useEffect, useRef, useState } from 'react';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import * as DOM from '../../../../../base/browser/dom.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { usePositronConsoleContext } from '../positronConsoleContext.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Button } from '../../../../../base/browser/ui/positronComponents/button/button.js';
import { usePositronReactServicesContext } from '../../../../../base/browser/positronReactRendererContext.js';
import { ActionBarButton } from '../../../../../platform/positronActionBar/browser/components/actionBarButton.js';
import { PositronModalPopup } from '../../../../browser/positronComponents/positronModalPopup/positronModalPopup.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { ILanguageRuntimeSession, LanguageRuntimeSessionChannel, SessionStartReasonId } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { getRuntimeDisplayPath, RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { getSessionStartReasonLabel } from '../../../../services/runtimeSession/common/sessionStartReasons.js';
import { openSettingWhereSet } from '../../../../services/preferences/common/positronSettingsUtils.js';
import { formatCompactMemory } from '../../../../../platform/positronMemoryUsage/common/positronMemoryUsage.js';
import { language } from '../../../../../base/common/platform.js';
import { useResourceUsageHistory } from './useResourceUsageHistory.js';
import { isNewUIEnabled } from '../../../../services/positronNewUI/common/newUIStartup.js';
import { sessionStartFolderUri } from '../../../../services/positronNewUI/common/newUISessionList.js';

const positronConsoleInfo = localize('positron.console.info.label', "Console Information");
const localizeShowKernelOutputChannel = (channelName: string) => localize('positron.console.info.showKernelOutputChannel', "Show {0} Output Channel", channelName);

const changeStartupBehaviorLabel = localize('positron.console.info.changeStartupBehavior', "You can change the startup behavior in settings");

const OutputChannelNames = {
	[LanguageRuntimeSessionChannel.Kernel]: localize('positron.console.info.kernel', 'Kernel'),
	[LanguageRuntimeSessionChannel.Console]: localize('positron.console.info.supervisor', 'Supervisor'),
	[LanguageRuntimeSessionChannel.LSP]: localize('positron.console.info.lsp', 'LSP')
};

function intersectionOutputChannels(availableChannels: string[]): LanguageRuntimeSessionChannel[] {
	const outputChannels = Object.values(LanguageRuntimeSessionChannel);
	return outputChannels.filter(channel => availableChannels.includes(channel));
}

export const ConsoleInstanceInfoButton = () => {
	// Hooks.
	const services = usePositronReactServicesContext();
	const positronConsoleContext = usePositronConsoleContext();

	// Reference hooks.
	const ref = useRef<HTMLButtonElement>(undefined!);

	const handlePressed = () => {
		// Get the session ID and the session. Note that we don't ask the
		// console instance for the session directly since we want this to work
		// even with a detached session.
		const sessionId =
			positronConsoleContext.activePositronConsoleInstance?.sessionId;
		if (!sessionId) {
			return;
		}
		const session = services.runtimeSessionService.getSession(sessionId);
		if (!session) {
			return;
		}

		// Open the popup immediately. The popup loads its output channels
		// asynchronously (see ConsoleInstanceInfoModalPopup) so opening it never
		// waits on the listOutputChannels() ext-host RPC, which can be slow under
		// load or early in session startup and would otherwise delay (or drop) the
		// popup entirely.
		const renderer = new PositronModalReactRenderer({
			container: services.workbenchLayoutService.getContainer(DOM.getWindow(ref.current)),
			parent: ref.current
		});

		renderer.render(
			<ConsoleInstanceInfoModalPopup
				anchorElement={ref.current}
				renderer={renderer}
				session={session}
				showSessionDetails={isNewUIEnabled()}
			/>
		);
	};

	// Render.
	return (
		<ActionBarButton
			ref={ref}
			align='right'
			ariaLabel={positronConsoleInfo}
			dataTestId={`info-${positronConsoleContext.activePositronConsoleInstance?.sessionId ?? 'unknown'}`}
			icon={ThemeIcon.fromId('info')}
			tooltip={positronConsoleInfo}
			onPressed={handlePressed}
		/>
	);
};

interface ConsoleInstanceInfoModalPopupProps {
	anchorElement: HTMLElement;
	renderer: PositronModalReactRenderer;
	session: ILanguageRuntimeSession;
	/**
	 * Whether to show the session details the New UI side bar adds: the start
	 * folder, memory, start time, and the Interrupt, Restart and Delete actions.
	 */
	showSessionDetails?: boolean;
}

export const ConsoleInstanceInfoModalPopup = (props: ConsoleInstanceInfoModalPopupProps) => {
	const services = usePositronReactServicesContext();
	const [sessionState, setSessionState] = useState(() => props.session.getRuntimeState());
	const [channels, setChannels] = useState<LanguageRuntimeSessionChannel[]>([]);

	// Main useEffect hook.
	useEffect(() => {
		const disposableStore = new DisposableStore();

		disposableStore.add(props.session.onDidChangeRuntimeState(state => {
			setSessionState(state);
		}));

		return () => disposableStore.dispose();
	}, [props.session]);

	// Load the session's output channels asynchronously so the popup opens
	// immediately; the channel buttons appear once listOutputChannels() resolves.
	useEffect(() => {
		let active = true;

		const loadOutputChannels = async () => {
			let available: string[];
			try {
				available = await props.session.listOutputChannels();
			} catch (err) {
				// If we fail to get the channels we can just ignore it
				console.warn('Failed to get output channels', err);
				return;
			}
			if (active) {
				setChannels(intersectionOutputChannels(available));
			}
		};

		loadOutputChannels();

		return () => { active = false; };
	}, [props.session]);

	// The latest memory sample, for the session details. No session id means no tracking.
	const resourceUsageHistory = useResourceUsageHistory(props.showSessionDetails ? props.session.sessionId : undefined);
	const memoryBytes = sessionState === RuntimeState.Exited ? undefined : resourceUsageHistory.at(-1)?.memory_bytes;

	// A restart asked for while the session starts waits, then fails.
	const starting = sessionState === RuntimeState.Uninitialized || sessionState === RuntimeState.Initializing ||
		sessionState === RuntimeState.Starting || sessionState === RuntimeState.Restarting;

	// A console started before sessions recorded their start folder starts in the first workspace folder.
	const firstFolder = services.workspaceContextService.getWorkspace().folders.at(0);
	const workingDirectory = props.session.metadata.workingDirectory;
	const startFolder = workingDirectory !== undefined ?
		services.labelService.getUriLabel(sessionStartFolderUri(workingDirectory, firstFolder?.uri)) :
		(firstFolder ? services.labelService.getUriLabel(firstFolder.uri) : undefined);

	const startReasonLabel = getSessionStartReasonLabel(props.session, services.extensionService.extensions);
	const hasStartupBehaviorLink =
		props.session.metadata.startReasonId === SessionStartReasonId.StartupBehaviorAlways ||
		props.session.metadata.startReasonId === SessionStartReasonId.StartupBehaviorAlwaysAllLanguages;

	const showKernelOutputChannelClickHandler = (channel: LanguageRuntimeSessionChannel) => {
		props.session.showOutput(channel);
		props.renderer.dispose();
	};

	/**
	 * Closes the card, so focus goes back to where it was, then runs a session
	 * action. A failed action shows an error.
	 */
	const runSessionAction = async (action: () => unknown) => {
		props.renderer.dispose();
		try {
			await action();
		} catch (error) {
			services.notificationService.error(error);
		}
	};

	const showStartupBehaviorSettingClickHandler = () => {
		// Open the settings tab the session's value comes from, so the user
		// sees the value that started the session.
		openSettingWhereSet(
			services.preferencesService,
			services.configurationService,
			'interpreters.startupBehavior',
			props.session.runtimeMetadata.languageId,
			props.session.metadata.startReasonId === SessionStartReasonId.StartupBehaviorAlways,
		).catch(err => services.logService.error(`Could not open the Startup Behavior setting: ${err}`));
		props.renderer.dispose();
	};

	// Render.
	return (
		<PositronModalPopup
			anchorElement={props.anchorElement}
			fixedHeight={true}
			height='auto'
			keyboardNavigationStyle='menu'
			popupAlignment='auto'
			popupPosition='auto'
			renderer={props.renderer}
			width={400}
		>
			<div className='console-instance-info'>
				<div className='content'>
					<p className='line' data-testid='session-name'>{props.session.dynState.sessionName}</p>
					<div className='top-separator'>
						<p className='line' data-testid='session-id'>
							{localize(
								'positron.console.info.sessionId', 'Session ID: {0}',
								props.session.sessionId
							)}
						</p>
						<p className='line' data-testid='session-state'>{localize(
							'positron.console.info.state', 'State: {0}',
							sessionState)}
						</p>
						{startReasonLabel &&
							<p className='line' data-testid='session-start-reason'>
								{hasStartupBehaviorLink ?
									<>
										{localize('positron.console.info.startReasonSentence', 'Start Reason: {0}.', startReasonLabel)}
										{' '}
										<a
											className='inline-link'
											href='#'
											onClick={e => {
												e.preventDefault();
												showStartupBehaviorSettingClickHandler();
											}}
										>
											{changeStartupBehaviorLabel}
										</a>
									</> :
									localize('positron.console.info.startReason', 'Start Reason: {0}', startReasonLabel)
								}
							</p>
						}
					</div>
					<div className='top-separator'>
						<p className='line' data-testid='session-path'>{localize(
							'positron.console.info.runtimePath', 'Path: {0}',
							getRuntimeDisplayPath(props.session.runtimeMetadata))}
						</p>
						<p className='line' data-testid='session-source'>{localize(
							'positron.console.info.runtimeSource', 'Source: {0}',
							props.session.runtimeMetadata.runtimeSource)}
						</p>
					</div>
					{props.showSessionDetails &&
						<div className='top-separator'>
							{startFolder !== undefined &&
								<p className='line' data-testid='session-start-folder'>{localize(
									'positron.console.info.startFolder', 'Start Folder: {0}',
									startFolder)}
								</p>
							}
							<p className='line' data-testid='session-started'>{localize(
								'positron.console.info.started', 'Started: {0}',
								new Date(props.session.metadata.createdTimestamp).toLocaleString(language))}
							</p>
							{memoryBytes !== undefined &&
								<p className='line' data-testid='session-memory'>{localize(
									'positron.console.info.memory', 'Memory: {0}',
									formatCompactMemory(memoryBytes))}
								</p>
							}
						</div>
					}
				</div>
				{props.showSessionDetails &&
					<div className='top-separator actions'>
						<Button
							ariaDisabled={sessionState !== RuntimeState.Busy}
							className='link'
							onPressed={() => runSessionAction(() => props.session.interrupt())}
						>
							{localize('positron.console.info.interrupt', "Interrupt")}
						</Button>
						<Button
							ariaDisabled={starting}
							className='link'
							onPressed={() => runSessionAction(() => services.runtimeSessionService.restartSession(
								props.session.sessionId, 'User clicked Restart in the session details card'))}
						>
							{localize('positron.console.info.restart', "Restart")}
						</Button>
						<Button
							className='link'
							onPressed={() => runSessionAction(() => services.positronConsoleService.deleteConsole(props.session.sessionId))}
						>
							{localize('positron.console.info.delete', "Delete")}
						</Button>
					</div>
				}
				{channels.length > 0 &&
					<div className='top-separator actions'>
						{channels.map((channel, index) => (
							<Button
								key={`channel-${index}`}
								className='link'
								onPressed={() => showKernelOutputChannelClickHandler(channel)}
							>
								{localizeShowKernelOutputChannel(OutputChannelNames[channel])}
							</Button>
						))}
					</div>
				}
			</div>
		</PositronModalPopup>
	);
};
