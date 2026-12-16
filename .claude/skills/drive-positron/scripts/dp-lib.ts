/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// The Node side shared by the dp-*.ts command files: sending one Playwright
// function to the attached session with `playwright-cli run-code`, the action
// log, command-line parsing and help. The page side, the `lib` every page
// function gets, is page-lib.ts; the selectors and names both use are
// selectors.ts.
//
// A function sent to the page is turned into source text, so it may use only
// its arguments: `page`, `args` and `lib`.

import { execFileSync, spawnSync, type SpawnSyncOptions, type SpawnSyncReturns } from 'child_process';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, dirname, join, resolve, win32 } from 'path';
import { fileURLToPath } from 'url';
import type { Page } from 'playwright';
import { makeLib, type Lib } from './page-lib.ts';
import { css, names } from './selectors.ts';

export type Json = { ok: boolean; [key: string]: unknown };
export type PageFn<A> = (page: Page, args: A, lib: Lib) => Promise<Json>;

/** True for what `--env` takes: the name of a variable that is set. A token can look like a name, so the environment decides. */
export const isSetVariable = (name: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !!process.env[name];

// fileURLToPath, not URL.pathname: on Windows the pathname is /C:/..., which
// path functions read as C:\C:\..., and it keeps a space as %20 everywhere.
const here = dirname(fileURLToPath(import.meta.url));
// The CLI's own script, run with this Node: on Windows execFileSync cannot
// start node_modules/.bin/playwright-cli, a shell script there (ENOENT).
const CLI_SCRIPT = 'node_modules/@playwright/cli/playwright-cli.js';
/**
 * `from`'s checkout root, or the folder holding it when only that has the CLI:
 * CI's .harness copy has no node_modules and sits inside the PR's checkout.
 * Nothing further up: a checkout needs its own node_modules (or CI's layout),
 * else the helpers fall back to playwright-cli on PATH.
 */
export function findRepo(from: string): string {
	const root = resolve(from, '../../../..');
	const parent = dirname(root);
	return !existsSync(join(root, CLI_SCRIPT)) && existsSync(join(parent, CLI_SCRIPT)) ? parent : root;
}
const repo = findRepo(here);
const cliScript = join(repo, CLI_SCRIPT);
const [cli, ...cliArgs] = existsSync(cliScript) ? [process.execPath, cliScript] : ['playwright-cli'];
/** Runs a playwright-cli command the way the helpers do; test/ uses it too. */
export function playwrightCli(args: string[], options: SpawnSyncOptions = {}): SpawnSyncReturns<string> {
	return spawnSync(cli, [...cliArgs, ...args], { cwd: repo, encoding: 'utf8', ...options }) as SpawnSyncReturns<string>;
}
export const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

// ---- Paths the window reports -------------------------------------------------

/** A URI as the window's configuration gives it (VS Code's UriComponents, path decoded). */
export type UriParts = { scheme?: string; authority?: string; path?: string };

/**
 * The file system path of a `file:` URI from the window's configuration, by
 * the rule of VS Code's `URI.fsPath`: a UNC server name is kept
 * (`//server/share`), and the drive letter is lower-cased with no slash before
 * it (`/C:/x` is `c:\x` on Windows, which path functions would read as
 * `C:\C:\x`). null for any other scheme, such as a remote window's
 * `vscode-remote:` folder, which is not on this machine's disk.
 */
export function fsPath(uri: UriParts | null | undefined, platform: NodeJS.Platform = process.platform): string | null {
	if (uri?.scheme !== 'file' || !uri.path) { return null; }
	const p = uri.authority && uri.path.length > 1 ? `//${uri.authority}${uri.path}`
		: /^\/[A-Za-z]:/.test(uri.path) ? uri.path[1].toLowerCase() + uri.path.slice(2)
			: uri.path;
	return platform === 'win32' ? p.replace(/\//g, '\\') : p;
}

/** A URI from the window as a person would name it: its file path, else the URI itself; null for none. */
export function shownPath(uri: UriParts | null | undefined, platform: NodeJS.Platform = process.platform): string | null {
	if (!uri?.path) { return null; }
	return fsPath(uri, platform) ?? `${uri.scheme}://${uri.authority ?? ''}${uri.path}`;
}

/**
 * Whether two file paths name the same file: on Windows, case and slash direction aside,
 * and a path with no drive (`/tmp/ws`) is on the drive of `cwd`, as Windows resolves it.
 */
export function samePath(a: string, b: string, platform: NodeJS.Platform = process.platform, cwd?: string): boolean {
	if (platform !== 'win32') { return a === b; }
	const base = cwd ?? process.cwd();
	return win32.resolve(base, a).toLowerCase() === win32.resolve(base, b).toLowerCase();
}

// makeLib's source with the registry as its argument, built once per command.
const libSource = `(${makeLib.toString()})(page, ${JSON.stringify({ css, names })})`;

// ---- Talking to the session ----------------------------------------------------

/** Ends a command with an exit code and what to print; reason is the error of one that prints it to stderr. */
export class Exit extends Error {
	readonly code: number;
	readonly out: Json | string;
	readonly reason: string;
	constructor(code: number, out: Json | string, reason = '') { super('exit'); this.code = code; this.out = out; this.reason = reason; }
}

/** Ends a command whose answer is text, not JSON: the error goes to stderr as "X.sh: error". */
export function failText(script: string, error: string, code = 1): never {
	process.stderr.write(`${script}: ${error}\n`);
	throw new Exit(code, '', error);
}

// The last page call: its session, and whether lib.explain saw its result fail.
let last: { session: string; explained: boolean } | null = null;

/**
 * Runs fn in the session's page and returns what it returned. An error thrown
 * in the page becomes a plain failure (lib.failure: a Playwright timeout as one
 * sentence, with no ANSI codes or call log). A failure goes through
 * lib.explain, which names a modal dialog that is open, since a dialog is the
 * usual reason a helper's keys and clicks went nowhere. The aria-hidden marks
 * lib.unstack set come off before it returns, so no later call reads by them.
 */
export function inPage<A>(session: string, fn: PageFn<A>, args: A): Json {
	const r = runInPage(session, fn, args);
	last = { session, explained: !r.ok };
	return r;
}

// runs in run-code
const explainIt: PageFn<{ r: Json }> = async (_page, a, lib) => lib.explain(a.r) as Promise<Json>;

/**
 * A command's failure that its own code decided after a page call succeeded
 * (the active editor is another file) has not been through lib.explain: ask the
 * page once more, so it too names an open modal dialog. dp.ts runs every
 * command's answer through this.
 */
export function explainFailure(out: Json): Json {
	if (out.ok || out.dialogs || !last || last.explained) { return out; }
	const r = runInPage(last.session, explainIt, { r: out });
	return r.dialogs ? r : out;
}

function runInPage<A>(session: string, fn: PageFn<A>, args: A): Json {
	const code = `async page => { const lib = ${libSource}; let r;
		try { r = await (${fn.toString()})(page, ${JSON.stringify(args)}, lib); }
		catch (e) { r = await lib.failure(e); }
		r = await lib.explain(r);
		await lib.restack().catch(() => {});
		return JSON.stringify(r); }`;
	// The code, with lib and the selectors in it, runs past Windows' 32K command
	// line (ENAMETOOLONG), so there it goes through a file.
	const file = process.platform === 'win32' ? join(tmpdir(), `dp-run-code-${process.pid}.js`) : '';
	let raw: string;
	try {
		if (file) { writeFileSync(file, code); }
		raw = execFileSync(cli, [...cliArgs, ...(session ? [`-s=${session}`] : []), '--raw', 'run-code', ...(file ? [`--filename=${file}`] : [code])], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
	} catch (e) {
		const err = e as { stdout?: string; stderr?: string; message: string };
		const text = `${err.stdout ?? ''}${err.stderr ?? ''}`.replace(/^### Error\s*/m, '').replace(/\u001b\[[0-9;]*m/g, '').trim() || err.message;
		return { ok: false, error: text.split('\n').filter(Boolean).slice(0, 3).join(' | '), cliFailed: true };
	} finally {
		if (file) { rmSync(file, { force: true }); }
	}
	try {
		const once = JSON.parse(raw.trim());
		return typeof once === 'string' ? JSON.parse(once) : once;
	} catch {
		// The CLI answers some failures, such as a session that is not attached, in plain text.
		return { ok: false, error: raw.trim().split('\n')[0] || 'no result from the page' };
	}
}

/**
 * Runs a playwright-cli command for the session (attach, tab-select), and
 * returns what it printed, or throws with its error.
 */
export function cliRun(session: string, args: string[]): string {
	try {
		return execFileSync(cli, [...cliArgs, `-s=${session}`, ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
	} catch (e) {
		const err = e as { stdout?: string; stderr?: string; message: string };
		throw new Error(`${err.stdout ?? ''}${err.stderr ?? ''}`.trim().split('\n').slice(0, 3).join(' | ') || err.message);
	}
}

// The action log, $DRIVE_POSITRON_LOG: one line per action, reading and failure.
// A recipe that makes several calls (debug.sh, plots.sh) quiets what its calls
// would log and logs its own lines through `dp.ts log`:
//   DRIVE_POSITRON_QUIET_READS    its calls' readings and failures
//   DRIVE_POSITRON_QUIET_ACTIONS  its calls' actions
//   DRIVE_POSITRON_LOG_AS         the name a wrapper's calls log under (view-read.sh)

function write(script: string, session: string, what: string): void {
	const file = process.env.DRIVE_POSITRON_LOG;
	if (!file) { return; }
	// One line per entry, so every line starts with its time (lint checks the order).
	appendFileSync(file, `${new Date().toISOString().replace(/\.\d+Z$/, 'Z')} ${process.env.DRIVE_POSITRON_LOG_AS || script}${session ? ' -s=' + session : ''}: ${what.replace(/\s*\n\s*/g, ' ')}\n`);
}

/**
 * Logs an action, and with readout the key values it returned ("-> plot 2,
 * top-left rgb(255,0,0)"), cut to 160 characters, so a value a report cites
 * from an action can be found in the log as a reading's can.
 */
export function log(script: string, session: string, what: string, readout?: string): void {
	if (process.env.DRIVE_POSITRON_QUIET_ACTIONS) { return; }
	write(script, session, readout ? `${what} -> ${cut(readout)}` : what);
}

/** A recipe's own line (`dp.ts log`), which no quiet setting hides. */
export function logLine(script: string, session: string, what: string): void {
	write(script, session, cut(what));
}

/**
 * Logs a reading: one line, "read " and the key values read, cut to 160
 * characters, so a number a report cites can be found in the log. A recipe
 * that reads on its way (debug.sh state reads through ui.sh and editor.sh)
 * exports DRIVE_POSITRON_QUIET_READS for its own calls and logs one line
 * itself, through `dp.ts log`.
 */
export function logRead(script: string, session: string, what: string): void {
	if (process.env.DRIVE_POSITRON_QUIET_READS) { return; }
	write(script, session, cut('read ' + what));
}

/**
 * Logs a failed call, with its arguments and error, so a negative check
 * ("editor.sh goto 102 fails") has its evidence in the log. dp.ts logs every
 * command's failure here; a recipe logs its own through `dp.ts fail`, and its
 * calls' failures are quiet under DRIVE_POSITRON_QUIET_READS, since a recipe
 * expects some of them (a view not shown yet).
 */
export function logFailure(script: string, session: string, args: string[], error: string): void {
	if (process.env.DRIVE_POSITRON_QUIET_READS) { return; }
	write(script, session, failureText(args, error));
}

/** "FAILED goto 102: no line 102", the arguments quoted as a shell would need. */
export function failureText(args: string[], error: string): string {
	const shown = args.map(a => /^[\w.,:/@%+=-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
	return cut(`FAILED${shown ? ' ' + shown : ''}: ${error || 'failed'}`);
}

/**
 * An accessibility tree as one line: without the pane's own header lines,
 * roles with no name, and text that repeats the name above it.
 */
export function treeLine(tree: unknown): string {
	const out: string[] = [];
	for (const l of String(tree ?? '').split('\n').map(x => x.trim().replace(/^- /, ''))) {
		if (!l || /^[a-z]+$/.test(l) || /^(button ".* Section"|heading "|toolbar ")/.test(l)) { continue; }
		const text = l.match(/^text: (.*)$/);
		if (text && out.length && out[out.length - 1].includes(`"${text[1].trim()}"`)) { continue; }
		out.push(l);
	}
	return out.join(' | ');
}

/** One line of at most 160 characters. */
export function cut(text: string): string {
	const one = text.replace(/\s+/g, ' ').trim();
	return one.length > 160 ? one.slice(0, 157) + '...' : one;
}

// ---- Command lines -------------------------------------------------------------

export interface Parsed { session: string; flags: Record<string, string | true>; rest: string[] }

/**
 * Parses --flag VALUE, --flag=VALUE and bare --switch; values follow the flags
 * listed. Positional arguments beyond `most` are a usage error (exit 2), so a
 * stray word is refused rather than typed or run; `most` is a count, or a count
 * per command word (the first positional, counted too); where `most` is 0 the
 * error says the command takes none (takesNone). A command word not
 * listed is left to the command. A flag that is neither in `withValue` nor in
 * `switches` (the flags that take no value; --help always counts) is a usage
 * error too, so a misspelled flag (--clera, --usr) is refused rather than
 * ignored, and so is a value flag with no value (last on the line, --flag= or
 * --flag ''): read as '', it would act like the flag left out.
 */
export function parse(argv: string[], withValue: string[], most: number | Record<string, number> = 0, switches: string[] = []): Parsed {
	const flags: Record<string, string | true> = {};
	const rest: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--') { rest.push(...argv.slice(i + 1)); break; }
		if (a === '-h') { flags.help = true; continue; }
		// A shell that does not split a variable (zsh) can pass a flag and its value as one
		// argument; that is never a command word, so say what happened.
		if (/^--[\w-]+\s/.test(a)) { throw new Exit(2, { ok: false, error: `${JSON.stringify(a)} is one argument; pass the flag and its value as two (or --flag=value)` }); }
		const m = a.match(/^--([\w-]+)(?:=(.*))?$/);
		if (!m) { rest.push(a); continue; }
		if (m[2] !== undefined) { flags[m[1]] = m[2]; } else if (withValue.includes(m[1])) { flags[m[1]] = i + 1 < argv.length ? argv[++i] : true; } else { flags[m[1]] = true; }
	}
	if (!flags.help) {
		const known = [...withValue, ...switches.filter(f => f !== 'help')];
		const unknown = Object.keys(flags).find(f => !known.includes(f));
		if (unknown) { throw new Exit(2, { ok: false, error: `unknown flag --${unknown}; it takes ${known.map(f => `--${f}`).join(', ')} (see --help)` }); }
		const bare = withValue.find(f => flags[f] === true || flags[f] === '');
		if (bare) { throw new Exit(2, { ok: false, error: `--${bare} needs a value` }); }
	}
	const max = typeof most === 'number' ? most : most[rest[0]] ?? Infinity;
	if (!flags.help && rest.length > max) { throw new Exit(2, { ok: false, error: max === 0 ? takesNone(rest[0], [...withValue, ...switches.filter(f => f !== 'help')]) : `unexpected argument ${JSON.stringify(rest[max])} after ${JSON.stringify(rest.slice(0, max).join(' '))}; see --help for the arguments and flags it takes` }); }
	const session = String(flags.session ?? process.env.PW_SESSION ?? '');
	return { session, flags, rest };
}

/**
 * The error for an argument given to a command that takes none (notifications.sh
 * list): names the flags, the script's first Usage line and what its header says
 * it does. check.ts holds every dp.ts command to a .sh of its name.
 */
function takesNone(word: string, flags: string[]): string {
	const script = `${process.argv[2]}.sh`;
	const head = header(join(here, script));
	const first = head.match(/^\s+scripts\/(\S+\.sh\b.*)$/m)?.[1].trim();
	const does = head.replace(/\s+/g, ' ').match(/^.*?\.(?=\s|$)/)?.[0];
	return `unexpected argument ${JSON.stringify(word)}: ${script} takes no command or other argument, only flags (${flags.map(f => `--${f}`).join(', ')}); its first Usage line, "${first}", does what its --help opens with: "${does}"`;
}

/** A script's header: the comment block under its #! line, without the "# ". */
export function header(file: string): string {
	const lines = readFileSync(file, 'utf8').split('\n').slice(1);
	return lines.slice(0, lines.findIndex(l => !l.startsWith('#'))).map(l => l.replace(/^# ?/, '')).join('\n') + '\n';
}

/**
 * Prints a .sh file's header, the one place its help lives, and ends the
 * command. Every --help goes through here: a dp.ts command calls it, and a
 * bash script's -h|--help case runs `node dp.ts help "$0"`.
 */
export function usage(script: string): never {
	process.stdout.write(header(join(here, basename(script))));
	throw new Exit(0, '');
}

/**
 * Refuses a command word the helper does not have (exit 2), before any page
 * call, with an error that names the word and lists the commands. `commands`
 * are as the error lists them, each with what it takes ('tab NAME'). A word
 * that a command starts with, or that starts with a command ("sessio",
 * "plot"), names that command.
 */
export function commandWord(cmd: string, commands: string[]): void {
	if (!commands.some(c => c.split(' ')[0] === cmd)) { notACommand(cmd, commands); }
}

/** The usage error commandWord throws, for a `default:` branch that has only unknown words left. */
export function notACommand(cmd: string, commands: string[]): never {
	const words = commands.map(c => c.split(' ')[0]);
	const near = cmd.length > 2 ? words.filter(w => w.startsWith(cmd) || cmd.startsWith(w)) : [];
	const hint = near.length ? `the nearest is ${near.join(' or ')}` : '';
	const list = commands.length > 1 ? `${commands.slice(0, -1).join(', ')} or ${commands[commands.length - 1]}` : commands.join('');
	throw new Exit(2, { ok: false, error: `${JSON.stringify(cmd)} is not a command${hint ? `: ${hint}` : ''}; the commands: ${list}` });
}

/** Blocks for this many seconds, between two page calls. */
export function pause(seconds: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);
}

/**
 * A flag's value in seconds, or the default when it is absent. Anything but a
 * positive number is a usage error (exit 2): Number() reads "abc" as NaN and ""
 * as 0, and a wait bounded by either ends before it starts.
 */
export function seconds(p: Parsed, flag: string, fallback: number): number {
	return secondsOf(p.flags[flag], `--${flag}`, fallback);
}

/**
 * The same check for a duration given as a positional argument (`wait N SECS`):
 * `name` is how the error names it. Call it before anything is done, so a bad
 * value is refused with nothing changed.
 */
export function secondsOf(v: string | true | undefined, name: string, fallback: number): number {
	if (v === undefined) { return fallback; }
	const n = typeof v === 'string' && /^\s*\d*\.?\d+\s*$/.test(v) ? Number(v) : NaN;
	if (!(n > 0)) { throw new Exit(2, { ok: false, error: `${name} must be a positive number of seconds, not ${JSON.stringify(v === true ? '' : v)}` }); }
	return n;
}

/**
 * A flag that counts something (rows, a match, a window), or the default when
 * it is absent. Anything but a whole number from `from` (1, or 0 where 0 means
 * "all") is a usage error (exit 2): Number() reads "abc" as NaN and "" as 0,
 * which read as the flag left out, and a negative or fractional count reaches
 * the page as an index that is not there. `what` says what it counts, as in
 * "--rows must be how many rows to read: a whole number from 1".
 */
export function count(p: Parsed, flag: string, fallback: number, from: 0 | 1, what: string): number {
	return countOf(p.flags[flag], `--${flag}`, fallback, from, what);
}

/**
 * The same check for a count given as a positional argument (`select N`):
 * `name` is how the error names it, and with no `fallback` the argument is
 * required. Call it before anything is done, so a bad value is refused with
 * nothing changed; "0" for a 1-based N would reach the page as nth(-1), which
 * Playwright reads as the last match.
 */
export function countOf(v: string | true | undefined, name: string, fallback: number | undefined, from: 0 | 1, what: string): number {
	if (v === undefined && fallback !== undefined) { return fallback; }
	if (typeof v !== 'string' || !/^\d+$/.test(v) || Number(v) < from) { throw new Exit(2, { ok: false, error: `${name} must be ${what}: a whole number from ${from}${from ? '' : ' (0 for all)'}, not ${v === undefined ? 'left out' : JSON.stringify(v === true ? '' : v)}` }); }
	return Number(v);
}

export function language(p: Parsed): 'python' | 'r' {
	const l = String(p.flags.language ?? '').toLowerCase();
	if (l !== 'python' && l !== 'r') { throw new Exit(2, { ok: false, error: '--language must be python or r' }); }
	return l;
}

