/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import { SqlLog } from './log';

/**
 * The SQL parser, as a WebAssembly module loaded into the extension host.
 *
 * The analysis is Rust, built on apache/datafusion-sqlparser-rs and compiled to WebAssembly (see
 * `sql-analyzer/`). It runs here rather than in a language server process for two reasons. The
 * statement range provider has to answer the moment the user executes code, which rules out
 * anything that has to be started first or asked over a pipe. And a module has no runtime to find
 * on the user's machine, so SQL support is available wherever Positron runs, the web workbench
 * included.
 *
 * Every call is synchronous. The parser is fast enough on the documents a person edits that the
 * complexity of making it otherwise would buy nothing; the callers that should not run on every
 * keystroke are throttled where they are registered, not here.
 */

/** One statement of a document. Offsets are UTF-16, as an editor counts them. */
export interface StatementSpan {
	readonly start: number;

	/** Offset just past the statement's last character, including its terminating semicolon. */
	readonly end: number;

	/** Whether a semicolon closed it, as opposed to it running to the end of the document. */
	readonly terminated: boolean;

	/**
	 * Offset where the rest of its last line ends, when that is only spaces, tabs and comments in
	 * the dialect's own comment syntax; otherwise {@link end}.
	 */
	readonly trailingEnd: number;
}

/** A syntax problem found in a document. */
export interface SyntaxDiagnostic {
	readonly start: number;
	readonly end: number;
	readonly message: string;
}

/** A real table the document names. */
export interface TableRef {
	readonly name: string;
	readonly schema?: string;
	readonly catalog?: string;

	/** What the statement called it, when it gave it an alias. */
	readonly alias?: string;

	/** Offsets of the table's own name: its qualifier is excluded, its quotes are not. */
	readonly start: number;
	readonly end: number;

	/** The scope the reference was found in. */
	readonly scope: number;

	/**
	 * Whether the name reads a CTE the statement declares rather than a table in the database.
	 * Referring to one is correct SQL.
	 */
	readonly local: boolean;

	/**
	 * Whether this is the object a `CREATE` defines, which does not exist in the schema yet. Also
	 * the new name an `ALTER TABLE ... RENAME TO` gives a table.
	 */
	readonly definition: boolean;

	/**
	 * Whether this is the table an `ALTER TABLE` changes. Its columns are no longer the ones the
	 * schema reported, so they must not be judged against it.
	 */
	readonly altered: boolean;
}

/** A column the document names. */
export interface ColumnRef {
	readonly name: string;

	/** The table or alias the column was qualified with, if any. */
	readonly qualifier?: string;

	/** Offsets of the column's own name: its qualifier is excluded, its quotes are not. */
	readonly start: number;
	readonly end: number;

	readonly scope: number;
}

/** One naming scope: what a column written in it can be resolved against. */
export interface Scope {
	readonly parent?: number;

	/** Indices into {@link Analysis.tables} of the real tables this scope reads from. */
	readonly tables: readonly number[];

	/**
	 * Whether the scope reads from something whose columns cannot be known -- a derived table, a
	 * VALUES list, a table function. A column here may belong to the part that cannot be seen, so
	 * it must not be judged.
	 */
	readonly opaque: boolean;

	/**
	 * The names the statement defines at this level. A name qualified by one of these no more
	 * refers to the database than the local itself does.
	 */
	readonly locals: readonly Local[];
}

/**
 * What a {@link Local} names, which decides where it can be written:
 *
 * - `cte`: a name a WITH clause declares, which a FROM clause can read as a table.
 * - `relation`: the name a relation whose columns cannot be seen is read under -- a derived table,
 *   a table function, a CTE once it is read -- which a column can be qualified by.
 * - `output`: the name a select list gives one of its results, `t` in `SELECT total AS t`.
 */
export type LocalKind = 'cte' | 'relation' | 'output';

/** A name the statement defines for itself. */
export interface Local {
	readonly name: string;
	readonly kind: LocalKind;

	/**
	 * For an `output`, the column it renames when the select item is nothing but a column:
	 * `UnitsInStock` in `SELECT UnitsInStock AS uis`. A name read through the alias is that column.
	 */
	readonly column?: Renamed;

	/**
	 * For a `cte` or a `relation`, the columns it produces as far as the statement says: what
	 * completing after its name offers. Not necessarily all of them -- an unaliased expression is
	 * left out -- so never a reason to judge a column missing.
	 */
	readonly produces?: Produced;
}

