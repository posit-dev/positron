/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/** A starter FastAPI app. */
export const FASTAPI_APP_TEMPLATE = [
	'from fastapi import FastAPI',
	'',
	'app = FastAPI()',
	'',
	'',
	'@app.get("/")',
	'def read_root():',
	'    return {"message": "Hello FastAPI"}',
	'',
].join('\n');
