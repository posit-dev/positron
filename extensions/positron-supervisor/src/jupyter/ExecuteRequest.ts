/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2024-2025 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { JupyterChannel } from './JupyterChannel';
import { JupyterDisplayData } from './JupyterDisplayData';
import { JupyterMessageType } from './JupyterMessageType.js';
import { JupyterPositronLocation, JupyterPositronRange } from './JupyterPositronTypes';
import { JupyterRequest } from './JupyterRequest';


export class ExecuteRequest extends JupyterRequest<JupyterExecuteRequest, JupyterExecuteReply> {
	private readonly _cellId?: string;
	private readonly _attributionSource?: string;

	constructor(readonly requestId: string, req: JupyterExecuteRequest, cellId?: string, attributionSource?: string) {
		super(JupyterMessageType.ExecuteRequest, req, JupyterMessageType.ExecuteReply, JupyterChannel.Shell);
		this._cellId = cellId;
		this._attributionSource = attributionSource;
	}
	protected override createMsgId(): string {
		return this.requestId;
	}
	protected override get metadata(): any {
		return {
			...(this._cellId ? { cellId: this._cellId } : {}),
			// Read by the supervisor to record where the code came from.
			...(this._attributionSource ? { attribution: { source: this._attributionSource } } : {}),
		};
	}
}

/**
 * Represents an execute_request from the Jupyter frontend to the kernel.
 *
 * @link https://jupyter-client.readthedocs.io/en/stable/messaging.html#execute
 */
export interface JupyterExecuteRequest {
	/** The code to be executed */
	code: string;

	/** Whether the code should be executed silently */
	silent: boolean;

	/** Whether the code should be stored in history */
	store_history: boolean;

	/** A mapping of expressions to be evaluated after the code is executed (TODO: needs to be display_data) */
	user_expressions: Record<string, unknown>;

	/** Whether to allow the kernel to send stdin requests */
	allow_stdin: boolean;

	/** Whether the kernel should stop the execution queue when an error occurs */
	stop_on_error: boolean;

	/** Positron extension */
	positron?: JupyterPositronExecuteRequest;
}

export interface JupyterPositronExecuteRequest {
	/** Location of `code`. Character offsets are in UTF-8 bytes (not UTF-16 or code points). */
	code_location?: JupyterPositronLocation;

	/** Additional metadata to associate with this execution. */
	executionMetadata?: Record<string, unknown>;
}

/**
 * Represents an execute_reply from the Jupyter kernel.
 *
 * @link https://jupyter-client.readthedocs.io/en/stable/messaging.html#execution-results
 */
export interface JupyterExecuteReply {
	/** The status of the execution */
	status: 'ok' | 'error' | 'aborted';

	/** Execution counter, monotonically increasing */
	execution_count?: number;
}

/**
 * Represents an execute_result from the Jupyter kernel to the front end; this
 * is identical to the display_data message, with one additional field.
 *
 * @link https://jupyter-client.readthedocs.io/en/stable/messaging.html#id6
 */
export interface JupyterExecuteResult extends JupyterDisplayData {

	/** Execution counter, monotonically increasing */
	execution_count: number;
}
