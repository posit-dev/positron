/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as eslint from 'eslint';
import { TSESTree } from '@typescript-eslint/utils';

/**
 * Flags an onContextMenu prop on an HTML element (a lowercase JSX tag) that is not the
 * onContextMenu returned by useContextMenuTrigger. Props passed to components are not checked; the
 * element the component renders is.
 * A hand-written handler opens the menu for the mouse but not for Shift+F10 or the Menu key on
 * macOS, which fires no contextmenu event for those keys.
 */
export default new class ContextMenuKeyboard implements eslint.Rule.RuleModule {

	readonly meta: eslint.Rule.RuleMetaData = {
		type: 'problem',
		messages: {
			useTrigger: 'Wire onContextMenu through useContextMenuTrigger (src/vs/base/browser/positronContextMenuTrigger.tsx), ' +
				'so Shift+F10 and the Menu key open the menu too. Spread its result on the element, or pass its onContextMenu and onKeyDown.',
		},
		schema: false,
	};

	create(context: eslint.Rule.RuleContext): eslint.Rule.RuleListener {
		return {
			['JSXOpeningElement[name.type="JSXIdentifier"][name.name=/^[a-z]/] > JSXAttribute[name.name="onContextMenu"]']: (node: TSESTree.JSXAttribute) => {
				// Allowed: onContextMenu={contextMenuTrigger.onContextMenu}.
				const value = node.value;
				if (
					value?.type === 'JSXExpressionContainer' &&
					value.expression.type === 'MemberExpression' &&
					value.expression.property.type === 'Identifier' &&
					value.expression.property.name === 'onContextMenu'
				) {
					return;
				}
				context.report({ node: node as unknown as eslint.Rule.Node, messageId: 'useTrigger' });
			},
		};
	}
};
