/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2025-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// React.
import { forwardRef, RefObject, useEffect, useImperativeHandle, useRef, useState } from 'react';

// VS Code utilities.
import { Delayer } from '../../../../../../base/common/async.js';
import { isCancellationError, onUnexpectedError } from '../../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';

// Other dependencies.
import { FindInput, IFindInputOptions } from '../../../../../../base/browser/ui/findinput/findInput.js';
import { IKeyboardEvent } from '../../../../../../base/browser/keyboardEvent.js';
import { ContextScopedFindInput } from '../../../../../../platform/history/browser/contextScopedHistoryWidget.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';

export interface PositronFindInputHandle {
	focus(): void;
	select(): void;
	focusOnCaseSensitive(): void;
}

export interface PositronFindInputProps {
	readonly value?: string;
	readonly matchCase?: boolean;
	readonly matchWholeWord?: boolean;
	readonly useRegex?: boolean;
	readonly onKeyDown?: (e: IKeyboardEvent) => void;
	readonly onCaseSensitiveKeyDown?: (e: IKeyboardEvent) => void;
	readonly onRegexKeyDown?: (e: IKeyboardEvent) => void;
	readonly onValueChange: (value: string) => void;
	readonly onMatchCaseChange: (value: boolean) => void;
	readonly onMatchWholeWordChange: (value: boolean) => void;
	readonly onUseRegexChange: (value: boolean) => void;
	readonly onFocus?: () => void;
	readonly onBlur?: () => void;
	readonly findInputOptions: IFindInputOptions;
	readonly contextKeyService: IContextKeyService;
	readonly contextViewService: IContextViewService;
}

export const PositronFindInput = forwardRef<PositronFindInputHandle, PositronFindInputProps>((props, ref) => {
	const containerRef = useRef<HTMLDivElement>(null);
	const findInput = useFindInput(containerRef, props);
	const { value, matchCase = false, matchWholeWord = false, useRegex = false } = props;

	useImperativeHandle(ref, () => ({
		focus() { findInput?.focus(); },
		select() { findInput?.select(); },
		focusOnCaseSensitive() { findInput?.focusOnCaseSensitive(); },
	}), [findInput]);

	// Connect scalar props to find input
	useEffect(() => {
		const newValue = value || '';
		if (findInput && findInput.getValue() !== newValue) {
			findInput.setValue(newValue);
		}
	}, [findInput, value]);
	useEffect(() => findInput?.setCaseSensitive(matchCase), [findInput, matchCase]);
	useEffect(() => findInput?.setWholeWords(matchWholeWord), [findInput, matchWholeWord]);
	useEffect(() => findInput?.setRegex(useRegex), [findInput, useRegex]);

	return <div ref={containerRef} className='find-input-container' />;
});

/**
 * Creates the FindInput widget once on mount and subscribes to all of its events in the
 * same step, so the widget never accepts input before something is listening. Handlers read
 * the latest props through a ref, so prop changes do not resubscribe.
 */
function useFindInput(
	containerRef: RefObject<HTMLElement | null>,
	props: PositronFindInputProps,
): FindInput | null {
	const [findInput, setFindInput] = useState<FindInput | null>(null);

	const propsRef = useRef(props);
	propsRef.current = props;

	const { contextKeyService, contextViewService } = props;

	useEffect(() => {
		if (!containerRef.current) {
			return;
		}

		const disposables = new DisposableStore();
		const input = disposables.add(new ContextScopedFindInput(
			containerRef.current,
			contextViewService,
			propsRef.current.findInputOptions,
			contextKeyService,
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
		disposables.add(input.onCaseSensitiveKeyDown(e => propsRef.current.onCaseSensitiveKeyDown?.(e)));
		disposables.add(input.onRegexKeyDown(e => propsRef.current.onRegexKeyDown?.(e)));
		disposables.add(input.inputBox.onDidFocus(() => propsRef.current.onFocus?.()));
		disposables.add(input.inputBox.onDidBlur(() => propsRef.current.onBlur?.()));
		disposables.add(input.onDidOptionChange(() => {
			propsRef.current.onMatchCaseChange(input.getCaseSensitive());
			propsRef.current.onMatchWholeWordChange(input.getWholeWords());
			propsRef.current.onUseRegexChange(input.getRegex());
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

		// Auto-focus on creation. The React tree is lazily mounted on first
		// show(), so creation always coincides with the widget becoming visible.
		// Re-shows are handled by the instance calling the widget handle directly.
		input.focus();
		input.select();

		setFindInput(input);

		return () => disposables.dispose();
	}, [containerRef, contextKeyService, contextViewService]);

	return findInput;
}
