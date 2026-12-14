/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './runtimeSuspendProgress.css';

// React.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

// Other dependencies.
import * as DOM from '../../../../../base/browser/dom.js';
import { useEventState } from '../../../../../base/browser/ui/react/useEventState.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { RuntimeState } from '../../../../services/languageRuntime/common/languageRuntimeService.js';
import type { ILanguageRuntimeSession } from '../../../../services/runtimeSession/common/runtimeSessionService.js';
import { describeSuspendProgress, ISuspendProgressDisplay } from '../../../../services/runtimeSession/common/runtimeSuspendProgress.js';

/**
 * Returns the progress of a session's suspend or resume, or undefined when it
 * is doing neither.
 */
export function useSuspendProgress(session: ILanguageRuntimeSession | undefined): ISuspendProgressDisplay | undefined {
	const state = useEventState(session?.onDidChangeRuntimeState, () => session?.getRuntimeState());

	// Read the progress from the session, which clears it when a suspend or
	// restore ends; its events only trigger a render.
	const [, setRenders] = useState(0);
	useEffect(() => {
		const disposables = new DisposableStore();
		const render = () => setRenders(n => n + 1);
		if (session?.onDidChangeSuspendProgress) {
			disposables.add(session.onDidChangeSuspendProgress(render));
		}
		if (session?.onDidChangeRestoreProgress) {
			disposables.add(session.onDidChangeRestoreProgress(render));
		}
		return () => disposables.dispose();
	}, [session]);

	// A resume starts the session from Suspended; it is resuming until it is
	// ready, after which the restore progress (if any) takes over.
	const [resuming, setResuming] = useState(false);
	const previousState = useRef(state);
	useEffect(() => {
		if (previousState.current === RuntimeState.Suspended && state === RuntimeState.Starting) {
			setResuming(true);
		} else if (state !== RuntimeState.Starting) {
			setResuming(false);
		}
		previousState.current = state;
	}, [state]);

	return describeSuspendProgress(state, resuming, session?.suspendProgress, session?.restoreProgress);
}

interface RuntimeSuspendProgressProps {
	/** The session to show the progress of. */
	readonly session: ILanguageRuntimeSession | undefined;
	/** The element the popup appears below. */
	readonly anchor: React.RefObject<HTMLElement | null>;
}

/**
 * A small popup below an anchor, centered in the anchor's editor group, that
 * shows the progress of a session's suspend or resume. It renders with fixed
 * positioning so that it is not clipped by the action bar that holds the anchor.
 */
export function RuntimeSuspendProgress({ session, anchor }: RuntimeSuspendProgressProps) {
	const progress = useSuspendProgress(session);
	const visible = progress !== undefined;
	const [position, setPosition] = useState<{ top: number; left: number }>();

	useLayoutEffect(() => {
		const element = anchor.current;
		if (!visible || !element) {
			return;
		}
		const targetWindow = DOM.getWindow(element);
		const update = () => {
			const rect = element.getBoundingClientRect();
			const editor = element.closest('.editor-group-container')?.getBoundingClientRect();
			const center = editor ? editor.left + editor.width / 2 : targetWindow.innerWidth / 2;
			setPosition({ top: rect.bottom + 4, left: center });
		};
		update();
		const listener = DOM.addDisposableListener(targetWindow, DOM.EventType.RESIZE, update);
		return () => listener.dispose();
	}, [anchor, visible]);

	if (!progress || !position) {
		return null;
	}

	const percent = Math.round(Math.min(Math.max(progress.fraction, 0), 1) * 100);
	return (
		<div className='runtime-suspend-progress' style={{ top: position.top, left: position.left }}>
			<div className='label'>{progress.label}</div>
			<div
				aria-label={progress.label}
				aria-valuemax={100}
				aria-valuemin={0}
				aria-valuenow={percent}
				className='bar'
				role='progressbar'
			>
				<div className='fill' style={{ width: `${percent}%` }} />
			</div>
		</div>
	);
}
