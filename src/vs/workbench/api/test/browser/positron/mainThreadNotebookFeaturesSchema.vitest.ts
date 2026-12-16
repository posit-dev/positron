/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { createLightTestContainer } from '../../../../../test/vitest/lightTestContainer.js';
import { URI } from '../../../../../base/common/uri.js';
import { IExtHostContext } from '../../../../services/extensions/common/extHostCustomers.js';
import { ExtensionHostKind } from '../../../../services/extensions/common/extensionHostKind.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IRuntimeSessionService } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { IPositronNotebookService } from '../../../../contrib/positronNotebook/browser/positronNotebookService.js';
import { IQuartoOutputCacheService } from '../../../../contrib/positronQuarto/common/quartoExecutionTypes.js';
import { MainThreadNotebookFeatures } from '../../../browser/positron/mainThreadNotebookFeatures.js';

// The layout version the cache service writes into every file. `OutputCache.schema` must report it, so
// a callers' version check follows the real files. The mock changes it to a value no other test uses.
vi.mock('../../../../contrib/positronQuarto/common/quartoExecutionTypes.js', async importOriginal => ({
	...await importOriginal<typeof import('../../../../contrib/positronQuarto/common/quartoExecutionTypes.js')>(),
	CACHE_VERSION: 7,
}));

describe('MainThreadNotebookFeatures output cache schema', () => {
	createLightTestContainer().build();

	it('reports the version the cache service writes, not a separate constant', async () => {
		const features = new MainThreadNotebookFeatures(
			stubInterface<IExtHostContext>({ extensionHostKind: ExtensionHostKind.LocalProcess }),
			stubInterface<IEditorService>(),
			stubInterface<IPositronNotebookService>(),
			stubInterface<ILogService>(),
			stubInterface<IConfigurationService>(),
			stubInterface<IRuntimeSessionService>(),
			stubInterface<IInstantiationService>({ createInstance: (() => ({})) as IInstantiationService['createInstance'] }),
			stubInterface<IQuartoOutputCacheService>({ cacheDirectory: URI.file('/cache') }),
			stubInterface<ICodeEditorService>(),
			stubInterface<IFileService>(),
		);

		expect((await features.$getOutputCache())!.schema).toBe(7);
		features.dispose();
	});
});
