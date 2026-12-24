/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { DuckDBConnection, DuckDBInstance } from '@duckdb/node-api';
import {
	ColumnDisplayType,
	ColumnSchema,
	FilterComparisonOp,
	RowFilter,
	RowFilterCondition,
	RowFilterType,
} from 'positron-data-explorer-protocol';
import { makeWhereExpr } from './duckdbTableView.js';

function schema(column_name: string, type_display: ColumnDisplayType, type_name: string): ColumnSchema {
	return {
		column_name,
		column_index: 0,
		type_name,
		type_display,
		description: '',
	};
}

function compareFilter(column: ColumnSchema, op: FilterComparisonOp, value: string): RowFilter {
	return {
		filter_id: 'f1',
		filter_type: RowFilterType.Compare,
		condition: RowFilterCondition.And,
		column_schema: column,
		params: { op, value },
	};
}

function betweenFilter(column: ColumnSchema, left_value: string, right_value: string, negated = false): RowFilter {
	return {
		filter_id: 'f2',
		filter_type: negated ? RowFilterType.NotBetween : RowFilterType.Between,
		condition: RowFilterCondition.And,
		column_schema: column,
		params: { left_value, right_value },
	};
}

function setMembershipFilter(column: ColumnSchema, values: string[], inclusive = true): RowFilter {
	return {
		filter_id: 'f3',
		filter_type: RowFilterType.SetMembership,
		condition: RowFilterCondition.And,
		column_schema: column,
		params: { values, inclusive },
	};
}