/** The columns a CTE or a derived table produces. */
export interface Produced {
	/** The names its select list gives its results. */
	readonly columns: readonly string[];

	/** The real tables whose every column it passes through, by `*` or `t.*`. */
	readonly stars?: readonly SourceRef[];
}

/** The column a select item renames, as it was written. */
export interface Renamed {
	readonly name: string;

	/** The table or alias the column was qualified with, if any. */
	readonly qualifier?: string;
}

/** Everything parsing a document turned up. */
export interface Analysis {
	readonly diagnostics: readonly SyntaxDiagnostic[];
	readonly scopes: readonly Scope[];
	readonly tables: readonly TableRef[];
	readonly columns: readonly ColumnRef[];

	/**
	 * Whether the configured dialect was not recognized, and the document was parsed without one.
	 * Reported so the user can be told, rather than left wondering why their dialect's syntax is
	 * being flagged.
	 */
	readonly unknownDialect: boolean;
}

/** A table the statement under the cursor can see. */
export interface SourceRef {
	readonly name: string;
	readonly schema?: string;
	readonly catalog?: string;
	readonly alias?: string;
}

/** What the statement under the cursor can see from there. */
export interface Sources {
	/** The real tables in scope, nearest first. */
	readonly sources: readonly SourceRef[];

	/**
	 * The names the statement defines for itself that the cursor can refer to, nearest first.
	 * Always empty when {@link origin} is `tokens`, which cannot tell one from a real table.
	 */
	readonly locals: readonly Local[];

	/**
	 * Whether the cursor can see something whose columns cannot be known -- a CTE, a derived table,
	 * a table function. A column completed here may be one of those, so it must not be judged.
	 */
	readonly opaque: boolean;

	/**
	 * How the answer was reached: `parsed` when the statement parsed with the cursor filled in, and
	 * the tables are the ones it can actually see; `tokens` when it did not, and they are every
	 * table the statement mentions. For the log, not for logic.
	 */
	readonly origin: string;
}

/** What a failed sources request answers: a statement that names nothing. */
const EMPTY_SOURCES: Sources = { sources: [], locals: [], opaque: false, origin: 'unavailable' };

/** The keywords that belong at one position, and which position that was. */
export interface KeywordsAt {
	readonly keywords: readonly string[];

	/**
	 * The name of the position the analyzer placed the cursor in, such as `tableItem` or
	 * `expectingBy`, or `everything` when it could not place it. For the log, not for logic.
	 */
	readonly position: string;
}

/** What every feature falls back to when there is nothing to analyze with. */
export const EMPTY_ANALYSIS: Analysis = {
	diagnostics: [],
	scopes: [],
	tables: [],
	columns: [],
	unknownDialect: false,
};

/**
 * What a failed keyword request answers.
 *
 * An empty list rather than the whole vocabulary: the module is only unavailable when it could not
 * be loaded at all, which the caller has already reported, and completing keywords into a document
 * nothing else is analyzing would be the one feature that looked like it was working.
 */
const EMPTY_KEYWORDS_AT: KeywordsAt = { keywords: [], position: 'unavailable' };

/** The shape of the module's exports; see the crate's `lib.rs` for the contract. */
interface AnalyzerExports {
	readonly memory: WebAssembly.Memory;
	readonly sql_alloc: (length: number) => number;
	readonly sql_analyze: (pointer: number, length: number) => number;
	readonly sql_free: (pointer: number) => void;
}

/** Bytes of length prefix on a response buffer. */
const HEADER = 4;

/**
 * How much memory the module may keep, and how much text it is given.
 *
 * Both exist because a module's memory can grow but never shrink: whatever the largest request
 * needed stays reserved for as long as the instance lives. At its peak, tokenizing takes around
 * ninety bytes per character of SQL -- every token of the document is held at once, at 88 bytes
 * each, in a list that grows by doubling -- so one large document would otherwise pin a hundred
 * megabytes or more in the extension host for the rest of the session.
 */
export interface AnalyzerLimits {
	/**
	 * The memory, in bytes, past which the instance is replaced after a request. The analysis keeps
	 * nothing between requests, so a fresh instance answers the same, and starting one costs a
	 * fraction of a millisecond: the module itself is compiled once and kept.
	 */
	readonly memory: number;

