/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getWindow } from '../../../../base/browser/dom.js';
import { isAuxiliaryWindow } from '../../../../base/browser/window.js';
import { Delayer } from '../../../../base/common/async.js';
// --- Start Positron ---
// VSBuffer is used by the captureContentsAsPng() method below.
import { VSBuffer } from '../../../../base/common/buffer.js';
// --- End Positron ---
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Schemas } from '../../../../base/common/network.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
// --- Start Positron ---
import { IFileService } from '../../../../platform/files/common/files.js';
// --- End Positron ---
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IRemoteAuthorityResolverService } from '../../../../platform/remote/common/remoteAuthorityResolver.js';
import { ITunnelService } from '../../../../platform/tunnel/common/tunnel.js';
import { FindInFrameOptions, IWebviewManagerService, WebviewWebContentsId, WebviewWindowId } from '../../../../platform/webview/common/webviewManagerService.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IRemoteAgentService } from '../../../services/remote/common/remoteAgentService.js';
import { WebviewThemeDataProvider } from '../browser/themeing.js';
import { WebviewInitInfo } from '../browser/webview.js';
import { WebviewElement } from '../browser/webviewElement.js';
import { WindowIgnoreMenuShortcutsManager } from './windowIgnoreMenuShortcutsManager.js';

// --- Start Positron ---
// eslint-disable-next-line no-duplicate-imports
import { WebviewFrameId } from '../../../../platform/webview/common/webviewManagerService.js';
// --- End Positron ---

/**
 * Webview backed by an iframe but that uses Electron APIs to power the webview.
 */
export class ElectronWebviewElement extends WebviewElement {

	private readonly _webviewKeyboardHandler: WindowIgnoreMenuShortcutsManager;

	private _findStarted: boolean = false;
	private _findSelectionRetained: boolean = false;
	private _cachedHtmlContent: string | undefined;

	private readonly _webviewMainService: IWebviewManagerService;
	private readonly _iframeDelayer = this._register(new Delayer<void>(200));

	protected override get platform() { return 'electron'; }

	constructor(
		initInfo: WebviewInitInfo,
		webviewThemeDataProvider: WebviewThemeDataProvider,
		@IContextMenuService contextMenuService: IContextMenuService,
		@ITunnelService tunnelService: ITunnelService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IRemoteAuthorityResolverService remoteAuthorityResolverService: IRemoteAuthorityResolverService,
		@ILogService logService: ILogService,
		@IConfigurationService configurationService: IConfigurationService,
		@IMainProcessService mainProcessService: IMainProcessService,
		@INotificationService notificationService: INotificationService,
		@INativeHostService private readonly _nativeHostService: INativeHostService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IAccessibilityService accessibilityService: IAccessibilityService,
		@IRemoteAgentService remoteAgentService: IRemoteAgentService,
		// --- Start Positron ---
		// Pass IFileService through to the base WebviewElement constructor (Positron-added).
		@IFileService fileService: IFileService,
		// --- End Positron ---
	) {
		super(initInfo, webviewThemeDataProvider,
			configurationService, contextMenuService, notificationService, environmentService,
			logService, remoteAuthorityResolverService, tunnelService, accessibilityService, instantiationService, remoteAgentService,
			// --- Start Positron ---
			fileService
			// --- End Positron ---
		);

		// --- Start Positron ---
		// this._webviewKeyboardHandler = new WindowIgnoreMenuShortcutsManager(configurationService, mainProcessService, _nativeHostService);
		this._webviewKeyboardHandler = new WindowIgnoreMenuShortcutsManager(this.id, configurationService, mainProcessService, _nativeHostService);
		// --- End Positron ---

		this._webviewMainService = ProxyChannel.toService<IWebviewManagerService>(mainProcessService.getChannel('webview'));

		if (initInfo.options.enableFindWidget) {
			this._register(this.onDidHtmlChange((newContent) => {
				if ((this._findStarted || this._findSelectionRetained) && this._cachedHtmlContent !== newContent) {
					this.stopFind(false);
					this._cachedHtmlContent = newContent;
				}
			}));

			this._register(this._webviewMainService.onFoundInFrame((result) => {
				this._hasFindResult.fire(result.matches > 0);
			}));
		}

		// --- Start Positron ---
		this._register(this._webviewMainService.onFrameNavigation((evt) => {
			this._onFrameNavigated.fire(evt);
		}));
		// --- End Positron ---
	}