describe('makeWhereExpr', () => {
	test('single-quotes and escapes temporal literals across Compare, Between, NotBetween, and SetMembership', () => {
		const dateCol = schema('d', ColumnDisplayType.Date, 'DATE');
		const tsCol = schema('ts', ColumnDisplayType.Datetime, 'TIMESTAMP');
		const timeCol = schema('t', ColumnDisplayType.Time, 'TIME');
		const intervalCol = schema('iv', ColumnDisplayType.Interval, 'INTERVAL');
		const strCol = schema('s', ColumnDisplayType.String, 'VARCHAR');

		expect({
			dateCompare: makeWhereExpr(compareFilter(dateCol, FilterComparisonOp.Gt, '2024-01-01')),
			dateBetween: makeWhereExpr(betweenFilter(dateCol, '2024-01-01', '2024-12-31')),
			dateNotBetween: makeWhereExpr(betweenFilter(dateCol, '2024-01-01', '2024-12-31', true)),
			dateIn: makeWhereExpr(setMembershipFilter(dateCol, ['2024-01-01', '2024-06-01'])),
			dateNotIn: makeWhereExpr(setMembershipFilter(dateCol, ['2024-01-01'], false)),
			tsCompare: makeWhereExpr(compareFilter(tsCol, FilterComparisonOp.GtEq, '2024-01-01 12:30:00')),
			timeCompare: makeWhereExpr(compareFilter(timeCol, FilterComparisonOp.LtEq, '14:30:00')),
			intervalCompare: makeWhereExpr(compareFilter(intervalCol, FilterComparisonOp.Eq, '1 day')),
			escapedTemporal: makeWhereExpr(compareFilter(dateCol, FilterComparisonOp.Eq, `2024'01'01`)),
			escapedString: makeWhereExpr(compareFilter(strCol, FilterComparisonOp.Eq, `o'reilly`)),
		}).toEqual({
			dateCompare: `"d" > '2024-01-01'`,
			dateBetween: `"d" BETWEEN '2024-01-01' AND '2024-12-31'`,
			dateNotBetween: `(NOT ("d" BETWEEN '2024-01-01' AND '2024-12-31'))`,
			dateIn: `"d" IN ('2024-01-01', '2024-06-01')`,
			dateNotIn: `"d" NOT IN ('2024-01-01')`,
			tsCompare: `"ts" >= '2024-01-01 12:30:00'`,
			timeCompare: `"t" <= '14:30:00'`,
			intervalCompare: `"iv" = '1 day'`,
			escapedTemporal: `"d" = '2024''01''01'`,
			escapedString: `"s" = 'o''reilly'`,
		});
	});

	test('leaves numeric and boolean literals unquoted', () => {
		const intCol = schema('i', ColumnDisplayType.Integer, 'INTEGER');
		const floatCol = schema('f', ColumnDisplayType.Floating, 'DOUBLE');
		const decCol = schema('dec', ColumnDisplayType.Decimal, 'DECIMAL(10,2)');
		const boolCol = schema('b', ColumnDisplayType.Boolean, 'BOOLEAN');

		expect({
			intEq: makeWhereExpr(compareFilter(intCol, FilterComparisonOp.Eq, '42')),
			floatBetween: makeWhereExpr(betweenFilter(floatCol, '1.5', '2.5')),
			decIn: makeWhereExpr(setMembershipFilter(decCol, ['1.25', '2.50'])),
			boolEq: makeWhereExpr(compareFilter(boolCol, FilterComparisonOp.Eq, 'true')),
		}).toEqual({
			intEq: `"i" = 42`,
			floatBetween: `"f" BETWEEN 1.5 AND 2.5`,
			decIn: `"dec" IN (1.25, 2.50)`,
			boolEq: `"b" = true`,
		});
	});

	describe('DuckDB execution', () => {
		let instance: DuckDBInstance | undefined;
		let connection: DuckDBConnection | undefined;

		beforeAll(async () => {
			instance = await DuckDBInstance.create(':memory:');
			connection = await instance.connect();
			await connection.run(`
				CREATE TABLE events (
					id INTEGER,
					d DATE,
					ts TIMESTAMP,
					tstz TIMESTAMPTZ,
					t TIME,
					iv INTERVAL
				);
				INSERT INTO events VALUES
					(1, DATE '2024-01-01', TIMESTAMP '2024-01-01 08:00:00', TIMESTAMPTZ '2024-01-01 08:00:00+00', TIME '08:00:00', INTERVAL '1 day'),
					(2, DATE '2024-06-15', TIMESTAMP '2024-06-15 12:30:00', TIMESTAMPTZ '2024-06-15 12:30:00+00', TIME '12:30:00', INTERVAL '2 days'),
					(3, DATE '2024-12-31', TIMESTAMP '2024-12-31 18:45:00', TIMESTAMPTZ '2024-12-31 18:45:00+00', TIME '18:45:00', INTERVAL '7 days');
			`);
		});

		afterAll(() => {
			try {
				connection?.closeSync();
			} finally {
				instance?.closeSync();
			}
		});

		async function matchingIds(filter: RowFilter): Promise<number[]> {
			const reader = await connection!.runAndReadAll(
				`SELECT id FROM events WHERE ${makeWhereExpr(filter)} ORDER BY id`,
			);
			return reader.getRowObjects().map(row => Number(row.id));
		}

		test('executes Compare, Between, NotBetween, and SetMembership filters for DATE, TIMESTAMP, TIMESTAMPTZ, TIME, and INTERVAL', async () => {
			const dateCol = schema('d', ColumnDisplayType.Date, 'DATE');
			const tsCol = schema('ts', ColumnDisplayType.Datetime, 'TIMESTAMP');
			const tstzCol = schema('tstz', ColumnDisplayType.Datetime, 'TIMESTAMPTZ');
			const timeCol = schema('t', ColumnDisplayType.Time, 'TIME');
			const intervalCol = schema('iv', ColumnDisplayType.Interval, 'INTERVAL');

			expect({
				dateGt: await matchingIds(compareFilter(dateCol, FilterComparisonOp.Gt, '2024-01-01')),
				dateBetween: await matchingIds(betweenFilter(dateCol, '2024-01-01', '2024-06-15')),
				dateNotBetween: await matchingIds(betweenFilter(dateCol, '2024-01-01', '2024-06-15', true)),
				dateIn: await matchingIds(setMembershipFilter(dateCol, ['2024-01-01', '2024-12-31'])),
				dateNotIn: await matchingIds(setMembershipFilter(dateCol, ['2024-06-15'], false)),
				tsGtEq: await matchingIds(compareFilter(tsCol, FilterComparisonOp.GtEq, '2024-06-15 12:30:00')),
				tstzGt: await matchingIds(compareFilter(tstzCol, FilterComparisonOp.Gt, '2024-06-15T12:30:00Z')),
				timeLtEq: await matchingIds(compareFilter(timeCol, FilterComparisonOp.LtEq, '12:30:00')),
				intervalGt: await matchingIds(compareFilter(intervalCol, FilterComparisonOp.Gt, '1 day')),
				intervalIn: await matchingIds(setMembershipFilter(intervalCol, ['1 day', '7 days'])),
			}).toEqual({
				dateGt: [2, 3],
				dateBetween: [1, 2],
				dateNotBetween: [3],
				dateIn: [1, 3],
				dateNotIn: [1, 3],
				tsGtEq: [2, 3],
				tstzGt: [3],
				timeLtEq: [1, 2],
				intervalGt: [2, 3],
				intervalIn: [1, 3],
			});
		});
	});
});
