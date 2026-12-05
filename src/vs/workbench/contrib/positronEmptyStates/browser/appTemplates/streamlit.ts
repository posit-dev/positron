/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/** A starter Streamlit app. */
export const STREAMLIT_APP_TEMPLATE = [
	'import streamlit as st',
	'',
	'st.title("Hello Streamlit")',
	'n = st.slider("N", min_value=1, max_value=100, value=20)',
	'st.write(f"n * 2 is {n * 2}")',
	'',
].join('\n');
