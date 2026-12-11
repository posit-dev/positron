/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import '../../../browser/positronModalDialogs/codePreviewDialog.css';
import './mcpConnectionDialog.css';
import '../../../../base/browser/ui/positronComponents/positronScrollbar.css';

// React.
import { useEffect, useId, useRef, useState } from 'react';

// Other dependencies.
import { localize } from '../../../../nls.js';
import { URI } from '../../../../base/common/uri.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { positronClassNames } from '../../../../base/common/positronUtilities.js';
import { Button } from '../../../../base/browser/ui/positronComponents/button/button.js';
import { usePositronReactServicesContext } from '../../../../base/browser/positronReactRendererContext.js';
import { PositronModalReactRenderer } from '../../../../base/browser/positronModalReactRenderer.js';
import { Checkbox } from '../../../browser/positronComponents/positronModalDialog/components/checkbox.js';
import { OneButtonFooter } from '../../../browser/positronComponents/positronDynamicModalDialog/components/oneButtonFooter.js';
import { PositronDynamicModalDialog } from '../../../browser/positronComponents/positronDynamicModalDialog/positronDynamicModalDialog.js';
import { EditableCodeEditor, EditableCodeEditorWidget } from '../../../browser/positronComponents/editableCodeEditor/editableCodeEditor.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { AI_ENABLED_KEY, MCP_ENABLED_KEY } from '../common/positronAIConfigurationKeys.js';

// The width of the dialog. Matches the Import Data dialog, which has the same list beside a code
// preview.
const MCP_CONNECTION_DIALOG_WIDTH = 800;

/**
 * One way an agent can connect, as the dialog shows it.
 */
export interface McpConnectionMethod {
	/** The method's name in the list. */
	readonly label: string;

	/** What the method is for and how to use it. */
	readonly description: string;

	/** The language the code is highlighted as. */
	readonly languageId: string;

	/** The code the user copies into the agent's configuration. */
	readonly code: string;

	/** A caution shown with the code, e.g. that it holds a credential. */
	readonly warning?: string;

	/** Another form of the code, offered as a checkbox that switches to it. */
	readonly alternative?: McpConnectionAlternative;
}

/**
 * Another form of a method's code.
 */
export interface McpConnectionAlternative {
	/** The checkbox's label. */
	readonly label: string;

	/** The code shown while the checkbox is checked. */
	readonly code: string;

	/** A caution shown with this form of the code. */
	readonly warning?: string;
}

/**
 * Options for showing the MCP connection dialog.
 */
export interface McpConnectionDialogOptions {
	/** The methods, in the order listed. The first is selected on open. */
	readonly methods: readonly McpConnectionMethod[];

	/** Where connecting an agent is documented. */
	readonly learnMoreUrl?: string;
}

/**
 * Shows the dialog that tells a user how to connect a coding agent Positron does not configure
 * itself to Positron's MCP server.
 * @param options The dialog options.
 */
export const showMcpConnectionDialog = (options: McpConnectionDialogOptions) => {
	const renderer = new PositronModalReactRenderer();
	renderer.render(
		<McpConnectionDialog
			learnMoreUrl={options.learnMoreUrl}
			methods={options.methods}
			renderer={renderer}
		/>
	);
};

/**
 * McpConnectionDialogProps interface.
 */
interface McpConnectionDialogProps extends McpConnectionDialogOptions {
	readonly renderer: PositronModalReactRenderer;
}

/**
 * McpConnectionDialog component.
 * @param props The component props.
 */
