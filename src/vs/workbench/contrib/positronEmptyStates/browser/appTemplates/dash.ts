/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/** A starter Dash app. */
export const DASH_APP_TEMPLATE = [
	'from dash import Dash, Input, Output, dcc, html',
	'',
	'app = Dash(__name__)',
	'',
	'app.layout = html.Div([',
	'    html.H2("Hello Dash"),',
	'    dcc.Slider(1, 100, value=20, id="n"),',
	'    html.Pre(id="txt"),',
	'])',
	'',
	'',
	'@app.callback(Output("txt", "children"), Input("n", "value"))',
	'def update(n):',
	'    return f"n * 2 is {n * 2}"',
	'',
	'',
	'if __name__ == "__main__":',
	'    app.run(debug=True)',
	'',
].join('\n');