	/**
	 * The longest document, in UTF-16 units, that is analyzed. Replacing the instance only gives
	 * back what a request took once it is over, so this is what bounds the peak. A longer document
	 * gets the answer a broken module would give, which for the statement range provider means the
	 * Console runs the line under the cursor instead.
	 */
	readonly documentLength: number;
}

/**
 * A megabyte of text peaks at around ninety megabytes. A SQL file a person edits is far below
 * that; what is above it is generated -- a database dump -- and run whole rather than a statement
 * at a time.
 */
const DEFAULT_LIMITS: AnalyzerLimits = {
	memory: 64 * 1024 * 1024,
	documentLength: 1024 * 1024,
};

export class SqlAnalyzer {

	private readonly _encoder = new TextEncoder();
	private readonly _decoder = new TextDecoder();
	private _instance: WebAssembly.Instance;

	/** Set once a document has been declined for its length, so that is said once, not per request. */
	private _declineReported = false;

	private constructor(
		private readonly _module: WebAssembly.Module,
		private readonly _log: Pick<SqlLog, 'warn' | 'error'>,
		private readonly _limits: AnalyzerLimits,
	) {
		this._instance = new WebAssembly.Instance(this._module, {});
	}

	/**
	 * Compiles the module from a file. Synchronous, and takes a moment for a module this size, so
	 * callers do it once and keep the result.
	 *
	 * @param path The `.wasm` file, which ships in the extension's `resources` directory.
	 * @param log Where to report a request the module could not answer, or a document too long to
	 * give it.
	 * @param limits What the module may use. The defaults suit the extension; a test passes smaller
	 * ones.
	 */
	public static load(
		path: string,
		log: Pick<SqlLog, 'warn' | 'error'>,
		limits: AnalyzerLimits = DEFAULT_LIMITS,
	): SqlAnalyzer {
		const bytes = fs.readFileSync(path);
		// The module is stored in Git LFS, and a checkout made without git-lfs has a short text
		// pointer in its place until the install fetches it. Compiling that would fail with a
		// message about a magic number; this one says what to do.
		if (bytes.length < 1024 && bytes.toString('utf8').startsWith('version https://git-lfs')) {
			throw new Error(`${path} is a Git LFS pointer rather than the SQL analyzer. Run`
				+ ' `pnpm install` at the repository root, or `git lfs pull`, to fetch it.');
		}
		return new SqlAnalyzer(new WebAssembly.Module(bytes), log, limits);
	}

	/** The bytes of memory the module holds right now, which is the most any request has needed. */
	public get memory(): number {
		return (this._instance.exports as unknown as AnalyzerExports).memory.buffer.byteLength;
	}

	/** Splits a document into the statements it contains. */
	public statements(text: string, dialect: string): readonly StatementSpan[] {
		if (!this._accepts(text)) {
			return [];
		}
		return this._request<{ statements: StatementSpan[] }>(
			{ op: 'statements', text, dialect },
		)?.statements ?? [];
	}

	/** Parses a document: its syntax errors, and every name it refers to. */
	public analyze(text: string, dialect: string): Analysis {
		if (!this._accepts(text)) {
			return EMPTY_ANALYSIS;
		}
		return this._request<Analysis>({ op: 'analyze', text, dialect }) ?? EMPTY_ANALYSIS;
	}

	/**
	 * What the statement at an offset can see from there: the tables in scope, the names it
	 * defines for itself, and whether any of what it reads from is opaque.
	 *
	 * Answers for a statement that is halfway through being typed, which is the only state
	 * completion is ever asked about. An identifier is written into the hole the cursor is in
	 * before the statement is parsed, so that it parses at all and so that the answer can be
	 * scoped to where the cursor actually is: in
	 * `WITH recent AS (SELECT id FROM orders) SELECT | FROM recent` the cursor sees `recent` and
	 * not `orders`. When even that does not parse, the statement's tokens are read flat instead,
	 * which {@link Sources.origin} reports.
	 */
	public sources(text: string, dialect: string, offset: number): Sources {
		if (!this._accepts(text)) {
			return EMPTY_SOURCES;
		}
		return this._request<Sources>({ op: 'sources', text, dialect, offset }) ?? EMPTY_SOURCES;
	}

	/**
	 * Every keyword the analyzer knows, whatever the position.
	 *
	 * Fixed for the life of the module, so callers cache it. Not what a completion request should
	 * offer -- that is {@link keywordsAt}, which is shorter by a factor of forty at most positions
	 * -- but the list to fall back on when a typed prefix matches nothing offered at the cursor.
	 */
	public keywords(): readonly string[] {
		return this._request<{ keywords: string[] }>({ op: 'keywords' })?.keywords ?? [];
	}

