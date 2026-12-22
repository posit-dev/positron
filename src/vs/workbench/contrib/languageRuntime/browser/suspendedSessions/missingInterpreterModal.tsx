/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './missingInterpreterModal.css';

// React.
import { useState } from 'react';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { PositronDynamicModalDialog } from '../../../../browser/positronComponents/positronDynamicModalDialog/positronDynamicModalDialog.js';
import { DestructiveTwoButtonFooter } from '../../../../browser/positronComponents/positronDynamicModalDialog/components/destructiveTwoButtonFooter.js';
import { ThreeButtonFooter } from '../../../../browser/positronComponents/positronDynamicModalDialog/components/threeButtonFooter.js';
import { DropDownListBox } from '../../../../browser/positronComponents/dropDownListBox/dropDownListBox.js';
import { InterpreterEntry } from '../../../../browser/positronNewFolderFlow/components/steps/interpreterEntry.js';
import { interpretersToDropdownItems } from '../../../../browser/positronNewFolderFlow/utilities/interpreterDropDownUtils.js';
import { comparePickerRuntimes, ILanguageRuntimeMetadata, ILanguageRuntimeService } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IRuntimeSessionService } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { isSameMinorVersion, recommendReplacement } from './replacementInterpreter.js';

/** What the user chose to do with a session whose interpreter is missing. */
export type MissingInterpreterChoice =
	| { readonly action: 'resume'; readonly runtime: ILanguageRuntimeMetadata }
	| { readonly action: 'delete' };

interface MissingInterpreterModalProps {
	readonly renderer: PositronModalReactRenderer;
	readonly sessionName: string;
	readonly saved: ILanguageRuntimeMetadata;
	readonly candidates: readonly ILanguageRuntimeMetadata[];
	readonly onChoose: (choice: MissingInterpreterChoice | undefined) => void;
}

const MissingInterpreterModal = ({ renderer, sessionName, saved, candidates, onChoose }: MissingInterpreterModalProps) => {
	const [recommended] = useState(() => recommendReplacement(saved, candidates));
	const [selected, setSelected] = useState(recommended);
	// Sorted by source because the list separates runs of the same source.
	const [entries] = useState(() => interpretersToDropdownItems(
		[...candidates].sort((a, b) => a.runtimeSource.localeCompare(b.runtimeSource) || comparePickerRuntimes(a, b)),
		recommended?.runtimeId));

	const choose = (choice: MissingInterpreterChoice | undefined) => {
		onChoose(choice);
		renderer.dispose();
	};

	const missing = localize('positron.missingInterpreter.message',
		"{0} was suspended with {1}, which is no longer installed at {2}.",
		sessionName, saved.runtimeName, saved.runtimePath);
	const cancel = localize('positron.missingInterpreter.cancel', "Cancel");
	const deleteSession = localize('positron.missingInterpreter.delete', "Delete Session");

	const content = candidates.length === 0 ?
		<div className='missing-interpreter'>
			<p>{missing}</p>
			<p>{localize('positron.missingInterpreter.none',
				"No {0} interpreters are installed, so it can't be resumed.", saved.languageName)}</p>
		</div> :
		<div className='missing-interpreter'>
			<p>{missing}</p>
			<label className='missing-interpreter-choose'>
				{localize('positron.missingInterpreter.choose',
					"Choose another {0} interpreter to resume it with:", saved.languageName)}
				<DropDownListBox
					createItem={item => <InterpreterEntry interpreterInfo={item.options.value} />}
					entries={entries}
					selectedIdentifier={selected?.runtimeId}
					title={localize('positron.missingInterpreter.select', "Select an interpreter")}
					onSelectionChanged={item => setSelected(candidates.find(runtime => runtime.runtimeId === item.options.identifier))}
				/>
			</label>
			{selected && !isSameMinorVersion(selected, saved) &&
				<div className='missing-interpreter-warning' role='status'>
					<span aria-hidden='true' className='codicon codicon-warning' />
					<span>{localize('positron.missingInterpreter.versionWarning',
						"{0} is a different version from {1}. Some objects might not load because of the difference.",
						selected.runtimeName, saved.runtimeName)}</span>
				</div>
			}
		</div>;

	return (
		<PositronDynamicModalDialog
			content={content}
			footer={candidates.length === 0 ?
				<DestructiveTwoButtonFooter
					primaryButtonTitle={deleteSession}
					secondaryButtonTitle={cancel}
					onPrimaryButton={() => choose({ action: 'delete' })}
					onSecondaryButton={() => choose(undefined)}
				/> :
				<ThreeButtonFooter
					leftButtonTitle={deleteSession}
					primaryButtonTitle={localize('positron.missingInterpreter.resume', "Resume")}
					secondaryButtonTitle={cancel}
					onLeftButton={() => choose({ action: 'delete' })}
					onPrimaryButton={() => selected && choose({ action: 'resume', runtime: selected })}
					onSecondaryButton={() => choose(undefined)}
				/>
			}
			renderer={renderer}
			title={localize('positron.missingInterpreter.title', "Interpreter Not Found")}
			width={480}
			onCancel={() => choose(undefined)}
		/>
	);
};

/**
 * Asks what to do with a suspended session whose interpreter is no longer
 * installed: resume it with another interpreter of its language, or delete
 * it. Resolves to undefined if the user cancels.
 *
 * @param sessionName The name of the session.
 * @param saved The interpreter the session was suspended with.
 * @param candidates The installed interpreters of the session's language.
 */
export function showMissingInterpreterModal(sessionName: string, saved: ILanguageRuntimeMetadata,
	candidates: readonly ILanguageRuntimeMetadata[]): Promise<MissingInterpreterChoice | undefined> {
	return new Promise(resolve => {
		const renderer = new PositronModalReactRenderer({ onDisposed: () => resolve(undefined) });
		renderer.render(<MissingInterpreterModal
			candidates={candidates}
			renderer={renderer}
			saved={saved}
			sessionName={sessionName}
			onChoose={resolve}
		/>);
	});
}

/** The services `chooseResumeInterpreter` uses. */
export interface IMissingInterpreterServices {
	readonly languageRuntimeService: ILanguageRuntimeService;
	readonly runtimeSessionService: IRuntimeSessionService;
}

/**
 * Finds the interpreter to resume a suspended session with: its own if it is
 * still installed, or else one the user picks.
 *
 * @param services The services to use.
 * @param saved The interpreter the session was suspended with.
 * @param sessionName The name of the session.
 * @returns The interpreter; 'delete' if the user chose to delete the session;
 * or undefined if the user cancelled.
 */
export async function chooseResumeInterpreter(services: IMissingInterpreterServices, saved: ILanguageRuntimeMetadata,
	sessionName: string): Promise<ILanguageRuntimeMetadata | 'delete' | undefined> {
	const { languageRuntimeService, runtimeSessionService } = services;
	if (!await runtimeSessionService.isInterpreterMissing(saved)) {
		return saved;
	}
	const others = languageRuntimeService.registeredRuntimes.filter(runtime =>
		runtime.languageId === saved.languageId && runtime.runtimeId !== saved.runtimeId);
	const missing = await Promise.all(others.map(runtime => runtimeSessionService.isInterpreterMissing(runtime)));
	const choice = await showMissingInterpreterModal(sessionName, saved, others.filter((_, i) => !missing[i]));
	return choice?.action === 'delete' ? 'delete' : choice?.runtime;
}
