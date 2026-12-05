/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { setWorkModesEnabled } from '../../../../services/positronWorkModes/common/workModesStartup.js';
import { ExtensionsPageInput, OpenExtensionsPageAction } from '../../browser/extensionsPage.js';

describe('OpenExtensionsPageAction', () => {
	afterEach(() => setWorkModesEnabled(false));

	/** Runs the command and returns the type ids of the editors it opened. */
	async function run(): Promise<string[]> {
		const opened: string[] = [];
		const editorService = stubInterface<IEditorService>({
			editors: [],
			openEditor: (async (input: EditorInput) => {
				opened.push(input.typeId);
				input.dispose();
				return undefined;
			}) as IEditorService['openEditor'],
		});
		await new OpenExtensionsPageAction().run(stubInterface<ServicesAccessor>({ get: (() => editorService) as ServicesAccessor['get'] }));
		return opened;
	}

	it('is in the Command Palette, and runs, only while work modes are on', async () => {
		const { desc } = new OpenExtensionsPageAction();
		const openedWithWorkModesOff = await run();
		setWorkModesEnabled(true);
		const openedWithWorkModesOn = await run();

		expect({ id: desc.id, f1: desc.f1, precondition: desc.precondition?.serialize(), openedWithWorkModesOff, openedWithWorkModesOn }).toMatchInlineSnapshot(`
			{
			  "f1": true,
			  "id": "positron.extensions.openPage",
			  "openedWithWorkModesOff": [],
			  "openedWithWorkModesOn": [
			    "workbench.input.positronExtensionsPage",
			  ],
			  "precondition": "positronWorkModes.enabled",
			}
		`);
		expect(openedWithWorkModesOn).toEqual([ExtensionsPageInput.TypeID]);
	});
});
