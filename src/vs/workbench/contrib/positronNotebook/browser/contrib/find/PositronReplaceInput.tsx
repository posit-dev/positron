/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// React.
import { forwardRef, RefObject, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';

// VS Code utilities.
import { Delayer } from '../../../../../../base/common/async.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';

// Other dependencies.
import { IReplaceInputOptions, ReplaceInput } from '../../../../../../base/browser/ui/findinput/replaceInput.js';
import { IKeyboardEvent } from '../../../../../../base/browser/keyboardEvent.js';
import { ContextScopedReplaceInput } from '../../../../../../platform/history/browser/contextScopedHistoryWidget.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { useDisposableEffect } from '../../useDisposableEffect.js';
import { useDelayer } from './useDelayer.js';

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
	const replaceInput = useReplaceInput({ containerRef, ...props });

	useImperativeHandle(ref, () => ({
		focus() { replaceInput?.focus(); },
		select() { replaceInput?.select(); },
		focusOnPreserveCase() { replaceInput?.focusOnPreserve(); },
	}), [replaceInput]);

	return <div ref={containerRef} className='replace-input-container'>
		{replaceInput && <ReplaceInputEffects replaceInput={replaceInput} {...props} />}
	</div>;
});

/**
 * Internal component that wires up effects between the ReplaceInput widget and React props.
 * Rendered conditionally so that hooks only run when the widget is available, avoiding
 * null guards in every effect.
 */
const ReplaceInputEffects = ({
	replaceInput,
	value,
	preserveCase = false,
	onKeyDown,
	onPreserveCaseKeyDown,
	onPreserveCaseChange,
	onFocus,
	onBlur,
}: { replaceInput: ReplaceInput } & PositronReplaceInputProps) => {
	/** Delayer/throttler for history updates (500ms like SimpleFindWidget) */
	const delayer = useDelayer(() => new Delayer<void>(500));

	/** Add the current replace input value to the history (no delay) */
	const updateHistory = useCallback(() => {
		replaceInput.inputBox.addToHistory();
	}, [replaceInput.inputBox]);

	// Connect replace input events to component callbacks
	useDisposableEffect(() => onKeyDown && replaceInput.onKeyDown((e) => onKeyDown(e)), [replaceInput, onKeyDown]);
	useDisposableEffect(() => onFocus && replaceInput.inputBox.onDidFocus(() => onFocus()), [replaceInput.inputBox, onFocus]);
	useDisposableEffect(() => onBlur && replaceInput.inputBox.onDidBlur(() => onBlur()), [replaceInput.inputBox, onBlur]);
	useDisposableEffect(() => onPreserveCaseKeyDown && replaceInput.onPreserveCaseKeyDown((e) => onPreserveCaseKeyDown(e)), [replaceInput, onPreserveCaseKeyDown]);

	// Handle option change (preserve case toggle)
	useDisposableEffect(() => replaceInput.onDidOptionChange(() => {
		onPreserveCaseChange(replaceInput.getPreserveCase());
		delayer.trigger(updateHistory);
	}), [replaceInput, onPreserveCaseChange, delayer, updateHistory]);

	// Trigger delayed history update on input
	useDisposableEffect(() => replaceInput.onInput(() => {
		delayer.trigger(updateHistory);
	}), [replaceInput, delayer, updateHistory]);

	// Connect scalar props to replace input
	useEffect(() => {
		const newValue = value || '';
		if (replaceInput.getValue() !== newValue) {
			replaceInput.setValue(newValue);
		}
	}, [replaceInput, value]);
	useEffect(() => replaceInput.setPreserveCase(preserveCase), [replaceInput, preserveCase]);

	return null;
};

function useReplaceInput({
	containerRef,
	replaceInputOptions,
	contextViewService,
	contextKeyService,
	value,
	onValueChange,
}: {
	containerRef: RefObject<HTMLElement | null>;
	replaceInputOptions: IReplaceInputOptions;
	contextViewService: IContextViewService;
	contextKeyService: IContextKeyService;
	value?: string;
	onValueChange: (value: string) => void;
}): ReplaceInput | null {
	const [replaceInput, setReplaceInput] = useState<ReplaceInput | null>(null);

	// Capture initial options to avoid recreating ReplaceInput on prop changes
	const initialOptionsRef = useRef(replaceInputOptions);
	const initialValueRef = useRef(value);
	const onValueChangeRef = useRef(onValueChange);
	onValueChangeRef.current = onValueChange;

	// Initialize ReplaceInput widget once on mount
	useEffect(() => {
		if (!containerRef.current) {
			return;
		}

		const disposables = new DisposableStore();
		const input = disposables.add(new ContextScopedReplaceInput(
			containerRef.current,
			contextViewService,
			initialOptionsRef.current,
			contextKeyService,
			true, // showReplaceOptions (preserve case toggle)
		));

		// Subscribe before the next render, or text typed until then is lost
		disposables.add(input.onInput(() => onValueChangeRef.current(input.getValue())));

		// Set the initial value immediately to avoid a flicker waiting for the value effect
		if (initialValueRef.current !== undefined) {
			input.setValue(initialValueRef.current);
		}

		setReplaceInput(input);

		return () => disposables.dispose();
	}, [containerRef, contextKeyService, contextViewService]);

	return replaceInput;
}