export const McpConnectionDialog = (props: McpConnectionDialogProps) => {
	// Get services.
	const services = usePositronReactServicesContext();

	// Reference hooks.
	const editorRef = useRef<EditableCodeEditorWidget>(undefined!);

	// Id hooks. The radio buttons share a name so the browser groups them, which gives the group
	// one Tab stop with the arrow keys moving the selection.
	const groupName = useId();

	const [selectedIndex, setSelectedIndex] = useState(0);
	const selected = props.methods[selectedIndex];

	// Whether the selected method's alternative is shown. Each method starts on its main form.
	const [alternativeShown, setAlternativeShown] = useState(false);
	const shown = alternativeShown && selected.alternative ? selected.alternative : selected;

	// The code last copied, so the confirmation belongs to what is shown.
	const [copiedKey, setCopiedKey] = useState<string | undefined>(undefined);

	// Identifies the code on screen, which the editor and the copy confirmation are tied to.
	const codeKey = `${selectedIndex}:${shown === selected ? 'main' : 'alternative'}`;

	const selectMethod = (index: number) => {
		setSelectedIndex(index);
		setAlternativeShown(false);
	};

	// The connection details stop working when the server is turned off, so the dialog closes
	// rather than offer them.
	useEffect(() => {
		const disposable = services.configurationService.onDidChangeConfiguration(e => {
			if ((e.affectsConfiguration(AI_ENABLED_KEY) || e.affectsConfiguration(MCP_ENABLED_KEY)) &&
				!mcpEnabled(services.configurationService)) {
				props.renderer.dispose();
			}
		});
		return () => disposable.dispose();
	}, [services.configurationService, props.renderer]);

	const closeHandler = () => {
		props.renderer.dispose();
	};

	const copyHandler = async () => {
		try {
			await services.clipboardService.writeText(editorRef.current.getCode());
			setCopiedKey(codeKey);
		} catch (err) {
			services.notificationService.error(localize(
				'positron.mcpConnection.copyFailed',
				"Could not copy to the clipboard: {0}",
				toErrorMessage(err)
			));
		}
	};

	const learnMoreHandler = () => {
		if (props.learnMoreUrl) {
			services.openerService.open(URI.parse(props.learnMoreUrl), { openExternal: true });
		}
	};

	const methodLabel = localize('positron.mcpConnection.method', "Method");

	return (
		<PositronDynamicModalDialog
			content={
				<div className='mcp-connection'>
					<div className='body'>
						<fieldset className='method-list code-preview-dialog-options positron-scrollbar'>
							<legend className='method-header'>{methodLabel}</legend>
							{props.methods.map((method, index) =>
								<label
									key={method.label}
									className={positronClassNames('method-list-item code-preview-dialog-option', { 'selected': index === selectedIndex })}
								>
									<input
										checked={index === selectedIndex}
										className='method-radio'
										name={groupName}
										type='radio'
										onChange={() => selectMethod(index)}
									/>
									{method.label}
								</label>
							)}
						</fieldset>
						<div className='details'>
							<div className='code-header'>
								<span className='code-title'>{selected.label}</span>
								<span className='copy'>
									{/* Announced when it appears, since focus stays on the Copy button. */}
									<span className='copied' role='status'>
										{copiedKey === codeKey &&
											localize('positron.mcpConnection.copied', "Copied")}
									</span>
									<Button className='button dialog-button small' onPressed={copyHandler}>
										{localize('positron.mcpConnection.copy', "Copy")}
									</Button>
								</span>
							</div>
							<div className='description'>{selected.description}</div>
							{selected.alternative &&
								<Checkbox
									// Keyed on the method, so each method's checkbox starts unchecked.
									key={selectedIndex}
									label={selected.alternative.label}
									onChanged={setAlternativeShown}
								/>
							}
							{shown.warning && <div className='warning'>{shown.warning}</div>}
							<div className='code code-preview-dialog-code positron-scrollbar'>
								<EditableCodeEditor
									// The editor seeds its content once on mount, so key on the code shown to
									// remount it whenever that changes.
									key={codeKey}
									ref={editorRef}
									readOnly
									ariaLabel={localize('positron.mcpConnection.codeLabel', "{0} Configuration", selected.label)}
									code={shown.code}
									languageId={selected.languageId}
								/>
							</div>
						</div>
					</div>
					{props.learnMoreUrl &&
						<button className='learn-more' type='button' onClick={learnMoreHandler}>
							{localize('positron.mcpConnection.learnMore', "Learn more about connecting agents")}
						</button>
					}
				</div>
			}
			footer={
				<OneButtonFooter
					buttonTitle={localize('positron.mcpConnection.close', "Close")}
					onButton={closeHandler}
				/>
			}
			renderer={props.renderer}
			title={localize('positron.mcpConnection.title', "Connect Another Agent")}
			width={MCP_CONNECTION_DIALOG_WIDTH}
			onCancel={closeHandler}
		/>
	);
};

/**
 * Whether the MCP server is on: the main AI switch and the server's own setting.
 * @param configurationService The configuration service.
 */
export function mcpEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(AI_ENABLED_KEY) === true &&
		configurationService.getValue<boolean>(MCP_ENABLED_KEY) === true;
}
