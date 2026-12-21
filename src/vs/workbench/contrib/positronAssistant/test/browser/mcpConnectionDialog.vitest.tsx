/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { IUserInteractionService } from '../../../../../platform/userInteraction/browser/userInteractionService.js';
import { UserInteractionService } from '../../../../../platform/userInteraction/browser/userInteractionServiceImpl.js';
import { PositronModalReactRenderer } from '../../../../../base/browser/positronModalReactRenderer.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { McpConnectionDialog, McpConnectionMethod } from '../../browser/mcpConnectionDialog.js';
import { SHOW_MCP_CONNECTION_DIALOG_COMMAND_ID } from '../../browser/mcpConnectionDialogCommand.js';
import { AI_ENABLED_KEY, MCP_ENABLED_KEY } from '../../common/positronAIConfigurationKeys.js';

const TOKEN_WARNING = 'Treat the token like a password.';

const METHODS: McpConnectionMethod[] = [
	{
		label: 'Stdio (Recommended)',
		description: 'The agent starts the server as a command.',
		languageId: 'json',
		code: '{"mcpServers":{"positron":{"command":"/bin/sh"}}}',
	},
	{
		label: 'HTTP',
		description: 'The agent connects to a URL.',
		languageId: 'json',
		code: '{"url":"${POSITRON_MCP_URL}"}',
		alternative: {
			label: 'Write the URL and token into the configuration',
			code: '{"url":"http://127.0.0.1:1234/mcp"}',
			warning: TOKEN_WARNING,
		},
	},
	{
		label: 'Environment Variables',
		description: 'The URL and token as exports.',
		languageId: 'shellscript',
		code: 'export POSITRON_MCP_TOKEN=secret',
		warning: TOKEN_WARNING,
	},
];

