/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { ensureNoLeakedDisposables } from '../../../../test/vitest/vitestUtils.js';
import { stubInterface } from '../../../../test/vitest/stubInterface.js';
import { URI } from '../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { asWebviewUri } from '../../webview/common/webview.js';
import { IOverlayWebview, IWebviewService, WebviewInitInfo } from '../../webview/browser/webview.js';
import { INotebookService } from '../../notebook/common/notebookService.js';
import { INotebookRendererMessagingService } from '../../notebook/common/notebookRendererMessagingService.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { INotebookRendererInfo, RendererMessagingSpec } from '../../notebook/common/notebookCommon.js';
import { ILanguageRuntimeMessageWebOutput } from '../../../services/languageRuntime/common/languageRuntimeService.js';
import { ILanguageRuntimeSession } from '../../../services/runtimeSession/common/runtimeSessionService.js';
import { IPositronRenderMessage } from '../../notebook/browser/view/renderers/webviewMessages.js';
import { PositronNotebookOutputWebviewService } from './notebookOutputWebviewServiceImpl.js';
import { FILL_VIEWPORT_CSS } from './fillViewport.js';

describe('PositronNotebookOutputWebviewService', () => {
	ensureNoLeakedDisposables();

	it('raw HTML webviews use the notebook base URI for relative assets', async () => {
		let capturedInitInfo: WebviewInitInfo | undefined;
		let capturedHtml: string | undefined;

		const createWebviewOverlay = (initInfo: WebviewInitInfo): IOverlayWebview => {
			capturedInitInfo = initInfo;
			return stubInterface<IOverlayWebview>({
				setHtml(html: string) {
					capturedHtml = html;
				},
			});
		};

		const webviewService = stubInterface<IWebviewService>({ createWebviewOverlay });

		const instantiationService = stubInterface<IInstantiationService>({
			createInstance: ((_ctor: unknown, options: { id: string; sessionId: string; webview: unknown }) => ({
				id: options.id,
				sessionId: options.sessionId,
				webview: options.webview,
				onDidRender: Event.None,
				dispose() { },
			})) as IInstantiationService['createInstance'],
		});

		const service = new PositronNotebookOutputWebviewService(
			webviewService,
			stubInterface<INotebookService>({}),
			stubInterface<IWorkspaceTrustManagementService>({}),
			stubInterface<INotebookRendererMessagingService>({}),
			stubInterface<ILogService>({}),
			instantiationService,
		);

		const baseUri = URI.file('/workspace/maps');
		await service.createRawHtmlOutputWebview('output-1', '<iframe src="map.html"></iframe>', baseUri);

		expect(
			capturedInitInfo?.contentOptions.localResourceRoots?.map(root => root.toString()),
		).toEqual([baseUri.toString()]);
		expect(capturedHtml).toBeDefined();
		expect(capturedHtml).toContain(`<base href="${asWebviewUri(baseUri).toString(true)}/">`);
	});

	describe('fill viewport', () => {
		const createService = () => {
			const htmls: string[] = [];
			const webviewService = stubInterface<IWebviewService>({
				createWebviewOverlay: () => stubInterface<IOverlayWebview>({
					setHtml(html: string) { htmls.push(html); },
				}),
			});
			const renderer = stubInterface<INotebookRendererInfo>({
				id: 'renderer',
				extensionId: new ExtensionIdentifier('renderer.ext'),
				entrypoint: { path: URI.file('/renderer/index.js'), extends: undefined },
				messaging: RendererMessagingSpec.Never,
			});
			const service = new PositronNotebookOutputWebviewService(
				webviewService,
				stubInterface<INotebookService>({
					getPreferredRenderer: () => renderer,
					getMimeTypeInfo: () => [{ mimeType: 'text/html', rendererId: 'renderer', isTrusted: true }],
					getRendererInfo: () => renderer,
					getRenderers: () => [],
				}),
				stubInterface<IWorkspaceTrustManagementService>({ isWorkspaceTrusted: () => true }),
				stubInterface<INotebookRendererMessagingService>({ getScoped: () => stubInterface({}) }),
				stubInterface<ILogService>({}),
				stubInterface<IInstantiationService>({
					createInstance: (() => ({ dispose() { } })) as IInstantiationService['createInstance'],
				}),
			);
			return { service, htmls };
		};

		const output = stubInterface<ILanguageRuntimeMessageWebOutput>({ id: 'output-1', data: { 'text/html': '' }, metadata: {}, resource_roots: [] });
		const create = {
			single: (service: PositronNotebookOutputWebviewService, fillViewport?: boolean) => service.createNotebookOutputWebview({
				id: 'output-1',
				runtime: stubInterface<ILanguageRuntimeSession>({ sessionId: 'session-1' }),
				output,
				fillViewport,
			}),
			multi: (service: PositronNotebookOutputWebviewService, fillViewport?: boolean) => service.createMultiMessageWebview({
				runtimeId: 'session-1',
				preReqMessages: [],
				displayMessage: output,
				fillViewport,
			}),
		};

		it.each([
			{ entry: 'single', fillViewport: true, expected: true },
			{ entry: 'single', fillViewport: undefined, expected: false },
			{ entry: 'multi', fillViewport: true, expected: true },
		] as const)('$entry: fillViewport=$fillViewport adds the fill CSS: $expected', async ({ entry, fillViewport, expected }) => {
			const { service, htmls } = createService();
			await create[entry](service, fillViewport);

			expect(htmls).toHaveLength(1);
			expect(htmls[0].includes(FILL_VIEWPORT_CSS)).toBe(expected);
		});
	});

	describe('render messages', () => {
		it('draws prerequisite outputs before the display output, each with its own renderer', async () => {
			const rendererFor = (mimeType: string) => mimeType === 'application/javascript' ? 'js-renderer' : 'vega-renderer';
			const renderer = (id: string) => stubInterface<INotebookRendererInfo>({
				id,
				extensionId: new ExtensionIdentifier(`${id}.ext`),
				entrypoint: { path: URI.file(`/${id}/index.js`), extends: undefined },
				messaging: RendererMessagingSpec.Never,
			});
			let getRenderMessages: (() => readonly IPositronRenderMessage[]) | undefined;
			const service = new PositronNotebookOutputWebviewService(
				stubInterface<IWebviewService>({
					createWebviewOverlay: () => stubInterface<IOverlayWebview>({ setHtml() { } }),
				}),
				stubInterface<INotebookService>({
					getMimeTypeInfo: (_viewType, _kernel, mimeTypes) =>
						mimeTypes.map(mimeType => ({ mimeType, rendererId: rendererFor(mimeType), isTrusted: true })),
					getRendererInfo: renderer,
					getRenderers: () => [],
				}),
				stubInterface<IWorkspaceTrustManagementService>({ isWorkspaceTrusted: () => true }),
				stubInterface<INotebookRendererMessagingService>({ getScoped: () => stubInterface({}) }),
				stubInterface<ILogService>({}),
				stubInterface<IInstantiationService>({
					createInstance: ((_ctor: unknown, options: { getRenderMessages?: () => readonly IPositronRenderMessage[] }) => {
						getRenderMessages = options.getRenderMessages;
						return { dispose() { } };
					}) as IInstantiationService['createInstance'],
				}),
			);

			await service.createMultiMessageWebview({
				runtimeId: 'session-1',
				preReqMessages: [stubInterface<ILanguageRuntimeMessageWebOutput>({
					id: 'library', data: { 'application/javascript': 'loadLibrary()' }, metadata: {}, resource_roots: [],
				})],
				displayMessage: stubInterface<ILanguageRuntimeMessageWebOutput>({
					id: 'chart', data: { 'application/vnd.vegalite.v5+json': { mark: 'bar' } }, metadata: {}, resource_roots: [],
				}),
			});

			const decoder = new TextDecoder();
			expect(getRenderMessages?.().map(m => ({
				outputId: m.outputId,
				elementId: m.elementId,
				rendererId: m.rendererId,
				mimeType: m.mimeType,
				value: decoder.decode(m.valueBytes),
			}))).toMatchInlineSnapshot(`
				[
				  {
				    "elementId": "positron-container-0",
				    "mimeType": "application/javascript",
				    "outputId": "library",
				    "rendererId": "js-renderer",
				    "value": "loadLibrary()",
				  },
				  {
				    "elementId": "positron-container-1",
				    "mimeType": "application/vnd.vegalite.v5+json",
				    "outputId": "chart",
				    "rendererId": "vega-renderer",
				    "value": "{"mark":"bar"}",
				  },
				]
			`);
		});
	});
});
