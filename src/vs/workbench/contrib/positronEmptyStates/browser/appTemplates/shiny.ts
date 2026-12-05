/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/** A starter Shiny for Python app. */
export const SHINY_APP_TEMPLATE = [
	'from shiny import App, render, ui',
	'',
	'app_ui = ui.page_fluid(',
	'    ui.h2("Hello Shiny"),',
	'    ui.input_slider("n", "N", min=1, max=100, value=20),',
	'    ui.output_text_verbatim("txt"),',
	')',
	'',
	'',
	'def server(input, output, session):',
	'    @render.text',
	'    def txt():',
	'        return f"n * 2 is {input.n() * 2}"',
	'',
	'',
	'app = App(app_ui, server)',
	'',
].join('\n');
