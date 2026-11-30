/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './historySuggestion.css';

// Other dependencies.
import { localize } from '../../../../../nls.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { EditorOption } from '../../../../../editor/common/config/editorOptions.js';
import { applyFontInfo } from '../../../../../editor/browser/config/domFontInfo.js';

/**
 * HistorySuggestionProps interface.
 */
interface HistorySuggestionProps {
	/** The console input editor. */
	readonly editor: ICodeEditor;
	/** The element the suggestion is positioned in; it must be positioned. */
	readonly container: HTMLElement;
	/** The element whose visible area bounds how many lines are shown. */
	readonly viewport: HTMLElement | null;
	/** The text that completes the input. */
	readonly suggestion: string;
}

/**
 * Shows a suggestion from input history as ghost text after the cursor. The
 * suggestion floats over the console rather than taking up space, so showing
 * it never scrolls the console; lines that would fall below the visible area
 * are summarized with a line count instead.
 */
export const HistorySuggestion = ({ editor, container, viewport, suggestion }: HistorySuggestionProps) => {
	const model = editor.getModel();
	const editorNode = editor.getDomNode();
	if (!model || !editorNode) {
		return null;
	}
	const cursor = editor.getScrolledVisiblePosition(model.getFullModelRange().getEndPosition());
	if (!cursor) {
		return null;
	}

	const layoutInfo = editor.getLayoutInfo();
	const lineHeight = editor.getOption(EditorOption.lineHeight);
	const editorRect = editorNode.getBoundingClientRect();
	const containerRect = container.getBoundingClientRect();
	const cursorBottom = editorRect.top + cursor.top + lineHeight;
	const room = viewport ? viewport.getBoundingClientRect().bottom - cursorBottom : 0;

	const lines = suggestion.split('\n');
	const shownCount = 1 + Math.min(lines.length - 1, Math.max(0, Math.floor(room / lineHeight)));
	const hiddenCount = lines.length - shownCount;

	return (
		<div
			ref={element => {
				if (element) {
					applyFontInfo(element, editor.getOption(EditorOption.fontInfo));
				}
			}}
			aria-hidden='true'
			className='console-history-suggestion'
			data-testid='console-history-suggestion'
			style={{
				top: editorRect.top - containerRect.top + cursor.top,
				left: editorRect.left - containerRect.left,
				width: layoutInfo.contentLeft + layoutInfo.contentWidth,
				tabSize: model.getOptions().tabSize,
			}}
		>
			{lines.slice(0, shownCount).map((line, index) =>
				<div
					key={index}
					className='line'
					style={{ height: lineHeight, paddingLeft: index === 0 ? cursor.left : layoutInfo.contentLeft }}
				>
					<span className='text'>{line}</span>
					{index === shownCount - 1 && hiddenCount > 0 &&
						<span className='line-count'>
							{hiddenCount === 1 ?
								localize('positron.console.historySuggestion.oneMoreLine', "+1 line") :
								localize('positron.console.historySuggestion.moreLines', "+{0} lines", hiddenCount)}
						</span>
					}
				</div>
			)}
		</div>
	);
};
