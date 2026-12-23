/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { AI_ENABLED_KEY } from '../../../positronAssistant/common/positronAIConfiguration.js';
import { QuartoCommandId } from '../../browser/quartoCommands.js';
import { QUARTO_KERNEL_STATUS_WHEN } from '../../browser/quartoEditorActionBar.js';
import '../../browser/QuartoAskAssistantAction.js';

// The editor action bar evaluates these `when` clauses in each editor pane's
// scoped context. The Quarto visual editor is a custom editor over the same
// .qmd resource, so it shares the source editor's resourceLangId. Inline
// output works only in the source editor, so inline-only controls must hide
// while the visual editor is active.
function paneContext(customEditorId: string): IContext {
	const values: Record<string, unknown> = {
		'positron.quartoInlineOutputEnabled': true,
		'resourceLangId': 'quarto',
		'activeCustomEditorId': customEditorId,
		[`config.${AI_ENABLED_KEY}`]: true,
	};
	return {
		getValue: <T>(key: string) => values[key] as T | undefined,
	};
}

function visibleCommands(context: IContext, menuId = MenuId.PositronQuartoEditorActionBarMenu): string[] {
	return MenuRegistry.getMenuItems(menuId)
		.filter(isIMenuItem)
		.filter(item => !item.when || item.when.evaluate(context))
		.map(item => item.command.id)
		.sort();
}

describe('Quarto editor action bar menu', () => {
	it('shows inline output items in the source editor', () => {
		expect(visibleCommands(paneContext(''))).toMatchInlineSnapshot(`
			[
			  "positronQuarto.clearAllOutputs",
			  "positronQuarto.collapseAllOutputs",
			  "positronQuarto.expandAllOutputs",
			  "quarto.runAllCells",
			  "workbench.action.positronConsole.showNotebookConsole",
			]
		`);
	});

	it('shows only Run All in the visual editor', () => {
		expect(visibleCommands(paneContext('quarto.visualEditor'))).toEqual(['quarto.runAllCells']);
	});
});

describe('Quarto kernel status badge', () => {
	it('shows in the source editor', () => {
		expect(QUARTO_KERNEL_STATUS_WHEN?.evaluate(paneContext(''))).toBe(true);
	});

	it('hides in the visual editor', () => {
		expect(QUARTO_KERNEL_STATUS_WHEN?.evaluate(paneContext('quarto.visualEditor'))).toBe(false);
	});
});

describe('Quarto Ask Assistant button', () => {
	it('shows in the source editor', () => {
		expect(visibleCommands(paneContext(''), MenuId.EditorActionsLeft)).toContain(QuartoCommandId.AskAssistant);
	});

	it('hides in the visual editor', () => {
		expect(visibleCommands(paneContext('quarto.visualEditor'), MenuId.EditorActionsLeft)).not.toContain(QuartoCommandId.AskAssistant);
	});
});