describe('McpConnectionDialog', () => {
	const ctx = createTestContainer()
		.withReactServices()
		// The code renders in a real Monaco editor, whose view needs IUserInteractionService.
		.stub(IUserInteractionService, new UserInteractionService())
		.build();
	const rtl = setupRTLRenderer(() => ctx.reactServices);

	// jsdom computes no layout, so give elements a size for Monaco to render its lines into.
	beforeEach(() => {
		vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
			width: 600, height: 300, top: 0, left: 0, right: 600, bottom: 300, x: 0, y: 0, toJSON: () => ({}),
		});
		vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
		vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
	});

	let renderer: PositronModalReactRenderer;
	beforeEach(() => {
		renderer = stubInterface<PositronModalReactRenderer>({ onKeyDown: Event.None, onResize: Event.None, dispose: vi.fn() });
	});

	function renderDialog(withLearnMore = true) {
		const learnMoreUrl = withLearnMore ? 'https://positron.posit.co/mcp-server' : undefined;
		rtl.render(<McpConnectionDialog learnMoreUrl={learnMoreUrl} methods={METHODS} renderer={renderer} />);
	}

	it('selects the first method and shows its description', async () => {
		renderDialog();

		expect(await screen.findByRole('radio', { name: 'Stdio (Recommended)' })).toBeChecked();
		expect(screen.getByText('The agent starts the server as a command.')).toBeInTheDocument();
		expect(screen.getByRole('textbox', { name: 'Stdio (Recommended) Configuration' })).toBeInTheDocument();
	});

	it('shows the token warning only for methods that have one', async () => {
		const user = userEvent.setup();
		renderDialog();
		expect(screen.queryByText(TOKEN_WARNING)).not.toBeInTheDocument();

		await user.click(screen.getByRole('radio', { name: 'Environment Variables' }));
		expect(screen.getByText('The URL and token as exports.')).toBeInTheDocument();
		expect(screen.getByText(TOKEN_WARNING)).toBeInTheDocument();

		await user.click(screen.getByRole('radio', { name: 'Stdio (Recommended)' }));
		expect(screen.queryByText(TOKEN_WARNING)).not.toBeInTheDocument();
	});

	it('moves the selection with the arrow keys', async () => {
		const user = userEvent.setup();
		renderDialog();
		await user.click(screen.getByRole('radio', { name: 'Stdio (Recommended)' }));

		await user.keyboard('{ArrowDown}');

		const http = screen.getByRole('radio', { name: 'HTTP' });
		expect(http).toBeChecked();
		expect(http).toHaveFocus();
		expect(screen.getByText('The agent connects to a URL.')).toBeInTheDocument();
	});

	it('copies the selected method\'s code and confirms it', async () => {
		const user = userEvent.setup();
		const writeText = vi.fn();
		ctx.instantiationService.stub(IClipboardService, { writeText });
		renderDialog();

		await user.click(screen.getByRole('radio', { name: 'Environment Variables' }));
		await user.click(screen.getByRole('button', { name: 'Copy' }));

		expect(writeText).toHaveBeenCalledWith('export POSITRON_MCP_TOKEN=secret');
		expect(screen.getByRole('status')).toHaveTextContent('Copied');
		expect(renderer.dispose).not.toHaveBeenCalled();

		// The confirmation belongs to the method it was copied from.
		await user.click(screen.getByRole('radio', { name: 'HTTP' }));
		expect(screen.getByRole('status')).toHaveTextContent('');
	});

	it('switches to a method\'s alternative code and back', async () => {
		const user = userEvent.setup();
		const writeText = vi.fn();
		ctx.instantiationService.stub(IClipboardService, { writeText });
		renderDialog();
		expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

		await user.click(screen.getByRole('radio', { name: 'HTTP' }));
		const checkbox = screen.getByRole('checkbox', { name: 'Write the URL and token into the configuration' });
		expect(checkbox).not.toBeChecked();
		expect(screen.queryByText(TOKEN_WARNING)).not.toBeInTheDocument();
		await user.click(screen.getByRole('button', { name: 'Copy' }));
		expect(writeText).toHaveBeenLastCalledWith('{"url":"${POSITRON_MCP_URL}"}');

		await user.click(checkbox);
		expect(screen.getByText(TOKEN_WARNING)).toBeInTheDocument();
		// The confirmation was for the other form of the code.
		expect(screen.getByRole('status')).toHaveTextContent('');
		await user.click(screen.getByRole('button', { name: 'Copy' }));
		expect(writeText).toHaveBeenLastCalledWith('{"url":"http://127.0.0.1:1234/mcp"}');
	});

	it('starts each method on its main code', async () => {
		const user = userEvent.setup();
		renderDialog();

		await user.click(screen.getByRole('radio', { name: 'HTTP' }));
		await user.click(screen.getByRole('checkbox', { name: 'Write the URL and token into the configuration' }));
		await user.click(screen.getByRole('radio', { name: 'Stdio (Recommended)' }));
		await user.click(screen.getByRole('radio', { name: 'HTTP' }));

		expect(screen.getByRole('checkbox', { name: 'Write the URL and token into the configuration' })).not.toBeChecked();
		expect(screen.queryByText(TOKEN_WARNING)).not.toBeInTheDocument();
	});

	it('reports a failed copy', async () => {
		const user = userEvent.setup();
		const error = vi.fn();
		ctx.instantiationService.stub(IClipboardService, { writeText: vi.fn().mockRejectedValue(new Error('denied')) });
		ctx.instantiationService.stub(INotificationService, { error });
		renderDialog();

		await user.click(screen.getByRole('button', { name: 'Copy' }));

		expect(error).toHaveBeenCalledWith(expect.stringContaining('denied'));
		expect(screen.getByRole('status')).toHaveTextContent('');
	});

	it('opens the documentation from Learn more', async () => {
		const user = userEvent.setup();
		const open = vi.fn().mockResolvedValue(true);
		ctx.instantiationService.stub(IOpenerService, { open });
		renderDialog();

		await user.click(screen.getByRole('button', { name: 'Learn more about connecting agents' }));

		expect(open).toHaveBeenCalledWith(URI.parse('https://positron.posit.co/mcp-server'), { openExternal: true });
	});

	it('omits Learn more without a URL', () => {
		renderDialog(false);

		expect(screen.queryByRole('button', { name: 'Learn more about connecting agents' })).not.toBeInTheDocument();
	});

	it('closes from the footer and title bar Close buttons', async () => {
		const user = userEvent.setup();
		renderDialog();

		for (const button of screen.getAllByRole('button', { name: 'Close' })) {
			vi.mocked(renderer.dispose).mockClear();
			await user.click(button);
			expect(renderer.dispose).toHaveBeenCalled();
		}
	});

	it('closes when the MCP server is turned off', async () => {
		const configurationService = ctx.get(IConfigurationService) as TestConfigurationService;
		await configurationService.setUserConfiguration(AI_ENABLED_KEY, true);
		await configurationService.setUserConfiguration(MCP_ENABLED_KEY, true);
		renderDialog();

		// An unrelated change leaves it open.
		configurationService.onDidChangeConfigurationEmitter.fire(changeOf('editor.fontSize'));
		expect(renderer.dispose).not.toHaveBeenCalled();

		await configurationService.setUserConfiguration(MCP_ENABLED_KEY, false);
		configurationService.onDidChangeConfigurationEmitter.fire(changeOf(MCP_ENABLED_KEY));
		expect(renderer.dispose).toHaveBeenCalled();
	});
});

describe('positron.mcp.showConnectionDialog', () => {
	const ctx = createTestContainer().withReactServices().build();

	function run(options: unknown) {
		const command = CommandsRegistry.getCommand(SHOW_MCP_CONNECTION_DIALOG_COMMAND_ID)!;
		return ctx.instantiationService.invokeFunction(accessor => command.handler(accessor, options));
	}

	it('does nothing while the MCP server is off', async () => {
		const configurationService = ctx.get(IConfigurationService) as TestConfigurationService;
		await configurationService.setUserConfiguration(AI_ENABLED_KEY, false);
		await configurationService.setUserConfiguration(MCP_ENABLED_KEY, true);

		// Arguments that would otherwise be refused, so a missing gate shows as a throw.
		expect(() => run(undefined)).not.toThrow();
	});

	it('refuses options without connection methods', async () => {
		const configurationService = ctx.get(IConfigurationService) as TestConfigurationService;
		await configurationService.setUserConfiguration(AI_ENABLED_KEY, true);
		await configurationService.setUserConfiguration(MCP_ENABLED_KEY, true);

		expect(() => run({ methods: [] })).toThrow(/connection methods/);
		expect(() => run({ methods: [{ label: 'Stdio' }] })).toThrow(/connection methods/);
	});
});

function changeOf(key: string): IConfigurationChangeEvent {
	return stubInterface<IConfigurationChangeEvent>({ affectsConfiguration: (k: string) => k === key });
}
