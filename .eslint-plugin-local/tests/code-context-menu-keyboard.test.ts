/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { RuleTester } from 'eslint';
import { suite, test } from 'node:test';
import tseslint from 'typescript-eslint';
import rule from '../code-context-menu-keyboard.ts';

RuleTester.describe = suite;
RuleTester.it = test;

const errors = [{ messageId: 'useTrigger' }];

new RuleTester({
	languageOptions: {
		parser: tseslint.parser,
		parserOptions: { ecmaFeatures: { jsx: true } },
	},
}).run('code-context-menu-keyboard', rule, {
	valid: [
		`const a = <div {...contextMenuTrigger} />;`,
		`const a = <div onContextMenu={contextMenuTrigger.onContextMenu} onKeyDown={contextMenuTrigger.onKeyDown} />;`,
		`const a = <div onClick={handleClick} />;`,
		`const a = <Row onContextMenu={handleContextMenu} />;`,
	],
	invalid: [
		{ code: `const a = <div onContextMenu={handleContextMenu} />;`, errors },
		{ code: `const a = <div onContextMenu={e => showMenu(e.clientX, e.clientY)} />;`, errors },
		{ code: `const a = <div onContextMenu={props.onEmptySpaceContextMenu} />;`, errors },
		{ code: `const a = <section onContextMenu />;`, errors },
	],
});