	override dispose(): void {
		this.stopFind(false);

		// Make sure keyboard handler knows it closed (#71800)
		this._webviewKeyboardHandler.didBlur();

		super.dispose();
	}

	protected override webviewContentEndpoint(iframeId: string): string {
		return `${Schemas.vscodeWebview}://${iframeId}`;
	}

	private get findTarget(): WebviewWebContentsId | WebviewWindowId {
		const targetWindow = getWindow(this.element);
		return isAuxiliaryWindow(targetWindow)
			? { webContentsId: targetWindow.vscodeWindowId }
			: { windowId: this._nativeHostService.windowId };
	}

	/**
	 * Webviews expose a stateful find API.
	 * Successive calls to find will move forward or backward through onFindResults
	 * depending on the supplied options.
	 *
	 * @param value The string to search for. Empty strings are ignored.
	 */
	public override find(value: string, previous: boolean): void {
		if (!this.element) {
			return;
		}

		if (!this._findStarted) {
			this.updateFind(value);
		} else {
			// continuing the find, so set findNext to false
			const options: FindInFrameOptions = { forward: !previous, findNext: false, matchCase: false };
			this._webviewMainService.findInFrame(this.findTarget, this.id, value, options).catch(onUnexpectedError);
		}
	}

	public override updateFind(value: string) {
		if (!value || !this.element) {
			return;
		}

		// FindNext must be true for a first request
		const options: FindInFrameOptions = {
			forward: true,
			findNext: true,
			matchCase: false
		};

		this._iframeDelayer.trigger(() => {
			this._findStarted = true;
			return this._webviewMainService.findInFrame(this.findTarget, this.id, value, options);
		}).catch(onUnexpectedError);
	}

	public override stopFind(keepSelection?: boolean): void {
		if (!this.element) {
			return;
		}
		this._iframeDelayer.cancel();
		if (this._findStarted || (this._findSelectionRetained && !keepSelection)) {
			this._webviewMainService.stopFindInFrame(this.findTarget, this.id, {
				keepSelection
			}).catch(onUnexpectedError);
			this._findSelectionRetained = !!keepSelection;
		}
		this._findStarted = false;
		this._onDidStopFind.fire();
	}

	// --- Start Positron ---
	/**
	 * Captures the contents of the webview as a PNG.
	 *
	 * @returns A VSBuffer containing a PNG encoded image.
	 */
	public override captureContentsAsPng(): Promise<VSBuffer | undefined> {
		if (!this.element) {
			return Promise.resolve(undefined);
		}

		// Get the bounding box of the webview element so we can scope the capture
		// to the webview's viewport.
		const bounding = this.element.getBoundingClientRect();

		// The bounds are in the coordinates of the webview's own window, which
		// may be an auxiliary window such as the Plots Gallery.
		return this._webviewMainService.captureContentsAsPng(this.findTarget, bounding);
	}

	public override trackFrameNavigation(): Promise<void> {
		return this._webviewMainService.trackFrameNavigation({ windowId: this._nativeHostService.windowId });
	}

	public override executeJavaScript(frameId: WebviewFrameId, code: string): Promise<any> {
		return this._webviewMainService.executeJavaScript(frameId, code);
	}

	public override getFrameUrl(frameId: WebviewFrameId): Promise<string | undefined> {
		return this._webviewMainService.getFrameUrl(frameId);
	}

	public override getHostFrameId(): Promise<WebviewFrameId | undefined> {
		return this._webviewMainService.getWebviewHostFrameId(this.id);
	}
	// --- End Positron ---

	protected override handleFocusChange(isFocused: boolean): void {
		super.handleFocusChange(isFocused);
		if (isFocused) {
			this._webviewKeyboardHandler.didFocus();
		} else {
			this._webviewKeyboardHandler.didBlur();
		}
	}
}
