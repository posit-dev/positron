/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Context, CreateRule, ESTree, RuleMeta, Visitor } from '@oxlint/plugins';

export default new class SetupReactRendererBeforeDisposablesCheck implements CreateRule {

	readonly meta: RuleMeta = {
		type: 'problem',
		messages: {
			order: '`setupReactRenderer()` must be called before `ensureNoDisposablesAreLeakedInTestSuite()`. ' +
				'Mocha runs teardown hooks in FIFO order, so the React teardown must register first to unmount ' +
				'components and dispose VS Code disposables before the leak checker inspects them.',
		},
		schema: false,
	};

	create(context: Context): Visitor {
		return {
			// Match setupReactRenderer() as a direct statement (expression or variable declaration) inside a suite callback.
			['CallExpression[callee.name="suite"] > :function > BlockStatement > :matches(ExpressionStatement, VariableDeclaration) CallExpression[callee.name="setupReactRenderer"]']: (node: ESTree.CallExpression) => {
				// Walk up to the BlockStatement to find sibling statements.
				let stmt: ESTree.Node = node;
				while (stmt.parent && stmt.parent.type !== 'BlockStatement') {
					stmt = stmt.parent;
				}
				const block = stmt.parent as ESTree.BlockStatement;
				const setupIdx = block.body.indexOf(stmt as ESTree.Statement);

				// Scan backward: if ensureNoDisposablesAreLeakedInTestSuite appears earlier, report it.
				for (let i = setupIdx - 1; i >= 0; i--) {
					if (isCallInStatement(block.body[i], 'ensureNoDisposablesAreLeakedInTestSuite')) {
						context.report({ node: block.body[i], messageId: 'order' });
						return;
					}
				}
			},
		};
	}
};

/** Check whether a statement contains a call to the given function name. */
function isCallInStatement(node: ESTree.Statement, name: string): boolean {
	if (node.type === 'ExpressionStatement') {
		return isCallTo(node.expression, name);
	}
	if (node.type === 'VariableDeclaration') {
		return node.declarations.some(d => d.init && isCallTo(d.init, name));
	}
	return false;
}

function isCallTo(node: ESTree.Expression, name: string): boolean {
	return node.type === 'CallExpression'
		&& node.callee.type === 'Identifier'
		&& node.callee.name === name;
}
