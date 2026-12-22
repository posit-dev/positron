/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { PositronReactServices } from '../../../../../base/browser/positronReactServices.js';
import { createTestContainer } from '../../../../../test/vitest/positronTestContainer.js';
import { setupRTLRenderer } from '../../../../../test/vitest/reactTestingLibrary.js';
import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { ILanguageRuntimeMetadata, ILanguageRuntimeService } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import { IRuntimeSessionService } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { chooseResumeInterpreter } from '../../browser/suspendedSessions/missingInterpreterModal.js';

const r = (languageVersion: string, languageId = 'r', runtimeSource = 'System') => stubInterface<ILanguageRuntimeMetadata>({
	runtimeId: `${languageId}-${languageVersion}`,
	runtimeName: `R ${languageVersion}`,
	runtimePath: `/opt/R/${languageVersion}/bin/R`,
	languageId,
	languageName: 'R',
	languageVersion,
	runtimeSource,
	runtimeDisplayPath: undefined,
	picker: undefined,
});

describe('Missing interpreter dialog', () => {
	const ctx = createTestContainer().withReactServices().build();
	setupRTLRenderer(() => ctx.reactServices);

	beforeEach(() => {
		// The modal's renderer finds its container through the services singleton.
		PositronReactServices.services = ctx.reactServices;
	});

	afterEach(async () => {
		for (const cancel of screen.queryAllByRole('button', { name: 'Cancel' })) {
			await userEvent.click(cancel);
		}
	});

	const saved = r('4.3.1');

	const dropdown = () => screen.findByRole('button', { name: /^Choose another R interpreter/ });

	/** Starts choosing an interpreter for a session suspended with R 4.3.1. */
	function choose(installed: ILanguageRuntimeMetadata[], missing: ILanguageRuntimeMetadata[] = [saved]) {
		return chooseResumeInterpreter({
			languageRuntimeService: stubInterface<ILanguageRuntimeService>({ registeredRuntimes: [...installed, ...missing] }),
			runtimeSessionService: stubInterface<IRuntimeSessionService>({
				isInterpreterMissing: async runtime => missing.includes(runtime),
			}),
		}, saved, 'R 4.3.1');
	}

	it('uses the saved interpreter without asking when it is installed', async () => {
		expect(await choose([], [])).toBe(saved);
		expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
	});

	it('names the interpreter and recommends one of the same minor version', async () => {
		const result = choose([r('4.5.0'), r('4.3.3'), r('4.4.1', 'python'), r('4.2.0')], [saved, r('4.3.2')]);

		expect(await screen.findByText('R 4.3.1 was suspended with R 4.3.1, which is no longer installed at /opt/R/4.3.1/bin/R.')).toBeInTheDocument();
		expect(await dropdown()).toHaveTextContent('R 4.3.3/opt/R/4.3.3/bin/RSystem');
		expect(screen.queryByRole('status')).not.toBeInTheDocument();

		await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
		expect((await result)).toEqual(r('4.3.3'));
	});

	it('warns when the chosen interpreter is another minor version', async () => {
		const result = choose([r('4.3.3'), r('4.5.0')]);

		await userEvent.click(await dropdown());
		await userEvent.click(await screen.findByRole('button', { name: /^R 4\.5\.0/ }));
		expect(screen.getByRole('status')).toHaveTextContent(
			'R 4.5.0 is a different version from R 4.3.1. Some objects might not load because of the difference.');

		await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
		expect(await result).toEqual(r('4.5.0'));
	});

	it('recommends the nearest newer version, with a warning, when no minor version matches', async () => {
		void choose([r('4.2.0'), r('4.6.0'), r('4.4.2')]);

		expect(await dropdown()).toHaveTextContent('R 4.4.2');
		expect(screen.getByRole('status')).toBeInTheDocument();
	});

	it('lists interpreters by source, newest first', async () => {
		void choose([r('4.2.0'), r('4.4.0', 'r', 'Conda'), r('4.5.0')]);

		await userEvent.click(await dropdown());
		const items = await screen.findAllByRole('button', { name: /^R 4/ });
		expect(items.map(item => item.textContent)).toEqual([
			'R 4.4.0/opt/R/4.4.0/bin/RConda',
			'R 4.5.0/opt/R/4.5.0/bin/RSystem',
			'R 4.2.0/opt/R/4.2.0/bin/RSystem',
		]);
		await userEvent.keyboard('{Escape}');
	});

	it('resolves to delete or cancel', async () => {
		const deleted = choose([r('4.5.0')]);
		await userEvent.click(await screen.findByRole('button', { name: 'Delete Session' }));
		expect(await deleted).toBe('delete');

		const cancelled = choose([r('4.5.0')]);
		await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
		expect(await cancelled).toBeUndefined();
	});

	it('offers only delete and cancel when no interpreter of the language is installed', async () => {
		const result = choose([r('4.5.0', 'python')]);

		expect(await screen.findByText('No R interpreters are installed, so it can\'t be resumed.')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /^Choose another/ })).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();

		await userEvent.click(screen.getByRole('button', { name: 'Delete Session' }));
		expect(await result).toBe('delete');
	});
});
