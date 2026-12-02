/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './objectExplorerSearchWidget.css';

// React.
import { KeyboardEvent, useEffect, useRef, useState } from 'react';

// Other dependencies.
import { localize } from '../../../../nls.js';
import { getWindow } from '../../../../base/browser/dom.js';
import { combinedDisposable } from '../../../../base/common/lifecycle.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ActionBarFilter, ActionBarFilterHandle } from '../../../../platform/positronActionBar/browser/components/actionBarFilter.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IPositronObjectExplorerInstance } from '../../../services/positronObjectExplorer/browser/interfaces/positronObjectExplorerInstance.js';
import { PositronObjectExplorerUri } from '../../../services/positronObjectExplorer/common/positronObjectExplorerUri.js';
import { IPositronObjectExplorerService } from '../../../services/positronObjectExplorer/browser/interfaces/positronObjectExplorerService.js';

/**
 * The narrowest the search box shows its full placeholder at, in pixels.
 */
const FULL_PLACEHOLDER_WIDTH = 160;

/**
 * Gets the object explorer instance shown by the active editor, if any.
 */
function activeInstance(
	editorService: IEditorService,
	objectExplorerService: IPositronObjectExplorerService
): IPositronObjectExplorerInstance | undefined {
	const resource = editorService.activeEditor?.resource;
	const identifier = resource && PositronObjectExplorerUri.parse(resource);
	return identifier ? objectExplorerService.getInstance(identifier) : undefined;
}

/**
 * ObjectExplorerSearchWidget component. The search box in the action bar of the active object
 * explorer editor.
 */
export function ObjectExplorerSearchWidget({ accessor }: { readonly accessor: ServicesAccessor }) {
	const editorService = accessor.get(IEditorService);
	const objectExplorerService = accessor.get(IPositronObjectExplorerService);
	const [instance, setInstance] = useState(() => activeInstance(editorService, objectExplorerService));

	useEffect(() => {
		const disposable = editorService.onDidActiveEditorChange(() =>
			setInstance(activeInstance(editorService, objectExplorerService)));
		return () => disposable.dispose();
	}, [editorService, objectExplorerService]);

	// Each instance has its own search text, so the box is recreated when the instance changes.
	return instance ? <ObjectExplorerSearchBox key={instance.client.identifier} instance={instance} /> : null;
}

/**
 * ObjectExplorerSearchBox component. Searches one object explorer instance.
 */
export function ObjectExplorerSearchBox({ instance }: { readonly instance: IPositronObjectExplorerInstance }) {
	const ref = useRef<HTMLDivElement>(null);
	const filterRef = useRef<ActionBarFilterHandle>(null);
	const [narrow, setNarrow] = useState(false);

	// A narrow box shortens its placeholder rather than cut it off.
	useEffect(() => {
		const element = ref.current!;
		const observer = new (getWindow(element).ResizeObserver)(entries =>
			setNarrow(entries[0].contentRect.width < FULL_PLACEHOLDER_WIDTH));
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		const disposable = combinedDisposable(
			instance.onDidRequestSearchFocus(() => filterRef.current?.focus()),
			// The search can be cleared from outside the box.
			instance.onDidChangeSearch(() => {
				if (!instance.searchText) {
					filterRef.current?.setFilterText('');
				}
			})
		);
		return () => disposable.dispose();
	}, [instance]);

	// Escape clears the search and returns to the tree.
	const keyDownHandler = (e: KeyboardEvent<HTMLDivElement>) => {
		if (e.key !== 'Escape') {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		instance.clearSearch();
	};

	const label = localize('positron.objectExplorer.searchPlaceholder', "Search names and values");
	return (
		<div ref={ref} className='object-explorer-search' data-testid='object-explorer-search' onKeyDownCapture={keyDownHandler}>
			<ActionBarFilter
				ref={filterRef}
				ariaLabel={label}
				initialFilterText={instance.searchText}
				placeholder={narrow ? localize('positron.objectExplorer.searchPlaceholderShort', "Search") : label}
				width='100%'
				onFilterTextChanged={text => instance.setSearchText(text)}
			/>
		</div>
	);
}
