/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { stubInterface } from '../../../../../test/vitest/stubInterface.js';
import { describeDataConnectionNode, renderDataConnectionDetails } from '../../common/dataConnectionDetailsSummary.js';
import { summarizeDataConnectionSchema } from '../../common/dataConnectionSchemaSummary.js';
import { IDataConnectionNodeDetailsDTO, IDataConnectionNodeDTO } from '../../common/interfaces/dataConnectionDTOs.js';
import { IDataConnectionHandle } from '../../common/interfaces/dataConnectionDriver.js';

interface IFakeNode {
	name: string;
	kind: string;
	dataType?: string;
	details?: IDataConnectionNodeDetailsDTO;
	children?: IFakeNode[];
	// Listing this node's children rejects with this message.
	fails?: string;
}

// A fake handle over an in-memory tree that records which nodes were expanded and which node
// handles were released, so a test can check the lookup's cost and its cleanup.
function createFakeHandle(roots: IFakeNode[]) {
	let nextNodeHandle = 1;
	const nodes = new Map<number, IFakeNode>();
	const expanded: string[] = [];
	const handedOut: number[] = [];
	const released: number[] = [];

	const toDto = (node: IFakeNode): IDataConnectionNodeDTO => {
		const nodeHandle = nextNodeHandle++;
		nodes.set(nodeHandle, node);
		handedOut.push(nodeHandle);
		return {
			nodeHandle,
			name: node.name,
			kind: node.kind,
			dataType: node.dataType,
			hasGetChildren: node.children !== undefined || node.fails !== undefined,
			hasPreview: false,
			hasDetails: node.details !== undefined,
		};
	};

	const handle = stubInterface<IDataConnectionHandle>({
		handle: 1,
		getChildren: async () => roots.map(toDto),
		releaseNodes: nodeHandles => { released.push(...nodeHandles); },
		nodeGetChildren: async nodeHandle => {
			const node = nodes.get(nodeHandle)!;
			expanded.push(node.name);
			if (node.fails !== undefined) {
				throw new Error(node.fails);
			}
			return (node.children ?? []).map(toDto);
		},
		nodeGetDetails: async nodeHandle => nodes.get(nodeHandle)!.details!,
	});
	return { handle, expanded, handedOut, released };
}

const METRIC_VIEW_DETAILS: IDataConnectionNodeDetailsDTO = {
	description: 'Monthly order metrics',
	sections: [],
	tabs: [
		{
			title: 'Overview',
			sections: [
				{ kind: 'properties', properties: [{ name: 'Source', value: 'samples.tpch.orders' }] },
				{
					kind: 'group',
					title: 'Measures',
					count: 1,
					sections: [{
						kind: 'items',
						items: [{ name: 'Total Revenue', kind: 'metric', dataType: 'DECIMAL(28,2)', description: 'Synonyms: sales | revenue', code: 'SUM(o_totalprice)' }],
					}],
				},
			],
		},
		{
			title: 'Query',
			sections: [{ kind: 'code', title: 'Example', languageId: 'sql', code: 'SELECT `Order Month`, MEASURE(`Total Revenue`)\nFROM m\nGROUP BY ALL' }],
		},
	],
};

const TREE: IFakeNode[] = [{
	name: 'Catalogs', kind: 'group-catalogs', children: [{
		name: 'main', kind: 'catalog', children: [{
			name: 'Schemas', kind: 'group-schemas', children: [{
				name: 'sales', kind: 'schema', children: [
					{ name: 'Tables', kind: 'group-tables', children: [{ name: 'orders', kind: 'table', children: [{ name: 'id', kind: 'field', dataType: 'int' }] }] },
					{
						name: 'Metric Views', kind: 'group-semantic-views', children: [{
							name: 'orders_metrics', kind: 'semantic-view', details: METRIC_VIEW_DETAILS, children: [
								{ name: 'Measures', kind: 'group-metrics', children: [{ name: 'Total Revenue', kind: 'metric', dataType: 'DECIMAL(28,2)' }] },
							],
						}],
					},
				],
			}],
		}],
	}],
}];

describe('renderDataConnectionDetails', () => {
	it('renders tabs, groups, items and code as Markdown', () => {
		expect(renderDataConnectionDetails(METRIC_VIEW_DETAILS)).toMatchInlineSnapshot(`
			[
			  "Monthly order metrics",
			  "## Overview",
			  "- Source: samples.tpch.orders",
			  "### Measures (1)",
			  "- Total Revenue [metric] DECIMAL(28,2): Synonyms: sales \\| revenue -- \`SUM(o_totalprice)\`",
			  "## Query",
			  "### Example",
			  "\`\`\`sql",
			  "SELECT \`Order Month\`, MEASURE(\`Total Revenue\`)",
			  "FROM m",
			  "GROUP BY ALL",
			  "\`\`\`",
			]
		`);
	});

	it('renders a table and keeps multi-line values on one line', () => {
		expect(renderDataConnectionDetails({
			sections: [
				{ kind: 'properties', title: 'Overview', properties: [{ name: 'Comment', value: 'line one\nline two' }] },
				{ kind: 'table', columns: ['Key', 'Value'], rows: [['a|b', '1']] },
				{ kind: 'items', title: 'Joins', items: [], emptyText: 'No joins' },
			],
		})).toMatchInlineSnapshot(`
			[
			  "## Overview",
			  "- Comment: line one line two",
			  "| Key | Value |",
			  "| --- | --- |",
			  "| a\\|b | 1 |",
			  "## Joins",
			  "No joins",
			]
		`);
	});

	it('fences code containing backticks with a longer fence', () => {
		const lines = renderDataConnectionDetails({ sections: [{ kind: 'code', code: 'a ``` b' }] });
		expect(lines).toEqual(['````', 'a ``` b', '````']);
	});
});

