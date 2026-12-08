/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// React.
import { forwardRef, RefObject, useEffect, useImperativeHandle, useRef, useState } from 'react';

// VS Code utilities.
import { Delayer } from '../../../../../../base/common/async.js';
import { isCancellationError, onUnexpectedError } from '../../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';

// Other dependencies.
import { IReplaceInputOptions, ReplaceInput } from '../../../../../../base/browser/ui/findinput/replaceInput.js';
import { IKeyboardEvent } from '../../../../../../base/browser/keyboardEvent.js';
import { ContextScopedReplaceInput } from '../../../../../../platform/history/browser/contextScopedHistoryWidget.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';

export interface PositronReplaceInputHandle {
	focus(): void;
	select(): void;
	focusOnPreserveCase(): void;
}

export interface PositronReplaceInputProps {
	readonly value?: string;
	readonly preserveCase?: boolean;
	readonly onKeyDown?: (e: IKeyboardEvent) => void;
	readonly onPreserveCaseKeyDown?: (e: IKeyboardEvent) => void;
	readonly onValueChange: (value: string) => void;
	readonly onPreserveCaseChange: (value: boolean) => void;
	readonly onFocus?: () => void;
	readonly onBlur?: () => void;
	readonly replaceInputOptions: IReplaceInputOptions;
	readonly contextKeyService: IContextKeyService;
	readonly contextViewService: IContextViewService;
}

export const PositronReplaceInput = forwardRef<PositronReplaceInputHandle, PositronReplaceInputProps>((props, ref) => {
	const containerRef = useRef<HTMLDivElement>(null);
	const replaceInput = useReplaceInput(containerRef, props);
	const { value, preserveCase = false } = props;

	useImperativeHandle(ref, () => ({
		focus() { replaceInput?.focus(); },
		select() { replaceInput?.select(); },
		focusOnPreserveCase() { replaceInput?.focusOnPreserve(); },
	}), [replaceInput]);

	// Connect scalar props to replace input
	useEffect(() => {
		const newValue = value || '';
		if (replaceInput && replaceInput.getValue() !== newValue) {
			replaceInput.setValue(newValue);
		}
	}, [replaceInput, value]);
	useEffect(() => replaceInput?.setPreserveCase(preserveCase), [replaceInput, preserveCase]);

	return <div ref={containerRef} className='replace-input-container' />;
});

/**
 * Creates the ReplaceInput widget once on mount and subscribes to all of its events in the
 * same step, so the widget never accepts input before something is listening. Handlers read
 * the latest props through a ref, so prop changes do not resubscribe.
 */
function useReplaceInput(
	containerRef: RefObject<HTMLElement | null>,
	props: PositronReplaceInputProps,
): ReplaceInput | null {
	const [replaceInput, setReplaceInput] = useState<ReplaceInput | null>(null);

	const propsRef = useRef(props);
	propsRef.current = props;

	const { contextKeyService, contextViewService } = props;

	useEffect(() => {
		if (!containerRef.current) {
			return;
		}

		const disposables = new DisposableStore();
		const input = disposables.add(new ContextScopedReplaceInput(
			containerRef.current,
			contextViewService,
			propsRef.current.replaceInputOptions,
			contextKeyService,
			true, // showReplaceOptions (preserve case toggle)
		));

		/** Delayer/throttler for history updates (500ms like SimpleFindWidget) */
		const historyDelayer = disposables.add(new Delayer<void>(500));
		// Disposing the delayer cancels a pending update, which is expected on unmount
		const updateHistory = () => historyDelayer.trigger(() => input.inputBox.addToHistory()).catch(err => {
			if (!isCancellationError(err)) {
				onUnexpectedError(err);
			}
		});

		disposables.add(input.onKeyDown(e => propsRef.current.onKeyDown?.(e)));
		disposables.add(input.onPreserveCaseKeyDown(e => propsRef.current.onPreserveCaseKeyDown?.(e)));
		disposables.add(input.inputBox.onDidFocus(() => propsRef.current.onFocus?.()));
		disposables.add(input.inputBox.onDidBlur(() => propsRef.current.onBlur?.()));
		disposables.add(input.onDidOptionChange(() => {
			propsRef.current.onPreserveCaseChange(input.getPreserveCase());
			updateHistory();
		}));
		disposables.add(input.onInput(() => {
			propsRef.current.onValueChange(input.getValue());
			updateHistory();
		}));

		// Set the initial value immediately to avoid a flicker waiting for the value effect
		if (propsRef.current.value !== undefined) {
			input.setValue(propsRef.current.value);
		}

		setReplaceInput(input);

		return () => disposables.dispose();
	}, [containerRef, contextKeyService, contextViewService]);

	return replaceInput;
}
