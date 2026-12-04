/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2022-2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// CSS.
import './contentArea.css';
import '../../../../../base/browser/ui/positronComponents/positronScrollbar.css';

// React.
import { PropsWithChildren } from 'react';

/**
 * ContentArea component.
 */
export const ContentArea = (props: PropsWithChildren) => {
	// Render.
	return (
		<div className='content-area positron-scrollbar'>
			{props.children}
		</div>
	);
};