describe('describeDataConnectionNode', () => {
	it('finds a node through container rows, renders its details and releases every handle', async () => {
		const fake = createFakeHandle(TREE);
		const result = await describeDataConnectionNode(fake.handle, ['main', 'sales', 'orders_metrics']);

		expect(result.status).toBe('described');
		expect(result.status === 'described' && result.kind).toBe('semantic-view');
		expect(result.status === 'described' && result.lines[0]).toBe('Monthly order metrics');
		// Tables was opened (it is listed first) but the table itself was not.
		expect(fake.expanded).toEqual(['Catalogs', 'main', 'Schemas', 'sales', 'Tables', 'Metric Views']);
		expect([...fake.released].sort()).toEqual([...fake.handedOut].sort());
	});

	it('reports how much of a missing path resolved', async () => {
		const fake = createFakeHandle(TREE);
		expect(await describeDataConnectionNode(fake.handle, ['main', 'sales', 'nope'])).toEqual({
			status: 'not-found',
			resolvedPath: ['main', 'sales'],
			candidateNames: ['orders', 'orders_metrics'],
		});
	});

	it('reports a node without details', async () => {
		const fake = createFakeHandle(TREE);
		expect(await describeDataConnectionNode(fake.handle, ['main', 'sales', 'orders'])).toEqual({
			status: 'no-details',
			kind: 'table',
		});
	});

	it('cuts long details short and says how many lines were left out', async () => {
		const fake = createFakeHandle(TREE);
		const result = await describeDataConnectionNode(fake.handle, ['main', 'sales', 'orders_metrics'], { maxLines: 4 });
		expect(result).toMatchObject({ status: 'described', truncated: true });
		expect(result.status === 'described' && result.lines).toEqual([
			'Monthly order metrics',
			'## Overview',
			'- Source: samples.tpch.orders',
			'+9 more lines',
		]);
	});
});

describe('summarizeDataConnectionSchema with rootPath', () => {
	it('summarizes below the named object, keeping full paths', async () => {
		const fake = createFakeHandle(TREE);
		const summary = await summarizeDataConnectionSchema(fake.handle, { rootPath: ['main', 'sales'] });
		expect(summary.lines).toEqual([
			'main.sales.orders [table] (id:int)',
			'main.sales.orders_metrics [semantic-view]',
			'main.sales.orders_metrics."Total Revenue" [metric] "DECIMAL(28,2)"',
		]);
		expect(summary.rootNotFound).toBeUndefined();
	});

	it('reports a root that does not exist', async () => {
		const fake = createFakeHandle(TREE);
		const summary = await summarizeDataConnectionSchema(fake.handle, { rootPath: ['main', 'nope'] });
		expect(summary).toMatchObject({ lines: [], rootNotFound: { resolvedPath: ['main'], candidateNames: ['sales'] } });
	});

	it('names the closest objects first when a name is not found', async () => {
		const fake = createFakeHandle([{
			name: 'Catalogs', kind: 'group-catalogs', children: ['demos', 'posit_one_finance', 'main', 'posit_one_business', 'jb_one'].map(name => ({ name, kind: 'catalog', children: [] })),
		}]);
		const summary = await summarizeDataConnectionSchema(fake.handle, { rootPath: ['posit_one'] });
		expect(summary.rootNotFound?.candidateNames).toEqual(['posit_one_finance', 'posit_one_business', 'demos', 'main', 'jb_one']);
	});
});

describe('summarizeDataConnectionSchema with an object it cannot list', () => {
	it('reports the object as unreadable and still summarizes the rest', async () => {
		const fake = createFakeHandle([{
			name: 'Catalogs', kind: 'group-catalogs', children: [
				{ name: 'lakebase', kind: 'catalog', fails: '[FAILED_JDBC.CONNECTION] Failed to connect.\n  at query line 1' },
				{ name: 'main', kind: 'catalog', children: [{ name: 'sales', kind: 'schema', children: [] }] },
			],
		}]);
		const summary = await summarizeDataConnectionSchema(fake.handle, { maxDepth: 1 });
		expect(summary.lines).toEqual([
			'lakebase [catalog] !unreadable "[FAILED_JDBC.CONNECTION] Failed to connect."',
			'main [catalog] +1 more',
		]);
		expect([...fake.released].sort()).toEqual([...fake.handedOut].sort());
	});
});
