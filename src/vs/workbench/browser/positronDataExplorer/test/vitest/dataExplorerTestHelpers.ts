/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { PositronDataExplorerInstance } from '../../../../services/positronDataExplorer/browser/positronDataExplorerInstance.js';
import { getFormatOptions, getTableSchema } from '../../../../services/positronDataExplorer/common/positronDataExplorerMocks.js';
import { DataExplorerClientInstance, DataExplorerClientStatus } from '../../../../services/languageRuntime/common/languageRuntimeDataExplorerClient.js';
import { BackendState, ColumnProfileRequest, ColumnProfileResult, ColumnSelection, SchemaUpdateEvent, SupportStatus, TableData } from '../../../../services/languageRuntime/common/positronDataExplorerComm.js';

/**
 * A fake backend for a Data Explorer, with the column profile requests it received.
 */
export interface FakeDataExplorerBackend {
	readonly client: DataExplorerClientInstance;
	readonly profileRequests: number[][];
	/** Makes column profile requests fail, as they do when the backend restarts. */
	failProfiles: boolean;
}

/**
 * Creates a fake backend for a table with the given number of columns and rows.
 * @param columns The number of columns.
 * @param rows The number of rows.
 * @returns The fake backend.
 */
export function createFakeDataExplorerBackend(columns: number, rows = 20): FakeDataExplorerBackend {
	const schema = getTableSchema(rows, columns);
	const backendState: BackendState = {
		display_name: 'df',
		table_shape: { num_rows: rows, num_columns: columns },
		table_unfiltered_shape: { num_rows: rows, num_columns: columns },
		has_row_labels: false,
		column_filters: [],
		row_filters: [],
		sort_keys: [],
		supported_features: {
			search_schema: { support_status: SupportStatus.Supported, supported_types: [] },
			set_column_filters: { support_status: SupportStatus.Unsupported, supported_types: [] },
			set_row_filters: { support_status: SupportStatus.Unsupported, supports_conditions: SupportStatus.Unsupported, supported_types: [] },
			get_column_profiles: { support_status: SupportStatus.Supported, supported_types: [] },
			export_data_selection: { support_status: SupportStatus.Unsupported, supported_formats: [] },
			set_sort_columns: { support_status: SupportStatus.Unsupported },
			convert_to_code: { support_status: SupportStatus.Unsupported },
		},
	};

	const backend: FakeDataExplorerBackend = {
		profileRequests: [],
		failProfiles: false,
		client: undefined!,
	};

	const client: Partial<DataExplorerClientInstance> = {
		identifier: 'test-data-explorer',
		status: DataExplorerClientStatus.Idle,
		cachedBackendState: backendState,
		dataFormatOptions: getFormatOptions(),
		profileFormatOptions: getFormatOptions(),
		supportsRefresh: false,
		onDidClose: new Emitter<void>().event,
		onDidSchemaUpdate: new Emitter<SchemaUpdateEvent>().event,
		onDidDataUpdate: new Emitter<void>().event,
		onDidUpdateBackendState: new Emitter<BackendState>().event,
		onDidStatusUpdate: new Emitter<DataExplorerClientStatus>().event,
		getBackendState: async () => backendState,
		getSupportedFeatures: () => backendState.supported_features,
		getSchema: async (columnIndices: number[]) => ({
			columns: columnIndices.filter(index => index < columns).map(index => schema.columns[index]),
		}),
		getDataValues: async (selections: ColumnSelection[]): Promise<TableData> => ({
			columns: selections.map(() => Array.from({ length: rows }, (_, row) => `${row}`)),
		}),
		getColumnProfiles: async (requests: ColumnProfileRequest[]): Promise<ColumnProfileResult[]> => {
			backend.profileRequests.push(requests.map(request => request.column_index));
			if (backend.failProfiles) {
				throw new Error('The backend restarted.');
			}
			return requests.map(() => ({ null_count: 0 }));
		},
		dispose: () => { },
	};

	return Object.assign(backend, { client: client as DataExplorerClientInstance });
}

/**
 * Creates a real Data Explorer instance over a fake backend, and makes it visible so that its
 * grids load. The instance reads PositronReactServices.services in its constructor, so the caller
 * must bridge the test container's services to that singleton first.
 * @param backend The fake backend.
 * @returns The instance.
 */
export function createTestDataExplorerInstance(backend: FakeDataExplorerBackend): PositronDataExplorerInstance {
	const instance = new PositronDataExplorerInstance('Python', backend.client);
	instance.setVisible(true);
	return instance;
}

/**
 * A stand-in for the layout the browser does, which happy-dom does not. Every element reports the
 * same width and height, and every ResizeObserver reports them when it starts observing and each
 * time the width changes.
 */
export interface FakeLayout {
	/** Changes the width every element reports, and tells every ResizeObserver. */
	setWidth(width: number): void;
	/** Puts back the real offsetWidth and offsetHeight. */
	restore(): void;
}

/**
 * Stubs the layout. Callers must also call `vi.unstubAllGlobals()` in `afterEach`.
 * @param width The starting width.
 * @param height The height.
 * @returns The fake layout.
 */
export function stubLayout(width: number, height = 400): FakeLayout {
	let currentWidth = width;
	const offsetWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
	const offsetHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
	Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => currentWidth });
	Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => height });

	const observers = new Set<FakeResizeObserver>();
	class FakeResizeObserver {
		constructor(private readonly _callback: ResizeObserverCallback) { }
		observe() {
			observers.add(this);
			this.report();
		}
		unobserve() { }
		disconnect() {
			observers.delete(this);
		}
		report() {
			// The Data Explorer and the data grid read only contentRect's width and height.
			const entry: Partial<ResizeObserverEntry> = { contentRect: DOMRectReadOnly.fromRect({ width: currentWidth, height }) };
			this._callback([entry as ResizeObserverEntry], this as unknown as ResizeObserver);
		}
	}
	vi.stubGlobal('requestAnimationFrame', () => 0);
	vi.stubGlobal('ResizeObserver', FakeResizeObserver);

	return {
		setWidth(newWidth: number) {
			currentWidth = newWidth;
			for (const observer of [...observers]) {
				observer.report();
			}
		},
		restore() {
			Object.defineProperty(HTMLElement.prototype, 'offsetWidth', offsetWidthDescriptor!);
			Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeightDescriptor!);
		},
	};
}