	/**
	 * The keywords worth completing at an offset, and the name of the position they came from.
	 *
	 * Varies with the offset and the dialect, so unlike {@link keywords} it cannot be cached. Pass
	 * the plain cursor offset: the analyzer drops the word being typed itself, so that
	 * `SELECT * FROM ord` answers for the table slot rather than for whatever `ord` might become.
	 *
	 * The position is returned for the caller's log. The list is a heuristic answer, and a
	 * surprising one is otherwise indistinguishable from a broken one.
	 */
	public keywordsAt(text: string, dialect: string, offset: number): KeywordsAt {
		if (!this._accepts(text)) {
			return EMPTY_KEYWORDS_AT;
		}
		return this._request<KeywordsAt>({ op: 'keywordsAt', text, dialect, offset })
			?? EMPTY_KEYWORDS_AT;
	}

	/**
	 * Which of a list of names have to be quoted to be read as names in a dialect: one answer per
	 * name, in the same order. A name that is not a plain identifier always does; a keyword does
	 * when the dialect reserves it or reads it as something else, `user` in PostgreSQL say. Case is
	 * not considered -- whether `Customers` survives being written bare depends on how the engine
	 * folds case, which the caller decides from the dialect.
	 *
	 * Fixed for a given name and dialect, so callers cache the answers.
	 */
	public quoting(names: readonly string[], dialect: string): readonly boolean[] {
		return this._request<{ quoted: boolean[] }>({ op: 'quoting', names, dialect })?.quoted
			// Unanswerable only when the module is broken, which has been reported; quoting every
			// name keeps whatever is inserted correct.
			?? names.map(() => true);
	}

	/** Whether a document is short enough to analyze; see {@link AnalyzerLimits.documentLength}. */
	private _accepts(text: string): boolean {
		if (text.length <= this._limits.documentLength) {
			return true;
		}
		if (!this._declineReported) {
			this._declineReported = true;
			this._log.warn(`A SQL document of ${text.length} characters was not analyzed: documents`
				+ ` longer than ${this._limits.documentLength} are not, so running code from one`
				+ ` runs the line under the cursor rather than the statement.`);
		}
		return false;
	}

	private _request<T>(request: object): T | undefined {
		try {
			return this._call<T>(request);
		} catch (error) {
			// A trap leaves the instance unusable -- the module aborts on panic rather than
			// unwinding -- so it is replaced before the next request rather than every request
			// after the first failing too.
			this._log.error(`The SQL analyzer failed to answer a request: ${error}`);
			this._restart();
			return undefined;
		} finally {
			// The memory a request grew the module to stays reserved after it is over, so an
			// instance that has grown past the limit is swapped for a fresh one, which hands it
			// back.
			if (this.memory > this._limits.memory) {
				this._restart();
			}
		}
	}

	/** Replaces the instance with a fresh one from the compiled module. */
	private _restart(): void {
		try {
			this._instance = new WebAssembly.Instance(this._module, {});
		} catch (error) {
			this._log.error(`The SQL analyzer could not be restarted: ${error}`);
		}
	}

	private _call<T>(request: object): T {
		const exports = this._instance.exports as unknown as AnalyzerExports;
		const encoded = this._encoder.encode(JSON.stringify(request));

		const pointer = exports.sql_alloc(encoded.length);
		// A fresh view each time: any allocation may have grown the module's memory, which
		// detaches every ArrayBuffer taken from it before that point.
		new Uint8Array(exports.memory.buffer, pointer, encoded.length).set(encoded);

		// Takes ownership of the request buffer, so there is nothing left to free on this side.
		const response = exports.sql_analyze(pointer, encoded.length);
		try {
			const length = new DataView(exports.memory.buffer).getUint32(response, true);
			const json = this._decoder.decode(
				new Uint8Array(exports.memory.buffer, response + HEADER, length),
			);
			const parsed = JSON.parse(json);
			if (parsed.kind === 'error') {
				throw new Error(parsed.message);
			}
			// The tag the module discriminates its responses with has done its job by here, and is
			// not part of any of the shapes declared above.
			delete parsed.kind;
			return parsed as T;
		} finally {
			exports.sql_free(response);
		}
	}
}
