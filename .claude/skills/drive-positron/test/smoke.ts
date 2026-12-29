/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

// drive-positron's smoke test: launches one Positron on a copy of fixture/,
// runs every helper once through its .sh, as an agent would, and checks the
// JSON. From the repo root (needs a built checkout, R, and the positron-python
// venv; about 14 minutes, --quick about 2):
//
//   node .claude/skills/drive-positron/test/smoke.ts [--web] [--quick] [--until NAME [--from-start]] [--results FILE] [--keep] [-- APP ARGS...]
//   node .claude/skills/drive-positron/test/smoke.ts --list
//
// --web runs the cases on Positron Web (launch.sh --web) instead of the
// desktop app; it needs a web license (see launch.sh --help).
// --quick runs only the cases marked quick: one happy path per helper, and
// the cases they stand on. --keep leaves the instance running at the end and
// prints how to stop it.
// Each `// ----` section is a group (`groups` below). Its cases lean on the
// state the earlier sections built, so a group run starts with a short setup
// that builds it. --until NAME runs NAME's group: the setup, then the group's
// cases through NAME. --from-start runs every case through NAME instead, for a
// failure that needs an earlier section's state.
// The full run skips the setups.
// --list prints every case's name and group as JSON, and launches nothing.
// --results FILE writes every case's status, command and problem as JSON
// (SmokeResults in smoke-lib.ts), for heal/.
// Arguments after `--` go to the app through launch.sh (CI passes
// --no-sandbox and software-GL flags there).
// Prints one line per case (PASS, FAIL, or KNOWN for a failure listed in a
// case's `known`) and exits 1 on any FAIL. The instance is always stopped.

import { spawn, spawnSync } from 'child_process';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { playwrightCli, samePath } from '../scripts/dp-lib.ts';
import { launchFixture, stopFixture, type App } from './fixture-app.ts';
import { firstRow, groupIds, nameWords, flagValue, selectCases, SMOKE_ROOT, SMOKE_SESSION, threwResult, type Group, type SmokeResults } from './smoke-lib.ts';

const test = dirname(fileURLToPath(import.meta.url));
const scripts = resolve(test, '../scripts');
const repo = resolve(test, '../../../..');
const SESSION = SMOKE_SESSION;
const root = SMOKE_ROOT;
const ws = join(root, 'ws');
const dash = process.argv.indexOf('--');
const own = process.argv.slice(0, dash < 0 ? undefined : dash);
const keep = own.includes('--keep');
const quickOnly = own.includes('--quick');
const web = own.includes('--web');
const flag = (name: string) => {
	const v = flagValue(own, name);
	if (v instanceof Error) { console.log(v.message); process.exit(2); }
	return v;
};
const until = flag('--until');
const fromStart = own.includes('--from-start');
const resultsFile = flag('--results');
const appArgs = dash < 0 ? [] : process.argv.slice(dash + 1);

type Json = { ok?: boolean; error?: string; [key: string]: any };
interface Out { code: number; json: Json | null; text: string; stderr: string }
interface Case {
	name: string;
	/** The .sh and its arguments, without --session; a function to use what earlier cases found. */
	run: string[] | (() => string[]);
	/** Sets up the state the case needs, before `run`; returns what went wrong, which fails the case without running it. */
	before?: () => string | undefined;
	stdin?: string;
	/** A failure case: it must exit non-zero with ok:false and an error (or a message on stderr). */
	fail?: boolean;
	/** Returns what is wrong with a result (a failure case's too), or nothing. */
	check?: (o: Out) => string | undefined | false;
	/** Milliseconds to wait first, for something the previous case started. */
	wait?: number;
	/** Tries again, up to this many times 3 s apart, while the failure matches retryOn (something still on its way). */
	retry?: number;
	retryOn?: RegExp;
	/** A failure we know about and have not fixed: shown as KNOWN with this reason, not FAIL. */
	known?: string;
	/** Counts the failure as known only when its problem matches this; any other failure is FAIL. */
	knownWhen?: RegExp;
	/** In the --quick run: a helper's one happy path, or a case one of those stands on. */
	quick?: boolean;
}

const found: Record<string, string> = {};
/** A string as it is, a list of strings one per line, anything else as JSON. */
const flat = (what: unknown) => typeof what === 'string' ? what : Array.isArray(what) && what.every(x => typeof x === 'string') ? what.join('\n') : JSON.stringify(what ?? '');
const includes = (what: unknown, needle: string) => flat(what).includes(needle) ? undefined : `expected ${JSON.stringify(needle)} in ${JSON.stringify(flat(what).slice(0, 300))}`;
/** The run's action log, where every action and reading leaves a line. */
const logged = (needle: string) => { const f = join(root, 'actions.log'); return includes(existsSync(f) ? readFileSync(f, 'utf8').split('\n').slice(-20) : '', needle); };
const keys = (j: Json | null, ...ks: string[]) => { const miss = ks.filter(k => !(j && k in j)); return miss.length ? `missing keys: ${miss.join(', ')}` : undefined; };
/**
 * Positron Web names its user data with no authority, so a user settings file changed on disk never
 * reaches the window, and settings.sh refuses --user there; the Settings editor then shows nothing modified.
 */
const webUserSettings = web ? 'Positron Web never picks up its user settings file changed on disk, so settings.sh refuses --user there' : undefined;
/** On the Windows runner the R completion list never fills; a Windows machine with the daily build fills it. */
const rCompletionsStuck = process.platform === 'win32' ? '#17711: on the Windows CI runner the R completion list stays on "Loading..."; a Windows machine with the daily shows it in under 1 s' : undefined;
/**
 * On a Windows runner the only Python rows with a description are conda base, which the picker lists
 * twice (#17690), so the name copied from it matches 2 rows and start-session rightly refuses it.
 */
const condaTwice = process.platform === 'win32' ? '#17690: the picker lists conda base twice on Windows, so its copied name matches 2 rows' : undefined;

/** Started a session of the interpreter that found.copied names. */
const startedCopied = (o: Out) => (o.json!.started !== true && `not started: ${o.json!.error}`) || (!found.copied.startsWith(`${o.json!.runtime} (`) && `started ${o.json!.runtime}, not ${found.copied}`);
/** start-session started the interpreter whose picker path holds part. */
const startedAt = (o: Out, part: string) => (o.json!.started !== true && `not started: ${o.json!.error} ${JSON.stringify(o.json!.paths)}`) || includes(o.json!.path, part);
/** A runtime picker row as "shown" writes it is a Python one: its label ("Python 3.12.3") or description ("uv: ws (Python 3.14.7)") leads with Python. */
const pythonRow = (x: string) => /^Python |\(Python /.test(x);
/** The plot shown is thumbnail n's. */
const showsThumbnail = (o: Out, n: number) => o.json!.plot?.name !== o.json!.filmstrip?.[n - 1]?.name && `shows ${o.json!.plot?.name}, thumbnail ${n} is ${o.json!.filmstrip?.[n - 1]?.name}`;
/** Says the editor area is hidden and names analysis.R open in it, the active tab. */
const editorAreaHidden = (o: Out) => includes(o.json!.error, 'the editor area is hidden') || includes(o.json!.error, 'analysis.R (active)');

/** Says one traceback in the console is collapsed. */
const oneCollapsed = (o: Out) => includes(o.stderr, '1 traceback is collapsed');

const cases: Case[] = [
	// ---- Palette, sessions, consoles
	{ name: 'palette-run dry run', quick: true, run: ['palette-run.sh', '--dry-run', 'Interpreter: Start New Console Session'], check: o => o.json?.chosen !== 'Interpreter: Start New Console Session' && 'wrong row chosen' },
	{ name: 'palette-run unknown command', run: ['palette-run.sh', 'Smoke: No Such Command'], fail: true },
	{ name: 'palette-run misspelled flag is a usage error', run: ['palette-run.sh', '--dryrun', 'Smoke: No Such Command'], fail: true, check: o => (o.code !== 2 && `exit ${o.code}`) || includes(o.json!.error, 'unknown flag --dryrun') },
	// One Python session (the workspace's .venv) and no console tabs: --name must still match it. The workspace's
	// analysis.R starts R beside it, and the first recommendation (R, or Python) is the active one, so name the language.
	{ name: 'console-read the only Python session', quick: true, run: ['console-read.sh', '--language', 'python', '--prompt'], check: o => (!/\(python-[0-9a-f]+\)/.test(o.stderr) && `no python session id in ${o.stderr}`) || void (found.first = o.stderr.match(/\(python-([0-9a-f]+)\)/)![1]) },
	{ name: 'console-run only session, wrong --name', run: ['console-run.sh', '--language', 'python', '--name', 'no-such-session', 'x'], fail: true },
	{ name: 'console-run only session, bare id --name', quick: true, run: () => ['console-run.sh', '--language', 'python', '--name', found.first, '--capture', 'print("only", 6 * 7)'], check: o => includes(o.json!.output, 'only 42') },
	// The workspace's .R files may have started R already: either way one R session, with its id. --name is the picker's first R, since an image can have several.
	{ name: 'start-session r', quick: true, run: () => ['start-session.sh', '--language', 'r', '--name', found.rName], check: o => keys(o.json, 'started', 'sessionId', 'session') || (!/^r-/.test(o.json!.sessionId) && 'sessionId is not r-*') || void (found.r = o.json!.sessionId) },
	{ name: 'start-session python, one open already', run: () => ['start-session.sh', '--language', 'python', '--name', found.pyName], check: o => (o.json!.started !== false && 'started another') || (o.json!.sessionId !== `python-${found.first}` && `sessionId ${o.json!.sessionId}`) },
	{ name: 'start-session python --new', run: () => ['start-session.sh', '--language', 'python', '--name', found.pyName, '--new'], check: o => keys(o.json, 'runtime', 'sessionId') || (o.json!.started !== true && 'not started') || (!/^python-/.test(o.json!.sessionId) && 'sessionId is not python-*') || (o.json!.sessionId === `python-${found.first}` && 'the old session') || void (found.py = o.json!.sessionId) },
	{ name: 'panel sessions', run: ['panel.sh', 'sessions'], check: o => (o.json!.sessions?.filter((x: Json) => x.language === 'python').length !== 2 && `python sessions: ${JSON.stringify(o.json!.sessions)}`) || (!o.json!.sessions?.some((x: Json) => x.id === found.r && x.language === 'r') && 'no r session') || (o.json!.sessions?.filter((x: Json) => x.active).length !== 1 && 'not one active') },
	{ name: 'panel --session empty is a usage error, logged', run: ['panel.sh', 'sessions', '--session', ''], fail: true, check: o => (o.code !== 2 && `exit ${o.code}`) || includes(o.json?.error, '--session needs a value') || logged('panel.sh -s=net1: FAILED sessions: --session needs a value') },
	{ name: 'panel tabs is not a command, logged', run: ['panel.sh', 'tabs'], fail: true, check: o => (o.code !== 2 && `exit ${o.code}`) || includes(o.json?.error, '"tabs" is not a command: the nearest is tab;') || logged('panel.sh -s=net1: FAILED tabs: "tabs" is not a command') },
	{ name: 'panel sessio names the nearest command', run: ['panel.sh', 'sessio'], fail: true, check: o => (o.code !== 2 && `exit ${o.code}`) || includes(o.json?.error, '"sessio" is not a command: the nearest is sessions') },
	{ name: 'start-session bad language', run: ['start-session.sh', '--language', 'julia'], fail: true },
	// The workspace's interpreter can lead its row with its environment ("uv: ws (Python 3.14.7)"): it is listed too.
	{ name: 'start-session --name no row matches lists the language rows', run: ['start-session.sh', '--language', 'python', '--name', 'no-such-interpreter', '--new', '--timeout', '5'], fail: true, check: o => includes(o.json!.error, 'matches no Python interpreter the picker could pick') || (!o.json!.shown?.length && 'no rows shown') || (o.json!.shown.some((x: string) => !pythonRow(x)) && `not only Python rows: ${JSON.stringify(o.json!.shown)}`) || (!o.json!.shown.some((x: string) => found.pyName.split(' ').every(w => x.includes(w))) && `no row for ${found.pyName} in shown: ${JSON.stringify(o.json!.shown)}`) || void (found.pyRows = String(o.json!.shown.length)) },
	// The picker's own action row (Create Python Environment) is not an interpreter, so --name never matches it.
	{ name: 'start-session --name of an action row matches no interpreter', run: ['start-session.sh', '--language', 'python', '--name', 'Create Python Environment', '--new', '--timeout', '5'], fail: true, check: o => includes(o.json!.error, 'matches no Python interpreter the picker could pick') },
	// No --name and several Python interpreters: the first in picker order (Suggested leads) starts, and the rest are named.
	// A machine with one Python (as the case above listed) starts it with no picked/others.
	{ name: 'start-session several interpreters match takes the first and names the others', run: ['start-session.sh', '--language', 'python', '--new'], check: o => keys(o.json, 'runtime', 'sessionId') || (Number(found.pyRows) > 1 && (keys(o.json, 'picked', 'others') || ((!pythonRow(o.json!.picked) && `picked ${o.json!.picked}`) || (o.json!.others?.some((x: string) => !pythonRow(x)) && `others: ${JSON.stringify(o.json!.others)}`) || logged(`start-session.sh -s=net1: ${o.json!.runtime} (first of: `)))) || void (found.pyFirst = o.json!.sessionId) },
	{ name: 'panel delete-session the first-match session', run: () => ['panel.sh', 'delete-session', found.pyFirst], check: o => !o.json!.deleted && `not deleted: ${JSON.stringify(o.json)}` },
	// A menu item that opens a quick pick closes its menu: the click still names the quick pick as what opened.
	{ name: 'ui click Quick Launch Session (opens its menu)', run: ['ui.sh', 'click', 'button', 'Quick Launch Session...'], check: o => includes(o.json!.opened, 'a menu: read it with ui.sh read menu') },
	{ name: 'ui click Start Another... in the menu names the quick pick it opens', run: ['ui.sh', 'click', 'menuitem', 'Start Another...', '--in', 'menu'], check: o => includes(o.json!.opened, 'a quick pick: read it with ui.sh read quickpick') },
	{ name: 'palette-run dry run closes the session quick pick', run: ['palette-run.sh', '--dry-run', 'Interpreter: Start New Console Session'], check: o => o.json?.chosen !== 'Interpreter: Start New Console Session' && 'wrong row chosen' },
	// Switching the active console without running code: by language, name or id, never two.
	{ name: 'panel console python (two match)', run: ['panel.sh', 'console', 'python'], fail: true, check: o => includes(o.json!.error, '2 consoles match') || logged('panel.sh -s=net1: FAILED console python: 2 consoles match') },
	{ name: 'panel console r', quick: true, run: ['panel.sh', 'console', 'r'], check: o => (o.json!.id !== found.r && `id ${o.json!.id}`) || (!o.json!.already && !o.json!.was && 'neither already nor was') },
	{ name: 'console-read with no flags reads the active console', run: ['console-read.sh', '--prompt'], check: o => includes(o.stderr, `(${found.r})`) },
	{ name: 'panel console by bare id', run: () => ['panel.sh', 'console', found.first], check: o => (o.json!.id !== `python-${found.first}` && `id ${o.json!.id}`) || logged(`panel.sh -s=net1: console ${found.first} -> active`) },
	{ name: 'console-run r --capture', run: ['console-run.sh', '--language', 'r', '--capture', 'cat("smoke", 6 * 7, "\\n")'], check: o => keys(o.json, 'sessionId', 'switched', 'busy', 'echoed', 'output') || includes(o.json!.output, 'smoke 42') },
	{ name: 'console-run python --capture (stdin)', run: () => ['console-run.sh', '--language', 'python', '--name', found.py, '--capture'], stdin: 'print("smoke", 6 * 7)\n', check: o => o.json!.sessionId !== found.py ? 'ran in another session' : includes(o.json!.output, 'smoke 42') },
	{ name: 'console-read r --tail', run: ['console-read.sh', '--language', 'r', '--tail', '5'], check: o => includes(o.text, 'smoke 42') },
	// --after prefers the command's own echo over a later command that holds the same text.
	{ name: 'console-run r a longer command', run: ['console-run.sh', '--language', 'r', '--capture', 'cat("smoke", 6 * 7, "\\n"); cat("later\\n")'], check: o => includes(o.json!.output, 'later') },
	{ name: 'console-read r --after the echo', run: ['console-read.sh', '--language', 'r', '--after', 'cat("smoke", 6 * 7, "\\n")', '--tail', '0'], check: o => includes(o.stderr, 'exactly the text') || includes(o.text.split('\n')[0], 'smoke 42') },
	{ name: 'console-read r --after no match', run: ['console-read.sh', '--language', 'r', '--after', 'smoke-no-such-text'], fail: true },
	// An empty value is a usage error, not the flag left out (which reads the active console).
	// A Python error's traceback is collapsed: console-read says so, and --expand shows its frames.
	{ name: 'console-run python error', run: () => ['console-run.sh', '--language', 'python', '--name', found.py, '--capture', 'def smoke_boom():\n    raise ValueError("smoke-boom")\n\nsmoke_boom()'], check: o => includes(o.json!.output, 'smoke-boom') },
	{ name: 'console-read traceback collapsed', run: () => ['console-read.sh', '--name', found.py, '--tail', '3'], check: oneCollapsed },
	// A read marks the consoles stacked under the active one aria-hidden: the mark must not outlast it, or the console
	// brought to the front next hides its Show Traceback from console-read.
	{ name: 'console-read traceback collapsed after a read stacked it', before: stackErrorConsoleForARead, run: () => ['console-read.sh', '--name', found.py, '--tail', '3'], check: oneCollapsed },
	{ name: 'console-read --expand', run: () => ['console-read.sh', '--name', found.py, '--expand', '--tail', '6'], check: o => includes(o.stderr, 'expanded 1 traceback') || includes(o.text, 'raise ValueError("smoke-boom")') },
	// Blank rows read as drawn: innerText doubled them at every block's edge.
	{ name: 'console-run python blank rows', run: () => ['console-run.sh', '--language', 'python', '--name', found.py, '--capture', 'print("blank-a\\n\\n\\nblank-b")'], check: o => o.json!.output !== 'blank-a\n\n\nblank-b' && `output ${JSON.stringify(o.json!.output)}` },
	{ name: 'console-read blank rows', run: () => ['console-read.sh', '--name', found.py, '--tail', '5'], check: o => includes(o.text, 'blank-a\n\n\nblank-b\n') },
	// A state on screen for a moment: watch samples in the page while another call acts.
	{ name: 'ui watch Console while R prints', run: () => { background(['console-run.sh', '--language', 'r', 'Sys.sleep(1); cat("smoke-watch-seen\\n")']); return ['ui.sh', 'watch', 'Console', '--for', '4', '--every', '50']; }, check: o => (!(o.json!.changes > 0) && 'no change seen') || includes(o.json!.states, '+ smoke-watch-seen') || logged('ui.sh -s=net1: read watch Console for 4 s:') },
	{ name: 'ui watch missing view', run: ['ui.sh', 'watch', 'No Such View', '--for', '1'], fail: true },
	{ name: 'ui watch --for too long', run: ['ui.sh', 'watch', 'Console', '--for', '999'], fail: true },
	// A restart of a busy session asks first, in a toast: palette-run reports it.
	{ name: 'console-run python sleeps (busy)', run: () => ['console-run.sh', '--language', 'python', '--name', found.py, 'import time; time.sleep(6)'] },
	{ name: 'palette-run restart while busy (toast)', run: ['palette-run.sh', 'Interpreter: Restart Active Interpreter Session'], check: o => includes(o.json!.notification, 'The runtime is busy') || logged('-> toast Warning: The runtime is busy') },
	{ name: 'notifications click No (keep it running)', run: ['notifications.sh', '--click', 'No', '--match', 'runtime is busy'], check: o => o.json!.clicked !== 'No' && `clicked ${o.json!.clicked}` },
	{ name: 'shot the active console', run: ['shot.sh', '--view', 'active console', 'smoke-console.png'], check: o => !existsSync(o.text.trim()) && `no file ${o.text.trim()}` || logged('screenshot smoke-console.png of the active console') },
	{ name: 'shot --crop the active console', run: ['shot.sh', '--crop', '--view', 'active console', 'smoke-crop.png'], check: o => o.text.trim().split('\n').find(p => !existsSync(p)) && `no file ${o.text.trim()}` || logged('crop smoke-crop.crop.png') },
	{ name: 'shot --crop with no region is a usage error', run: ['shot.sh', '--crop', 'smoke-no-region.png'], fail: true },
	{ name: 'shot --view missing view', run: ['shot.sh', '--view', 'No Such View', 'smoke-none-view.png'], fail: true },
	{ name: 'shot --view with no value is a usage error', run: ['shot.sh', 'smoke-no-view.png', '--view'], fail: true, check: o => (o.code !== 2 && `exit ${o.code}`) || includes(o.json!.error, '--view needs a value') },
	// Last in the section, since it starts a third Python session: a row of "shown", parentheses and all, is a --name that starts that row.
	// A --name that several Python interpreters fit lists them in "shown" rather than starting one.
	{
		name: 'start-session --name several match lists Python rows with a description', run: ['start-session.sh', '--language', 'python', '--name', 'Python', '--new', '--timeout', '5'], fail: true,
		check: o => {
			const row = (o.json!.shown ?? []).find((x: string) => /^.+ \((?!.*running)Python .+\)$/.test(x));
			return row ? void (found.copied = row) : `no Python row with a description that is not running in shown: ${JSON.stringify(o.json!.shown)}`;
		},
	},
	{ name: 'start-session --name copied whole from a "shown" row starts it', run: () => ['start-session.sh', '--language', 'python', '--name', found.copied, '--new'], check: startedCopied, known: condaTwice, knownWhen: / interpreters match --name / },
	// Now running, so its picker row reads "(... \u00B7 running)": the same --name still starts it.
	{ name: 'start-session --name of a running interpreter starts another', run: () => ['start-session.sh', '--language', 'python', '--name', found.copied, '--new'], check: startedCopied, known: condaTwice, knownWhen: / interpreters match --name / },
	// The path under a picker row counts as part of it: the workspace's ws/.venv names its interpreter.
	{ name: 'start-session --name part of a path starts that interpreter', run: ['start-session.sh', '--language', 'python', '--name', join('ws', '.venv'), '--new'], check: o => startedAt(o, join('ws', '.venv')) },

	// ---- Editor and breakpoints
	{ name: 'open-file analysis.R', quick: true, run: ['open-file.sh', 'analysis.R'], check: o => o.json!.activeTab !== 'analysis.R' && `active tab ${o.json!.activeTab}` },
	{ name: 'open-file missing file', run: ['open-file.sh', 'missing.R'], fail: true },
	{ name: 'editor goto 4', quick: true, run: ['editor.sh', 'goto', '4'], check: o => ((o.json!.line !== 4 || o.json!.tab !== 'analysis.R') && `at ${o.json!.tab}:${o.json!.line}`) || logged('go to line 4 in analysis.R -> cursor 4:1') },
	{ name: 'editor cursor', run: ['editor.sh', 'cursor'], check: o => keys(o.json, 'tab', 'line', 'column') || (o.json!.line !== 4 && `line ${o.json!.line}`) || logged('editor.sh -s=net1: read analysis.R 4:1') },
	// A failure leaves its line in the action log, the evidence for a negative check.
	{ name: 'editor goto past the end', run: ['editor.sh', 'goto', '999'], fail: true, check: () => logged('editor.sh -s=net1: FAILED goto 999: ') },
	// Go to Line puts a column past the line's end at its end: that is a failure, and says how long the line is.
	{ name: 'editor goto past the line end', run: ['editor.sh', 'goto', '2:80'], fail: true, check: o => includes(o.json!.error, 'has only 35 characters') },
	// Go to Line counts an emoji or CJK character as 2 columns, the status bar as 1: the cursor still lands on the column asked for.
	// 1:5 is right after both, where the first correction lands inside the second one and does not move the cursor.
	{ name: 'editor type wide characters', run: ['editor.sh', 'type', '--at', '1:1', '# \u{1F600}\u6F22 ab '], check: o => includes(o.json!.text, '# \u{1F600}\u6F22 ab # drive-positron') },
	{ name: 'editor goto a column after wide characters', run: ['editor.sh', 'goto', '1:5'], check: o => o.json!.column !== 5 && `column ${o.json!.column}` },
	{ name: 'editor undo the wide characters', run: ['editor.sh', 'key', 'ControlOrMeta+z'], check: o => String(o.json!.text).includes('ab') && `text ${o.json!.text}` },
	{ name: 'editor type --at', run: ['editor.sh', 'type', '--at', '1:1', '# smoke-at '], check: o => (o.json!.actedAt !== '1:1' && `acted at ${o.json!.actedAt}`) || includes(o.json!.text, '# smoke-at # drive-positron') },
	{ name: 'editor key reports where', run: ['editor.sh', 'key', 'End'], check: o => (o.json!.actedAt !== '1:12' && `acted at ${o.json!.actedAt}`) },
	// A key with nowhere to go is a no-op, said so; one that should select and selects nothing fails.
	{ name: 'editor key End at the line end', run: ['editor.sh', 'key', 'End'], check: o => (o.json!.changed !== false && `changed ${o.json!.changed}`) || includes(o.json!.note, 'already where it moves to') },
	{ name: 'editor key Shift+End selects nothing', run: ['editor.sh', 'key', 'Shift+End'], fail: true, check: o => includes(o.json!.error, 'selected nothing') },
	{ name: 'editor insert 2', run: ['editor.sh', 'insert', '2', 'smoke_x <- 1'], check: o => (o.json!.at !== '2-2' && `at ${o.json!.at}`) || (o.json!.inserted !== 'smoke_x <- 1' && `inserted ${JSON.stringify(o.json!.inserted)}`) },
	// A trailing line break is not doubled: still one line, and the old line 3 right under it.
	{ name: 'editor insert with a trailing newline', run: ['editor.sh', 'insert', '3', 'smoke_y <- 2\n'], check: o => o.json!.at !== '3-3' && `at ${o.json!.at}` },
	{ name: 'editor read the inserted lines', run: ['editor.sh', 'read', '1:4'], check: o => (o.json!.lines?.['2'] !== 'smoke_x <- 1' || o.json!.lines?.['3'] !== 'smoke_y <- 2' || !String(o.json!.lines?.['4']).startsWith('values <-')) && `lines ${JSON.stringify(o.json!.lines)}` },
	{ name: 'editor insert without text', run: ['editor.sh', 'insert', '2'], fail: true },
	// A deselected activity bar tab with a badge has an empty aria-label, so its name is its icon's and badge's labels: the same text twice.
	{ name: 'palette-run Show Explorer with analysis.R unsaved', run: ['palette-run.sh', 'View: Show Explorer'] },
	{ name: 'palette-run Show Search deselects the badged Explorer tab', run: ['palette-run.sh', 'View: Show Search'] },
	{ name: 'ui click tab E --partial lists the deselected badged tab by name', run: ['ui.sh', 'click', 'tab', 'E', '--partial'], fail: true, check: o => includes(o.json!.matches, ') - 1 unsaved file') },
	// By its plain name too: the badged name runs on past its keys ("Explorer (keys) - 1 unsaved file").
	{ name: 'ui click tab Explorer reaches the deselected badged tab', run: ['ui.sh', 'click', 'tab', 'Explorer'], check: o => includes(o.json!.did, ') - 1 unsaved file') || includes(o.json!.diff, '- 1 unsaved file" [expanded] [selected]') || includes(o.json!.diff, '+ - heading "Explorer" [level=2]') },
	{ name: 'palette-run Show Search deselects the badged Explorer tab again', run: ['palette-run.sh', 'View: Show Search'] },
	{ name: 'ui click a deselected activity bar tab by its badge name', run: () => ['ui.sh', 'click', 'tab', `Explorer (${process.platform === 'darwin' ? '\u21E7\u2318E' : 'Ctrl+Shift+E'}) - 1 unsaved file`], check: o => includes(o.json!.did, ') - 1 unsaved file') },
	{ name: 'palette-run Revert File', run: ['palette-run.sh', 'File: Revert File'] },
	// Language features in R, from Ark: completions, the hover, Go to Definition.
	{ name: 'editor suggest R', run: ['editor.sh', 'suggest', '--at', '7:13'], retry: rCompletionsStuck ? 0 : 3, retryOn: /no completion list|message/, check: o => includes(o.json!.rows, 'sum, {base}, Function') || (o.json!.closed !== true && 'the list is still open') || logged('editor.sh -s=net1: suggest at analysis.R 7:13 ->'), known: rCompletionsStuck, knownWhen: /no completion list or message/ },
	{ name: 'editor hover R', run: ['editor.sh', 'hover', '--at', '7:11'], check: o => includes(o.json!.hover, 'Sum of Vector Elements') || (o.json!.closed !== true && 'the hover is still open') },
	{ name: 'editor definition R', run: ['editor.sh', 'definition', '--at', '7:16'], check: o => (o.json!.line !== 3 && `landed at ${o.json!.tab} ${o.json!.line}`) || includes(o.json!.text, 'double_it <- function') },
	{ name: 'editor definition R, none', run: ['editor.sh', 'definition', '--at', '2:14'], check: o => (o.json!.found !== false && 'found one') || includes(o.json!.message, "No definition found for '3'") },
	{ name: 'editor hover --timeout abc is a usage error', run: ['editor.sh', 'hover', '--at', '1:1', '--timeout', 'abc'], fail: true, check: o => (o.code !== 2 && `exit ${o.code}`) || includes(o.json!.error, '--timeout must be a positive number of seconds') },
	// settings.json opens in a modal editor, which gets no cursor in the status bar; the status bar can still show analysis.R's behind it.
	{ name: 'palette-run Open User Settings (JSON) in a modal editor', run: ['palette-run.sh', 'Preferences: Open User Settings (JSON)'] },
	{ name: 'ui read dialog names the modal editor', run: ['ui.sh', 'read', 'dialog'], check: o => includes(o.json!.tree, 'settings.json') },
	{ name: 'editor cursor with a modal editor in front says so', run: ['editor.sh', 'cursor'], fail: true, check: o => includes(o.json!.error, 'a modal editor is in front (') || includes(o.json!.error, "ui.sh click button 'Open Modal Editor in Main Window' --in dialog") },
	{ name: 'ui close the modal editor', run: ['ui.sh', 'click', 'button', 'Close Modal Editor (Escape)', '--in', 'dialog'], check: o => includes(o.json!.note, 'the dialog closed') },
	{ name: 'editor cursor back in analysis.R after the modal closed', run: ['editor.sh', 'cursor'], check: o => o.json!.tab !== 'analysis.R' && `tab ${o.json!.tab}` },
	{ name: 'debug break analysis.R 4', quick: true, run: ['debug.sh', 'break', 'analysis.R', '4'], check: o => includes(o.json!.breakpoints, 'analysis.R 4') },
	{ name: 'debug state (breakpoint listed)', run: ['debug.sh', 'state'], check: o => includes(o.json!.trees?.Breakpoints, 'analysis.R 4') },
	// A line breakpoint by the label the view shows; the click renames its row.
	{ name: 'debug filter analysis.R 4 off', run: ['debug.sh', 'filter', 'analysis.R 4', 'off'], check: o => (o.json!.checked !== false && 'still checked') || includes(o.json!.renamed, 'Disabled Breakpoint') },
	{ name: 'debug filter analysis.R 4 on', run: ['debug.sh', 'filter', 'analysis.R 4', 'on'], check: o => (o.json!.checked !== true && 'not checked') || logged('check "analysis.R 4" "on" in Breakpoints') },
	{ name: 'debug filter missing row', run: ['debug.sh', 'filter', 'analysis.R 99', 'on'], fail: true },
	{ name: 'debug logpoint beside it', run: ['debug.sh', 'break', 'analysis.R', '4', '--log', 'smoke {1}'], check: o => includes(o.json!.row, 'Logpoint') || includes(o.json!.note, 'already had') },
	// Toggling the line removes both.
	{ name: 'debug break toggles it off', run: ['debug.sh', 'break', 'analysis.R', '4'], check: o => (o.json!.removed !== 'analysis.R:4' && `removed ${o.json!.removed}`) || (!includes(o.json!.breakpoints, 'analysis.R 4') && 'breakpoint still listed') },

	// ---- Debugging R: pause, read, step, continue
	{ name: 'debug wait running, not debugging', run: ['debug.sh', 'wait', 'running', '--timeout', '5'], check: o => o.json!.paused !== false && 'paused' },
	{ name: 'console-run r debugonce', run: ['console-run.sh', '--language', 'r', 'smoke_f <- function(x) { y <- x + 1; y * 2 }; debugonce(smoke_f); smoke_f(20)'] },
	{ name: 'console-read prompt in browser', wait: 2000, run: ['console-read.sh', '--language', 'r', '--prompt'], check: o => o.text.trim() !== 'Browse[1]>' && `prompt is "${o.text.trim()}"` },
	{ name: 'debug wait paused', run: ['debug.sh', 'wait', 'paused', '--timeout', '20'], check: o => includes(o.json!.frame, 'smoke_f') },
	{ name: 'debug state (paused)', run: ['debug.sh', 'state'], check: o => includes(o.json!.trees?.['Call Stack'], 'smoke_f') || includes(o.json!.trees?.['Debug Variables'], 'x = 20') || includes(o.json!.topFrame, 'smoke_f') || keys(o.json, 'selectedFrame') || logged('debug.sh -s=net1: read state: paused at smoke_f') },
	{ name: 'debug step over', run: ['debug.sh', 'step', 'over'], check: o => includes(o.json!.before, 'smoke_f') || (o.json!.before === o.json!.after && 'the Call Stack read the same after') },
	{ name: 'debug step continue', run: ['debug.sh', 'step', 'continue'], check: o => includes(o.json!.before, 'smoke_f') || logged('step continue -> Call Stack before: row "Stack Frame smoke_f') },
	{ name: 'debug wait paused, not debugging', run: ['debug.sh', 'wait', 'paused', '--timeout', '1'], fail: true, check: o => includes(o.json!.error, 'not paused after 1 s') || logged('debug.sh -s=net1: FAILED wait paused: not paused after 1 s') },
	{ name: 'debug wait paused --timeout=1 takes the glued value', run: ['debug.sh', 'wait', 'paused', '--timeout=1'], fail: true, check: o => includes(o.json!.error, 'not paused after 1 s') },
	// Continue from one pause to the next: step reports the view, and claims nothing about it.
	{ name: 'console-run r two browser() pauses', run: ['console-run.sh', '--language', 'r', 'smoke_g <- function(x) { browser(); y <- x + 1; browser(); y * 2 }; smoke_g(20)'] },
	{ name: 'debug wait paused (first browser())', run: ['debug.sh', 'wait', 'paused', '--timeout', '20'], check: o => includes(o.json!.frame, 'smoke_g') },
	{ name: 'debug step continue to the next pause', run: ['debug.sh', 'step', 'continue'], check: o => includes(o.json!.before, 'smoke_g') || (Object.keys(o.json!).join() !== 'ok,did,before,after' && `keys ${Object.keys(o.json!)}`) },
	{ name: 'debug wait paused (second browser())', run: ['debug.sh', 'wait', 'paused', '--timeout', '10'], check: o => includes(o.json!.frame, 'smoke_g') },
	{ name: 'debug step continue to the end', run: ['debug.sh', 'step', 'continue'] },
	{ name: 'debug wait running', run: ['debug.sh', 'wait', 'running', '--timeout', '10'] },

	// ---- Plots, and ui.sh on the Save Plot dialog
	{ name: 'console-run r plot', quick: true, run: ['console-run.sh', '--language', 'r', '--capture', 'plot(1:10, col = "red", pch = 19)'] },
	{ name: 'plots read', quick: true, wait: 1000, run: ['plots.sh', 'read'], check: o => keys(o.json, 'plot', 'zoom', 'toolbar', 'filmstrip', 'devicePixelRatio') || keys(o.json!.plot, 'drawn', 'natural', 'naturalCss', 'box') || (o.json!.blank && 'blank') || (!(o.json!.plot?.pixels?.colours > 1) && 'the image has one colour') || (!/^plot \d+$/.test(o.json!.plot?.name) && `named ${o.json!.plot?.name}`) || logged('plots.sh -s=net1: read Plots: "plot') },
	{ name: 'ui read Plots', quick: true, run: ['ui.sh', 'read', 'Plots'], check: o => includes(o.json!.tree, 'img "plot') },
	{ name: 'ui read missing view', run: ['ui.sh', 'read', 'No Such View'], fail: true },
	{ name: 'ui read of several views, none on screen, says why', run: ['ui.sh', 'read', 'menu', 'dialog'], fail: true, check: o => includes(o.json!.error, 'none of these views is on screen: no menu is open | no dialog is open') },
	{ name: 'ui click in a menu, none open, names the call that opens one', run: ['ui.sh', 'click', 'menuitem', 'Move To', '--in', 'menu'], fail: true, check: o => includes(o.json!.hint, 'ui.sh click ROLE NAME --right') },
	{ name: 'plots zoom 50%', run: ['plots.sh', 'zoom', '50%'], check: o => (o.json!.zoom !== '50%' && `zoom ${o.json!.zoom}`) || logged('plots.sh -s=net1: zoom 50% -> Plots: "plot') },
	// A toast comes a moment after the click and closes within seconds: the click reports it.
	{ name: 'ui click Copy Plot (toast)', quick: true, run: ['ui.sh', 'click', 'button', 'Copy Plot to Clipboard', '--in', 'Plots'], check: o => (!o.json!.notification && `no notification: ${JSON.stringify(o.json)}`) || logged('-> toast Info: Plot copied') },
	// The plot copied is on the machine's clipboard; macOS only, and says so elsewhere.
	{ name: 'clipboard read --image', quick: true, run: ['clipboard.sh', 'read', '--image', 'smoke-clip.png'], fail: process.platform !== 'darwin', check: o => process.platform === 'darwin' ? (!(o.json!.image?.width > 0) && `image ${JSON.stringify(o.json!.image)}`) || (!existsSync(String(o.json!.image?.path)) && 'no file') : includes(o.json!.error, 'macOS only') },
	{ name: 'clipboard read --image, file exists', run: ['clipboard.sh', 'read', '--image', 'smoke-clip.png'], fail: true },
	{ name: 'plots save --format PDF', run: ['plots.sh', 'save', '--format', 'PDF'], check: o => includes(o.json!.tree, 'button "Format": PDF') },
	// Any helper that fails with a modal dialog open names the dialog.
	{ name: 'palette-run with the dialog open', run: ['palette-run.sh', '--dry-run', 'View: Show Explorer'], fail: true, check: o => includes(o.json!.error, 'Save Plot') || keys(o.json, 'dialogs') },
	{ name: 'ui read dialog', run: ['ui.sh', 'read', 'dialog'], check: o => includes(o.json!.tree, 'textbox "Name"') },
	{ name: 'ui fill Name', run: ['ui.sh', 'fill', 'Name', 'smoke_plot', '--in', 'dialog'], check: o => includes(o.json!.diff, 'smoke_plot') || includes(o.json!.did, 'fill textbox "Name"') },
	{ name: 'ui type into Name', run: ['ui.sh', 'type', '_x', '--in', 'dialog'], check: o => includes(o.json!.diff, 'smoke_plot_x') },
	{ name: 'ui choose Format SVG', run: ['ui.sh', 'choose', 'button', 'Format', 'SVG', '--in', 'dialog'], check: o => (o.json!.chose !== 'SVG' && `chose ${o.json!.chose}`) || (!o.json!.changed && 'changed is not true') || includes(o.json!.trigger, 'PDF -> SVG') },
	// The Format popup is a dialog of buttons; read menu shows it, and click menuitem reaches its items.
	{ name: 'ui click Format (popup)', run: ['ui.sh', 'click', 'button', 'Format', '--in', 'dialog'], check: o => includes(o.json!.opened, 'a menu: read it with ui.sh read menu') },
	{ name: 'ui read menu (popup)', run: ['ui.sh', 'read', 'menu'], check: o => includes(o.json!.tree, 'PNG') },
	{ name: 'ui click menuitem PNG in the popup', run: ['ui.sh', 'click', 'menuitem', 'PNG', '--in', 'menu'], check: o => includes(o.json!.note, 'closed') },
	{ name: 'ui choose missing item', run: ['ui.sh', 'choose', 'button', 'Format', 'BMP', '--in', 'dialog'], fail: true },
	{ name: 'ui click missing button', run: ['ui.sh', 'click', 'button', 'No Such Button', '--in', 'dialog'], fail: true },
	{ name: 'ui click Cancel', run: ['ui.sh', 'click', 'button', 'Cancel', '--in', 'dialog'], check: o => includes(o.json!.note, 'closed') },
	// A second plot: prev and next step between them, each logged with the plot it left.
	{ name: 'console-run r plot 2', run: ['console-run.sh', '--language', 'r', '--capture', 'plot(1:5, col = "blue", pch = 19)'] },
	{ name: 'plots prev', wait: 1000, run: ['plots.sh', 'prev'], check: o => (o.json!.plot?.name === o.json!.before?.plot?.name && `still ${o.json!.plot?.name}`) || logged('plots.sh -s=net1: click Show Previous Plot -> Plots: "plot') },
	{ name: 'plots prev at the first plot', run: ['plots.sh', 'prev'], fail: true, check: () => logged('plots.sh -s=net1: FAILED prev: ') },
	{ name: 'plots --format with no value is a usage error, logged', run: ['plots.sh', 'save', '--format'], fail: true, check: o => (o.code !== 2 && `exit ${o.code}`) || includes(o.json?.error, '--format needs a value') || logged('plots.sh -s=net1: FAILED save --format: --format needs a value') },
	{ name: 'plots unknown command is a usage error, logged', run: ['plots.sh', 'foo'], fail: true, check: o => (o.code !== 2 && `exit ${o.code}`) || includes(o.json?.error, '"foo" is not a command') || logged('plots.sh -s=net1: FAILED foo: "foo" is not a command') },
	{ name: 'plots save --format=SVG takes the glued value', run: ['plots.sh', 'save', '--format=SVG'], check: o => includes(o.json!.tree, 'button "Format": SVG') },
	{ name: 'ui click Cancel (save --format=SVG)', run: ['ui.sh', 'click', 'button', 'Cancel', '--in', 'dialog'], check: o => includes(o.json!.note, 'closed') },
	// R's plots are named, so their thumbnails' images have alt "" and no img role: select N must still find thumbnail N.
	{ name: 'plots select 2 clicks the second thumbnail of named plots', before: showFilmstrip, run: ['plots.sh', 'select', '2'], check: o => showsThumbnail(o, 2) },
	{ name: 'plots select 1 clicks the first thumbnail of named plots', run: ['plots.sh', 'select', '1'], check: o => showsThumbnail(o, 1) },
	{ name: 'plots next', run: ['plots.sh', 'next'], check: o => o.json!.plot?.name === o.json!.before?.plot?.name && `still ${o.json!.plot?.name}` },
	{ name: 'plots open editor', run: ['plots.sh', 'open', 'editor'], check: o => includes(o.json!.opened, 'editor tab "plot') },
	{ name: 'plots read --editor', run: ['plots.sh', 'read', '--editor'], check: o => includes(o.json!.toolbar, 'Save Plot From Active Editor') },
	// With the Plots view hidden, read's error points at the plot in the editor tab.
	{ name: 'palette-run hide the secondary side bar', run: ['palette-run.sh', 'View: Hide Secondary Side Bar'] },
	{ name: 'plots read with no Plots view names the editor plot', run: ['plots.sh', 'read'], fail: true, check: o => includes(o.json!.error, 'plots.sh read --editor reads it') },
	{ name: 'palette-run show the secondary side bar', run: ['palette-run.sh', 'View: Focus into Secondary Side Bar'] },
	{ name: 'plots remove 1 removes the first thumbnail of named plots', run: ['plots.sh', 'remove', '1'] },
	{ name: 'plots clear', run: ['plots.sh', 'clear'] },
	{ name: 'plots read after clear', wait: 500, run: ['plots.sh', 'read'], check: o => !o.json!.blank && 'a plot is still shown' },
	{ name: 'panel resize secondary back to its width before the filmstrip', run: () => ['panel.sh', 'resize', 'secondary', found.secondaryWidth], check: o => !o.json!.ok && `not resized: ${JSON.stringify(o.json)}` },

	// ---- Views and the Viewer
	{ name: 'view-read Variables', run: ['view-read.sh', '--view', 'Variables'], check: o => includes(o.text, 'smoke_f') },
	{ name: 'view-read missing view', run: ['view-read.sh', '--view', 'No Such View'], fail: true },
	{ name: 'view-read the view without --view', run: ['view-read.sh', 'Variables'], fail: true, check: o => includes(o.stderr, 'unexpected argument "Variables"') || logged('view-read.sh -s=net1: FAILED Variables: unexpected argument') },
	{ name: 'view-read --view=Variables takes the glued value', run: ['view-read.sh', '--view=Variables'], check: o => includes(o.text, 'smoke_f') },
	{ name: 'tree rows Variables', run: ['tree.sh', '--view', 'Variables', 'rows'], check: o => includes(o.json!.rows, 'smoke_f') },
	{ name: 'console-run r a nested list', run: ['console-run.sh', '--language', 'r', 'smoke_l <- list(a = 1, b = list(c = 2))'] },
	{ name: 'tree expand a Variables row', wait: 1000, run: ['tree.sh', '--view', 'Variables', 'expand', 'smoke_l'], check: o => (o.json!.state !== 'expanded' && `state ${o.json!.state}`) || logged('tree.sh -s=net1: expand "smoke_l" in Variables') },
	{ name: 'tree collapse a Variables row without --view', run: ['tree.sh', 'collapse', 'smoke_l'], check: o => (o.json!.state !== 'collapsed' && `state ${o.json!.state}`) || logged('tree.sh -s=net1: collapse "smoke_l" in any view') },
	{ name: 'console-run r opens help', run: ['console-run.sh', '--language', 'r', '?mean'] },
	{ name: 'view-read Help reads the page', wait: 3000, run: ['view-read.sh', '--view', 'Help'], check: o => includes(o.text, 'Arithmetic Mean') },
	{ name: 'ui read Help notes the page it leaves out', run: ['ui.sh', 'read', 'Help'], check: o => includes(o.json!.note, 'view-read.sh --view Help') },
	{ name: 'a flag and its value as one argument', run: ['nb.sh', '--notebook notebook.ipynb', 'read'], fail: true, check: o => includes(o.json?.error, 'is one argument') },
	{ name: 'a text bash helper logs its usage error', run: ['listeners.sh', '--diff'], fail: true, check: o => (o.code !== 2 && `exit ${o.code}`) || includes(o.stderr, 'listeners.sh: --diff needs a value') || logged('listeners.sh -s=net1: FAILED --diff: --diff needs a value') },
	{ name: 'listeners --all --diff of a missing file is a usage error, not "nothing new"', run: ['listeners.sh', '--all', '--diff', join(root, 'no-such-listeners.txt')], fail: true, check: o => (o.code !== 2 && `exit ${o.code}`) || includes(o.stderr, 'cannot read the --diff file') || logged('listeners.sh -s=net1: FAILED --all --diff') },
	// A matplotlib plot has a size of its own (after the Variables reads, which want R's session): a size given unticks Use intrinsic size first.
	{ name: 'console-run python matplotlib plot', run: () => ['console-run.sh', '--language', 'python', '--name', found.py, '--capture', 'import matplotlib.pyplot as plt; plt.plot([1, 2, 3], [2, 1, 3]); plt.show()'] },
	{ name: 'plots save --width (intrinsic size)', wait: 1500, run: ['plots.sh', 'save', '--width', '640'], check: o => includes(o.json!.intrinsicSize, 'unticked') || includes(o.json!.tree, 'spinbutton "Width": "640"') },
	{ name: 'ui click Cancel (intrinsic size)', run: ['ui.sh', 'click', 'button', 'Cancel', '--in', 'dialog'], check: o => includes(o.json!.note, 'closed') },
	// The Plots open control is an action-bar split button: both halves are "Select where to open plot" and neither has aria-haspopup.
	{ name: 'console-run python matplotlib plot 2', run: () => ['console-run.sh', '--language', 'python', '--name', found.py, '--capture', 'plt.figure(); plt.plot([3, 1], color="red"); plt.show()'] },
	{ name: 'plots open editor through the split button whose halves share one name', wait: 1500, run: ['plots.sh', 'open', 'editor'], check: o => includes(o.json!.opened, 'editor tab "matplotlib') },
	{ name: 'palette-run Close All Editors (matplotlib plot tab)', run: ['palette-run.sh', 'View: Close All Editors'], check: o => o.json!.closed !== true && 'the palette did not close' },
	// View: Open View lists Viewer twice, both below the rows the list draws: pick reads every row, and scrolls to the one it takes.
	{ name: 'palette-run View: Open View', run: ['palette-run.sh', 'View: Open View'] },
	// walked says the rows were read by the walk: without it, a window tall enough to draw them all would pass without testing it.
	{ name: 'ui pick counts the rows below the screen that share a label', run: ['ui.sh', 'pick', 'Viewer'], fail: true, check: o => (!o.json!.walked && 'not walked; pick a row this window does not draw') || includes(o.json!.error, '2 rows match "Viewer"') },
	{ name: 'ui pick --nth 2 takes a row below the screen', run: ['ui.sh', 'pick', 'Viewer', '--nth', '2'], check: o => (!o.json!.walked && 'not walked; pick a row this window does not draw') || (o.json!.chose !== 'Viewer' && `chose ${o.json!.chose}`) || (!o.json!.closed && 'the quick pick stayed open') },
	// Python: Create Environment opens under the pointer the palette click left on its first row: after the hover delay, that row's tooltip covers the middle of Venv below it.
	{ name: 'palette-run Python: Create Environment...', run: ['palette-run.sh', 'Python: Create Environment...'], check: o => o.json!.closed !== false && 'no environment type picker' },
	{ name: 'ui pick a row the tooltip of the row above covers', wait: 2500, run: ['ui.sh', 'pick', 'Venv'], check: o => o.json!.chose !== 'Venv' && `chose ${o.json!.chose}` },
	{ name: 'palette-run dry run closes the environment quick pick', run: ['palette-run.sh', '--dry-run', 'View: Show Explorer'], check: o => o.json?.chosen !== 'View: Show Explorer' && 'wrong row chosen' },
	{ name: 'console-run r html to Viewer', quick: true, run: ['console-run.sh', '--language', 'r', 'print(htmltools::browsable(htmltools::tags$button("smoke-viewer-button")))'] },
	{ name: 'viewer wait-content', quick: true, run: ['viewer.sh', 'wait-content', '20'], check: o => includes(o.json!.shown, 'smoke-viewer-button') },
	{ name: 'view-read Viewer', quick: true, run: ['view-read.sh', '--view', 'Viewer'], check: o => includes(o.text, 'button "smoke-viewer-button"') },
	{ name: 'viewer buttons', run: ['viewer.sh', 'buttons'], check: o => includes(o.json!.buttons, 'Clear the content') },
	{ name: 'viewer click', run: ['viewer.sh', 'click', 'smoke-viewer-button'], check: o => keys(o.json, 'did', 'changed') },
	{ name: 'viewer click missing', run: ['viewer.sh', 'click', 'No Such Thing'], fail: true },
	// HTML content's toolbar says "the content" where a URL's says "the current URL".
	{ name: 'viewer reload HTML content', run: ['viewer.sh', 'reload'], check: o => o.json!.clicked !== 'Reload the content' && `clicked ${o.json!.clicked}` },
	{ name: 'viewer clear HTML content', run: ['viewer.sh', 'clear'], check: o => o.json!.clicked !== 'Clear the content' && `clicked ${o.json!.clicked}` },
	{ name: 'viewer clear when empty', run: ['viewer.sh', 'clear'], fail: true },
	{ name: 'viewer wait-content abc is a usage error', run: ['viewer.sh', 'wait-content', 'abc'], fail: true, check: o => (o.code !== 2 && `exit ${o.code}`) || includes(o.json!.error, 'SECS must be a positive number of seconds') },

	// ---- Explorer tree, Data Explorer
	{ name: 'palette-run Show Explorer', quick: true, run: ['palette-run.sh', 'View: Show Explorer'] },
	{ name: 'tree rows Explorer', quick: true, run: ['tree.sh', '--view', 'Explorer', 'rows'], check: o => includes(o.json!.rows, '"text":"cars.csv"') || includes(o.json!.rows, '"state":"leaf"') },
	{ name: 'tree click in the folder pane by the title it reads', run: ['tree.sh', '--view', 'ws', 'click', 'cars.csv'], check: o => includes(o.json!.text, 'cars.csv') },
	{ name: 'tree menu missing item', run: ['tree.sh', '--view', 'Explorer', 'menu', 'cars.csv', 'No Such Item'], fail: true },
	{ name: 'tree missing row', run: ['tree.sh', '--view', 'Explorer', 'click', 'no-such-file.txt'], fail: true },
	{ name: 'tree unknown command is a usage error, before the page', run: ['tree.sh', '--view', 'Explorer', 'expnad', 'cars.csv'], fail: true, check: o => (o.code !== 2 && `exit ${o.code}`) || includes(o.json?.error, '"expnad" is not a command') },
	{ name: 'ui read Extensions with the Explorer shown names the tab click that shows it', run: ['ui.sh', 'read', 'Extensions'], fail: true, check: o => includes(o.json!.error, 'ui.sh click tab "Extensions" shows it') },
	{ name: 'ui read Extensions names the sidebar title it can read', before: showInstalledExtensions, run: ['ui.sh', 'read', 'Extensions'], fail: true, check: o => includes(o.json!.views, 'Extensions: Installed') },
	{ name: 'palette-run Show Explorer (after Extensions)', run: ['palette-run.sh', 'View: Show Explorer'] },
	{ name: 'open-file cars.csv', quick: true, run: ['open-file.sh', 'cars.csv'] },
	{ name: 'de-read cars.csv', quick: true, wait: 1000, run: ['de-read.sh', '--title', 'Data: cars.csv', '--rows', '3'], check: o => (JSON.stringify(o.json!.columns) !== '["model","speed","dist"]' && `columns ${JSON.stringify(o.json!.columns)}`) || (o.json!.rows?.[1]?.model !== 'bravo' && `row 2 ${JSON.stringify(o.json!.rows?.[1])}`) || includes(o.json!.status, '5 rows') },
	{ name: 'de-read wrong title', run: ['de-read.sh', '--title', 'Data: other'], fail: true },
	{ name: 'de-read --rows abc is a usage error, grid not read', run: ['de-read.sh', '--title', 'Data: cars.csv', '--rows', 'abc'], fail: true, check: o => (o.code !== 2 && `exit ${o.code}`) || includes(o.json!.error, '--rows must be how many rows to read: a whole number from 1') },
	// The Data Explorer's filter popup: its column list opens inside it, as a popup of its own.
	{ name: 'ui click Add Filter (names the dialog)', run: ['ui.sh', 'click', 'button', 'Add Filter', '--in', 'editor'], check: o => includes(o.json!.opened, 'a dialog: read it with ui.sh read dialog') },
	{ name: 'ui choose a column inside the filter popup', run: ['ui.sh', 'choose', 'button', 'Select Column', 'model', '--in', 'dialog'], check: o => (o.json!.chose !== 'model' && `chose ${o.json!.chose}`) || includes(o.json!.trigger, 'Select Column -> model') },
	{ name: 'ui read dialog (filter popup)', run: ['ui.sh', 'read', 'dialog'], check: o => includes(o.json!.tree, 'button "Select Condition"') || includes(o.json!.tree, 'model') },
	{ name: 'ui choose missing column', run: ['ui.sh', 'choose', 'button', 'model', 'No Such Column', '--in', 'dialog'], fail: true, check: o => includes(o.json!.items, 'speed') },
	{ name: 'ui click blocked by the filter popup', run: ['ui.sh', 'click', 'button', 'Add Filter', '--in', 'editor'], fail: true, check: o => (/\u001b|Call log|locator\(/.test(o.text) && `raw Playwright error: ${o.text.slice(0, 200)}`) || includes(o.json!.error, 'the click on button "Add Filter" in editor did not happen within 3 s: something drawn on top of it took the click; open on top: a dialog') },
	{ name: 'ui choose condition in the filter popup', run: ['ui.sh', 'choose', 'button', 'Select Condition', 'is not empty', '--in', 'dialog'], check: o => includes(o.json!.trigger, 'Select Condition -> is not empty') },
	{ name: 'ui click Apply Filter', run: ['ui.sh', 'click', 'button', 'Apply Filter', '--in', 'dialog'], check: o => includes(o.json!.note, 'closed') },
	// The pointer comes from the closed popup: the toolbar button remounts its label on mouseenter, so click must let that run before pressing.
	{ name: 'ui click Import Data right after the filter popup closed opens its dialog', run: ['ui.sh', 'click', 'button', 'Import Data', '--in', 'editor'], check: o => includes(o.json!.opened, 'a dialog: read it with ui.sh read dialog') },
	{ name: 'ui click Cancel closes the Import Data dialog', run: ['ui.sh', 'click', 'button', 'Cancel', '--in', 'dialog'], check: o => includes(o.json!.note, 'the dialog closed') },

	// ---- Notebook and Quarto
	{ name: 'open-file notebook.ipynb', quick: true, run: ['open-file.sh', 'notebook.ipynb'] },
	{ name: 'nb read', quick: true, wait: 1000, run: ['nb.sh', '--notebook', 'notebook.ipynb', 'read'], check: o => keys(o.json, 'kernel', 'cells', 'modified') || (o.json!.cells?.length !== 4 && `${o.json!.cells?.length} cells`) },
	{ name: 'nb run 2', run: ['nb.sh', '--notebook', 'notebook.ipynb', 'run', '2'], check: o => includes(o.json!.cell?.output, 'nb-product 42') },
	// Run All Cells is hidden while a cell runs, and the palette's "similar commands"
	// guess is Delete All Notebook Editor Cells: palette-run must refuse, deleting nothing.
	{ name: 'nb run 4 (sleeps 6 s)', run: ['nb.sh', '--notebook', 'notebook.ipynb', 'run', '4'] },
	{ name: 'palette-run Run All Cells while a cell runs', run: ['palette-run.sh', 'Notebook: Run All Cells'], fail: true, check: o => includes(o.json!.error, 'exact title') || includes(o.json!.error, 'nothing was run') || includes(o.json!.hint, 'precondition') },
	{ name: 'nb read: every cell still there', run: ['nb.sh', '--notebook', 'notebook.ipynb', 'read'], check: o => o.json!.cells?.length !== 4 && `${o.json!.cells?.length} cells` },
	{ name: 'nb wait for the sleeping cell', run: ['nb.sh', '--notebook', 'notebook.ipynb', 'wait'] },
	{ name: 'nb wrong notebook', run: ['nb.sh', '--notebook', 'other.ipynb', 'read'], fail: true },
	{ name: 'nb type 3 --replace', run: ['nb.sh', '--notebook', 'notebook.ipynb', 'type', '3', '--replace', 'product + 2'], check: o => JSON.stringify(o.json!.source) !== '["product + 2"]' && `source ${JSON.stringify(o.json!.source)}` },
	{ name: 'nb run 3 after typing', run: ['nb.sh', '--notebook', 'notebook.ipynb', 'run', '3'], check: o => o.json!.cell?.output !== '44' && `output ${o.json!.cell?.output}` },
	{ name: 'nb type 2 at the end', run: ['nb.sh', '--notebook', 'notebook.ipynb', 'type', '2', '\n# nb-typed'], check: o => (o.json!.source?.[2] !== '# nb-typed' && `source ${JSON.stringify(o.json!.source)}`) || logged('type "\\n# nb-typed" into cell 2 in notebook.ipynb') },
	{ name: 'nb type into a missing cell', run: ['nb.sh', '--notebook', 'notebook.ipynb', 'type', '9', 'x'], fail: true },
	// The editor-type button's name ends in its chevron glyph, which read leaves out: click takes the name read shows.
	{ name: 'ui click a button named with a trailing icon (Positron Notebook)', run: ['ui.sh', 'click', 'button', 'Positron Notebook', '--in', 'editor'], check: o => includes(o.json!.did, 'click button "Positron Notebook" in editor') },
	// That click opens the editor-type menu, which the editor title's mousedown-queued focus closes unless click lets it run before releasing.
	{ name: 'ui read menu: the editor-type button opened its menu', run: ['ui.sh', 'read', 'menu'], check: o => includes(o.json!.tree, 'menuitemcheckbox "Text Editor"') },
	{ name: 'ui click the current editor type (closes the menu)', run: ['ui.sh', 'click', 'menuitemcheckbox', 'Positron Notebook', '--partial', '--in', 'menu'], check: o => includes(o.json!.note, 'the menu closed') },
	{ name: 'ui choose an editor type from the editor-type button', run: ['ui.sh', 'choose', 'button', 'Positron Notebook', 'Positron Notebook - Native .ipynb Support', '--in', 'editor'], check: o => o.json!.chose !== 'Positron Notebook - Native .ipynb Support' && `chose ${o.json!.chose}` },
	{ name: 'open-file report.qmd', quick: true, run: ['open-file.sh', 'report.qmd'] },
	// An Explorer click opens a preview tab, named "report.qmd, preview": the helpers compare the file name alone.
	{ name: 'palette-run Close Editor (report.qmd, to reopen it as a preview)', run: ['palette-run.sh', 'View: Close Editor'] },
	{ name: 'tree click report.qmd opens a preview tab', run: ['tree.sh', '--view', 'Explorer', 'click', 'report.qmd'], check: o => includes(o.json!.text, 'report.qmd') },
	{ name: 'qmd cells on a preview tab', run: ['qmd.sh', '--file', 'report.qmd', 'cells'], check: o => o.json!.cells?.length !== 3 && `${o.json!.cells?.length} cells` },
	// run reports the cell before and after the click; wait waits for its Run button to show again.
	{ name: 'qmd run 1', quick: true, run: ['qmd.sh', '--file', 'report.qmd', 'run', '1'], check: o => (!o.json!.changed && 'nothing changed') || keys(o.json!.before, 'toolbar', 'output') },
	{ name: 'qmd wait 1', run: ['qmd.sh', '--file', 'report.qmd', 'wait', '1', '30'], check: o => includes(o.json!.output?.text, 'qmd-answer 42') || includes(o.json!.toolbar?.buttons, 'Run this cell') || logged('qmd.sh -s=net1: read report.qmd cell 1 after wait: completed') },
	{ name: 'qmd read', run: ['qmd.sh', '--file', 'report.qmd', 'read'], check: o => includes(o.json!.outputs, 'qmd-answer 42') },
	{ name: 'qmd stop a finished cell', run: ['qmd.sh', '--file', 'report.qmd', 'stop', '1'], fail: true, check: o => includes(o.json!.error, 'the toolbar shows Run this cell') },
	// With inline output, Ctrl+Enter runs the line in the document's kernel, not a console.
	{ name: 'editor run a line in a .qmd runs it inline', before: putCursorOnReportCode, run: ['editor.sh', 'run'], check: o => includes(o.json!.shown, 'quarto cell') },
	// run returns on the first toolbar change; the next case needs the cell idle again.
	{ name: 'qmd wait 1 after the inline run', run: ['qmd.sh', '--file', 'report.qmd', 'wait', '1', '30'], check: o => includes(o.json!.toolbar?.buttons, 'Run this cell') },
	// The last run's output stays under the cell until the new run prints: run reports only this run's.
	{ name: 'qmd run 1 again', run: ['qmd.sh', '--file', 'report.qmd', 'run', '1'], check: o => o.json!.toolbar?.executionId === o.json!.before?.toolbar?.executionId && 'the execution id did not change' },
	// More cell actions: a menu opening is a change; menu lists and closes it, or chooses.
	{ name: 'qmd button More cell actions', run: ['qmd.sh', '--file', 'report.qmd', 'button', '1', 'More cell actions'], check: o => (!o.json!.changed && 'changed is not true') || includes(o.json!.menu, 'Insert Cell Above') },
	{ name: 'qmd menu 1 (list)', run: ['qmd.sh', '--file', 'report.qmd', 'menu', '1'], check: o => includes(o.json!.items, 'Copy Cell Code') },
	{ name: 'ui read menu (closed)', run: ['ui.sh', 'read', 'menu'], fail: true },
	{ name: 'qmd menu 1 Copy Cell Code', run: ['qmd.sh', '--file', 'report.qmd', 'menu', '1', 'Copy Cell Code'], check: o => o.json!.chose !== 'Copy Cell Code' && `chose ${o.json!.chose}` },
	{ name: 'qmd menu missing item', run: ['qmd.sh', '--file', 'report.qmd', 'menu', '1', 'No Such Item'], fail: true },
	{ name: 'qmd run 3 (long output)', run: ['qmd.sh', '--file', 'report.qmd', 'run', '3'], check: o => !o.json!.changed && 'nothing changed' },
	{ name: 'qmd wait 3', run: ['qmd.sh', '--file', 'report.qmd', 'wait', '3', '30'], check: o => includes(o.json!.output?.kinds, 'truncation-header') },
	{ name: 'qmd link missing', run: ['qmd.sh', '--file', 'report.qmd', 'link', '3', 'no such link'], fail: true },
	// Quarto inline output is not in the accessibility tree: ui.sh's miss points at qmd.sh link.
	{ name: 'ui click a button in Quarto inline output points at qmd.sh link', run: ['ui.sh', 'click', 'button', 'Copy output', '--in', 'editor'], fail: true, check: o => includes(o.json!.error, 'click one with qmd.sh --file FILE link N TEXT') },
	// In a short editor the link is off screen: link wheels the editor to it before the click.
	{ name: 'panel resize panel tall (short editor)', run: ['panel.sh', 'resize', 'panel', '700'] },
	{ name: 'qmd link open in editor', run: ['qmd.sh', '--file', 'report.qmd', 'link', '3', 'open in editor'], check: o => (!o.json!.changed && 'nothing changed') || (/report\.qmd/.test(String(o.json!.activeEditor)) && `still ${o.json!.activeEditor}`) || logged('click (open in editor) -> active editor') },
	{ name: 'panel resize panel back', run: ['panel.sh', 'resize', 'panel', '420'] },
	{ name: 'open-file report.qmd again', run: ['open-file.sh', 'report.qmd'] },
	{ name: 'qmd clear 3', run: ['qmd.sh', '--file', 'report.qmd', 'clear', '3'], check: o => (o.json!.output !== null && 'output still there') || (o.json!.cleared !== true && `cleared ${o.json!.cleared}`) || (!o.json!.toolbar && 'no toolbar read') },
	{ name: 'qmd clear 3 again (no output)', run: ['qmd.sh', '--file', 'report.qmd', 'clear', '3'], fail: true },
	{ name: 'qmd wrong file', run: ['qmd.sh', '--file', 'other.qmd', 'cells'], fail: true },
	{ name: 'qmd missing cell', run: ['qmd.sh', '--file', 'report.qmd', 'run', '9'], fail: true },
	// Two report.qmd: the folder picks one, and the tab is checked by its path.
	{ name: 'open-file sub/report.qmd', run: ['open-file.sh', 'sub/report.qmd'], check: o => !String(o.json!.path).endsWith('/ws/sub/report.qmd') && `path ${o.json!.path}` },
	// A cell that prints nothing ran all the same: its execution id says so, each time. This
	// document's kernel is new, so the cell can still be queued when run returns (on macOS it is).
	{ name: 'qmd run a cell that prints nothing', run: ['qmd.sh', '--file', 'report.qmd', 'run', '1'], check: o => (o.json!.toolbar?.state !== 'queued' && o.json!.toolbar?.executionId === o.json!.before?.toolbar?.executionId && 'neither queued nor a new execution id') || (o.json!.output !== null && 'an output') },
	{ name: 'qmd wait for the cell that prints nothing', run: ['qmd.sh', '--file', 'report.qmd', 'wait', '1', '30'], check: o => (!o.json!.toolbar?.executionId && 'no execution id') || (o.json!.output !== null && 'an output') },
	{ name: 'qmd run the cell that reads it', run: ['qmd.sh', '--file', 'report.qmd', 'run', '2'], check: o => !o.json!.changed && 'nothing changed' },
	{ name: 'qmd wait for it', run: ['qmd.sh', '--file', 'report.qmd', 'wait', '2', '30'], check: o => includes(o.json!.output?.text, 'sub-answer 42') },
	{ name: 'open-file report.qmd, the root one', run: ['open-file.sh', 'report.qmd'], check: o => !String(o.json!.path).endsWith('/ws/report.qmd') && `path ${o.json!.path}` },
	// Two Quick Open rows labelled report.qmd: ui.sh pick takes one by --nth, or as "shown" writes it.
	{ name: 'palette-run Go to File (two report.qmd)', run: ['palette-run.sh', 'Go to File...'] },
	{ name: 'ui type report.qmd in Quick Open', run: ['ui.sh', 'type', 'report.qmd', '--in', 'quickpick'] },
	{ name: 'ui pick a label two rows share says how to choose', run: ['ui.sh', 'pick', 'report.qmd'], fail: true, check: o => includes(o.json!.error, 'give the row as "shown" writes it, "label (description)", or pass --nth (1 = first)') || includes(o.json!.shown, 'report.qmd (sub)') },
	{ name: 'ui pick --nth 3 of two report.qmd rows', run: ['ui.sh', 'pick', 'report.qmd', '--nth', '3'], fail: true, check: o => includes(o.json!.error, 'so there is no row 3') },
	{ name: 'ui pick --nth 2 of two report.qmd rows', run: ['ui.sh', 'pick', 'report.qmd', '--nth', '2'], check: o => (o.json!.description !== 'sub' && `chose ${o.json!.chose} (${o.json!.description})`) || (!o.json!.closed && 'the quick pick stayed open') },
	{ name: 'palette-run Go to File (two report.qmd again)', run: ['palette-run.sh', 'Go to File...'] },
	{ name: 'ui type report.qmd in Quick Open again', run: ['ui.sh', 'type', 'report.qmd', '--in', 'quickpick'] },
	{ name: 'ui pick the row as shown writes it', run: ['ui.sh', 'pick', 'report.qmd (sub)'], check: o => o.json!.description !== 'sub' && `chose ${o.json!.chose} (${o.json!.description})` },
	{ name: 'open-file report.qmd, the root one, after the picks', run: ['open-file.sh', 'report.qmd'], check: o => !String(o.json!.path).endsWith('/ws/report.qmd') && `path ${o.json!.path}` },
	// Notebook and Quarto sessions are not consoles: sessions --all lists them.
	{ name: 'panel sessions --all', run: ['panel.sh', 'sessions', '--all'], check: o => (!o.json!.sessions?.some((x: Json) => x.kind === 'notebook' && x.document === 'notebook.ipynb') && `no notebook session: ${JSON.stringify(o.json!.sessions)}`) || (!o.json!.sessions?.some((x: Json) => x.kind === 'quarto' && x.document === 'report.qmd') && 'no quarto session') || (!o.json!.sessions?.some((x: Json) => x.kind === 'console' && x.id) && 'no console session with its id') },
	// An error's Fix and Explain open the assistant in the side bar: link takes the button named "Explain" over "More explain options", and a view that opened is a change.
	{ name: 'open-file errors.qmd', run: ['open-file.sh', 'errors.qmd'] },
	{ name: 'qmd run the cell that fails', run: ['qmd.sh', '--file', 'errors.qmd', 'run', '1'], check: o => !o.json!.changed && 'nothing changed' },
	{ name: 'qmd wait for the error', run: ['qmd.sh', '--file', 'errors.qmd', 'wait', '1', '30'], check: o => includes(o.json!.output?.kinds, 'error') },
	{ name: 'palette-run Close Primary Side Bar (before Explain)', run: ['palette-run.sh', 'View: Close Primary Side Bar'] },
	{ name: 'qmd link Explain opens the assistant view', run: ['qmd.sh', '--file', 'errors.qmd', 'link', '1', 'Explain'], check: o => (o.json!.clicked !== 'Explain' && `clicked ${o.json!.clicked}`) || includes(o.json!.views, 'sidebar: hidden -> Posit Assistant') },
	{ name: 'palette-run Show Explorer (after Explain)', run: ['palette-run.sh', 'View: Show Explorer'] },

	// ---- Terminal and panel
	{ name: 'palette-run new terminal', quick: true, run: ['palette-run.sh', 'Terminal: Create New Terminal'] },
	{ name: 'terminal-run echo', quick: true, wait: 1500, run: ['terminal-run.sh', 'echo smoke-$((6*7))'], check: o => !o.json!.entered && 'not entered' },
	{ name: 'terminal-run --read', run: ['terminal-run.sh', '--read', '--tail', '5'], check: o => includes(o.json!.text, 'smoke-42') },
	{ name: 'terminal-run stray read', run: ['terminal-run.sh', 'read'], fail: true, check: o => includes(o.json!.error, '--read') },
	// Terminals are numbered from 1: --index 0 is refused, not taken as terminal 1; --tail takes a whole number.
	// An unknown key name is named, with the right one; the Control pressed before it is released.
	{ name: 'terminal-run unknown key', run: ['terminal-run.sh', '--key', 'Control+BackSpace'], fail: true, check: o => includes(o.json!.error, '"BackSpace" is not a Playwright key name') },
	{ name: 'panel terminals', run: ['panel.sh', 'terminals'], check: o => keys(o.json, 'terminals') },
	{ name: 'panel tab Console', run: ['panel.sh', 'tab', 'Console'], check: o => includes(o.json!.tab, 'Console') },
	{ name: 'panel tab Console again', run: ['panel.sh', 'tab', 'Console'], check: o => !o.json!.already && 'not reported as already shown' },
	// The Console hides the terminal: terminal-run brings the Terminal view forward itself.
	{ name: 'terminal-run with the Console in front', run: ['terminal-run.sh', 'echo smoke-forward'], check: o => (!o.json!.entered && 'not entered') || includes(o.json!.broughtForward, 'Terminal') },
	{ name: 'panel tab Console back', run: ['panel.sh', 'tab', 'Console'], check: o => o.json!.tab !== 'Console' && `tab ${o.json!.tab}` },
	// A narrow panel folds its tabs into Additional Views; tab goes through its menu.
	{ name: 'panel resize secondary wide', run: ['panel.sh', 'resize', 'secondary', '1300'] },
	{ name: 'panel tab Terminal, narrow panel', run: ['panel.sh', 'tab', 'Terminal'], check: o => includes(o.json!.via, 'Additional Views') },
	// Choosing a view folds another tab away: the tab is checked by name, not by place.
	{ name: 'panel tab Console, narrow panel', run: ['panel.sh', 'tab', 'Console'], check: o => o.json!.tab !== 'Console' && `tab ${o.json!.tab}` },
	{ name: 'panel tab Terminal again, narrow panel', run: ['panel.sh', 'tab', 'Terminal'], check: o => o.json!.tab !== 'Terminal' && `tab ${o.json!.tab}` },
	{ name: 'panel tab missing, narrow panel', run: ['panel.sh', 'tab', 'No Such Tab'], fail: true },
	{ name: 'panel resize secondary back', run: ['panel.sh', 'resize', 'secondary', '300'] },
	{ name: 'panel tab missing', run: ['panel.sh', 'tab', 'No Such Tab'], fail: true },
	// A tab with a badge: its text is "Problems1", its accessible name longer still.
	{ name: 'open-file broken.json', run: ['open-file.sh', 'broken.json'] },
	{ name: 'panel tab Problems (badge)', wait: 1500, run: ['panel.sh', 'tab', 'Problems'], retry: 2, retryOn: /not selected/, check: o => o.json!.tab !== 'Problems' && `tab ${o.json!.tab}` },
	{ name: 'view-read Problems', run: ['view-read.sh', '--view', 'Problems'], check: o => includes(o.text, 'broken.json') },
	// The palette lists Hide Panel twice (registered twice), same title and id: one command, not an ambiguous title.
	{ name: 'palette-run dry run Hide Panel (listed twice)', run: ['palette-run.sh', '--dry-run', 'View: Hide Panel'], check: o => o.json?.chosen !== 'View: Hide Panel' && 'wrong row chosen' },
	{ name: 'palette-run --id picks the row shown with that id', run: ['palette-run.sh', '--dry-run', '--id', 'workbench.action.closePanel', 'View: Hide Panel'], check: o => (o.json?.chosen !== 'View: Hide Panel' && 'wrong row chosen') || (o.json?.description !== 'workbench.action.closePanel' && `description ${o.json?.description}`) },
	{ name: 'palette-run --id no row shows runs nothing', run: ['palette-run.sh', '--dry-run', '--id', 'smoke.noSuchCommand', 'View: Hide Panel'], fail: true, check: o => includes(o.json!.error, 'and the id smoke.noSuchCommand') },
	// The editor area hidden: its tabs are still listed, and it says so. Close All Editors (matplotlib plot tab) closed analysis.R in a full run: open it again first.
	{ name: 'open-file analysis.R again, before the editor area is hidden', run: ['open-file.sh', 'analysis.R'], check: o => o.json!.activeTab !== 'analysis.R' && `active tab ${o.json!.activeTab}` },
	{ name: 'palette-run Toggle Maximized Panel', run: ['palette-run.sh', 'View: Toggle Maximized Panel'] },
	{ name: 'panel editors, editor area hidden', run: ['panel.sh', 'editors'], check: o => (o.json!.editorArea !== 'hidden' && 'editorArea is not hidden') || includes(o.json!.groups, '"title":"analysis.R"') },
	{ name: 'ui read editor, editor area hidden', run: ['ui.sh', 'read', 'editor'], fail: true, check: editorAreaHidden },
	{ name: 'de-read, editor area hidden', run: ['de-read.sh'], fail: true, check: editorAreaHidden },
	{ name: 'palette-run Toggle Maximized Panel back', run: ['palette-run.sh', 'View: Toggle Maximized Panel'] },
	{ name: 'panel layout', run: ['panel.sh', 'layout'], check: o => keys(o.json, 'window', 'sidebar', 'secondary', 'panel', 'editor') || logged('panel.sh -s=net1: read layout: window 1600x1000') },
	// Dragged below its minimum, a part closes: "hidden", not null.
	{ name: 'palette-run Show Explorer (sidebar)', run: ['palette-run.sh', 'View: Show Explorer'] },
	{ name: 'panel resize sidebar 0', run: ['panel.sh', 'resize', 'sidebar', '0'], check: o => o.json!.now !== 'hidden' && `now ${o.json!.now}` },
	{ name: 'panel delete-session python', run: () => ['panel.sh', 'delete-session', found.py], check: o => !o.json!.deleted && `not deleted: ${JSON.stringify(o.json)}` },
	{ name: 'console-read deleted session', run: () => ['console-read.sh', '--name', found.py], fail: true },
	// With one session the console draws no tabs: start-session still names the session it started.
	{ name: 'start-session r with no other session open names it', before: closeAllSessions, run: () => ['start-session.sh', '--language', 'r', '--name', found.rName], check: o => (o.json!.started !== true && 'not started') || (!String(o.json!.session ?? '').startsWith(`R ${found.rName.split(' ')[0]}`) && `session ${JSON.stringify(o.json!.session)}`) },

	// ---- Settings
	{ name: 'settings set workspace', quick: true, run: ['settings.sh', 'set', 'smoke.number', '42'], check: o => (o.json!.value !== 42 && `value ${JSON.stringify(o.json!.value)}`) || includes(readFileSync(join(ws, '.vscode/settings.json'), 'utf8'), '"smoke.number": 42') },
	// Merged, not overwritten: the first key is still there.
	{ name: 'settings set workspace, second key', run: ['settings.sh', 'set', 'smoke.text', 'hello'], check: o => includes(readFileSync(String(o.json!.file), 'utf8'), '"smoke.number": 42') || includes(readFileSync(String(o.json!.file), 'utf8'), '"smoke.text": "hello"') },
	{ name: 'settings set --user', run: ['settings.sh', 'set', 'smoke.flag', 'true', '--user'], check: o => (o.json!.scope !== 'user' && `scope ${o.json!.scope}`) || includes(readFileSync(String(o.json!.file), 'utf8'), 'quarto.inlineOutput.enabled'), known: webUserSettings, knownWhen: /does not pick up a user settings file/ },
	{ name: 'settings set without a value', run: ['settings.sh', 'set', 'smoke.number'], fail: true },
	// The Settings editor's More Actions draws its menu inside a shadow root: choose must count it as what opened.
	// Its name ends in the shortcut, (Shift+F9) or (\u21e7F9) on macOS, so the case names it without one.
	{ name: 'settings set editor.fontSize --user (for the Settings editor)', run: ['settings.sh', 'set', 'editor.fontSize', '16', '--user'], known: webUserSettings, knownWhen: /does not pick up a user settings file/ },
	{ name: 'palette-run Open Settings (UI)', run: ['palette-run.sh', 'Preferences: Open Settings (UI)'] },
	{ name: 'ui type editor.fontSize in the Settings dialog', run: ['ui.sh', 'type', 'editor.fontSize', '--in', 'dialog'], check: o => includes(o.json!.diff, 'Editor Font Size. Modified.'), known: webUserSettings, knownWhen: /Editor Font Size\. Modified\./ },
	{ name: 'ui choose Reset Setting from a menu drawn in a shadow root', run: ['ui.sh', 'choose', 'button', 'More Actions...', 'Reset Setting', '--in', 'dialog', '--nth', '1'], check: o => (o.json!.chose !== 'Reset Setting' && `chose ${o.json!.chose}`) || includes(o.json!.diff, '+ - treeitem "Editor Font Size. Controls the font size in pixels."') },
	{ name: 'ui click Close Modal Editor (Settings)', run: ['ui.sh', 'click', 'button', 'Close Modal Editor', '--in', 'dialog'], check: o => includes(o.json!.note, 'closed') },
	// An enum setting's select box draws its list in the workbench context view, outside the dialog, and reuses that element each time it opens.
	{ name: 'palette-run Open Settings (UI) (for a select box)', run: ['palette-run.sh', 'Preferences: Open Settings (UI)'] },
	{ name: 'ui choose afterDelay from a select box drop-down', run: ['ui.sh', 'choose', 'combobox', 'files.autoSave', 'afterDelay', '--in', 'dialog'], check: o => (!String(o.json!.chose).startsWith('afterDelay. ') && `chose ${o.json!.chose}`) || includes(o.json!.diff, '+ - option "afterDelay" [selected]') },
	{ name: 'ui click combobox files.autoSave (opens its list)', run: ['ui.sh', 'click', 'combobox', 'files.autoSave', '--in', 'dialog'] },
	{ name: 'ui read menu shows the select box drop-down', run: ['ui.sh', 'read', 'menu'], check: o => includes(o.json!.tree, 'listbox "files.autoSave"') },
	{ name: 'ui click combobox files.autoSave (closes its list)', run: ['ui.sh', 'click', 'combobox', 'files.autoSave', '--in', 'dialog'] },
	{ name: 'ui choose off from a select box closed while marked as seen', run: ['ui.sh', 'choose', 'combobox', 'files.autoSave', 'off', '--in', 'dialog'], check: o => (!String(o.json!.chose).startsWith('off. ') && `chose ${o.json!.chose}`) || includes(o.json!.diff, '+ - option "off" [selected]') },
	{ name: 'ui click Close Modal Editor (Settings, select box)', run: ['ui.sh', 'click', 'button', 'Close Modal Editor', '--in', 'dialog'], check: o => includes(o.json!.note, 'closed') },

	// ---- Notifications, screenshots, run-app
	{ name: 'notifications list', quick: true, run: ['notifications.sh'], check: o => !Array.isArray(o.json!.notifications) && 'no notifications array' },
	// No earlier case opens the notification center, so the error names how to open it.
	{ name: 'notifications click missing points to the closed center', run: ['notifications.sh', '--click', 'No Such Button'], fail: true, check: o => includes(o.json!.error, 'no notification on screen has a "No Such Button" button') || includes(o.json!.error, "open it with palette-run.sh 'Notifications: Show Notifications'") },
	{ name: 'notifications clear', run: ['notifications.sh', '--clear'], check: o => keys(o.json, 'remaining') },
	{ name: 'notifications list as a command word says it takes none', run: ['notifications.sh', 'list'], fail: true, check: o => includes(o.json!.error, 'takes no command') || includes(o.json!.error, '"notifications.sh --session NAME"') },
	{ name: 'shot window', quick: true, run: ['shot.sh', 'smoke-window.png'], check: o => !existsSync(o.text.trim()) && `no file ${o.text.trim()}` },
	{ name: 'shot one element', run: ['shot.sh', 'smoke-statusbar.png', '.part.statusbar'], check: o => !existsSync(o.text.trim()) && `no file ${o.text.trim()}` },
	{ name: 'shot missing element', run: ['shot.sh', 'smoke-none.png', '.no-such-element'], fail: true },
	{ name: 'shot --crop with the SELECTOR before the file is a usage error', run: ['shot.sh', '--crop', '.part.statusbar', 'smoke-swapped.png'], fail: true, check: o => (o.code !== 2 && `exit ${o.code}`) || includes(o.stderr, 'the file name comes first, then the SELECTOR: shot.sh --crop smoke-swapped.png .part.statusbar') },
	{ name: 'shot name lint cannot read', run: ['shot.sh', 'smoke-50%.png'], fail: true, check: o => includes(o.stderr, 'take it as smoke-50.png') },
	{ name: 'open-file analysis.py', run: ['open-file.sh', 'analysis.py'] },
	{ name: 'run-app --list', quick: true, run: ['run-app.sh', '--list'], check: o => keys(o.json, 'buttons') },
	// Language features in Python. With Pyrefly off (the seed), no language
	// server answers in a .py here: hover and Go to Definition fail loud
	// rather than read as nothing.
	{ name: 'editor hover Python (no server)', run: ['editor.sh', 'hover', '--at', '9:10', '--timeout', '1'], fail: true, check: o => includes(o.json!.error, 'no hover showed within 1 s') },
	{ name: 'editor definition Python (no server)', run: ['editor.sh', 'definition', '--at', '9:15', '--timeout', '1'], fail: true, check: o => includes(o.json!.error, 'Go to Definition did nothing') },

	// ---- Windows: last, since a reload restarts the page under every helper
	{ name: 'shot --list', run: ['shot.sh', '--list'], check: o => (o.json!.windows?.length !== 1 && `${o.json!.windows?.length} windows`) || (!o.json!.windows?.[0]?.attached && 'not attached') },
	{ name: 'window select missing', run: ['window.sh', 'select', '9'], fail: true },
	{ name: 'window select 0 is a usage error', run: ['window.sh', 'select', '0'], fail: true, check: o => (o.code !== 2 && `exit ${o.code}`) || includes(o.json!.error, 'select N must be the window number shot.sh --list shows: a whole number from 1') },
	{ name: 'window reload', quick: true, run: ['window.sh', 'reload'], check: o => (!samePath(String(o.json!.folder), ws) && `folder ${o.json!.folder}`) || (!o.json!.title && 'no title') || void (found.reloadDialog = o.json!.dialogs?.[0]?.buttons?.[0] ?? '') || logged('window.sh -s=net1: reload window ->') },
	// Sessions that did not reconnect raise a dialog after the reload, now and then: answer it.
	{ name: 'notifications after the reload', quick: true, run: () => found.reloadDialog ? ['notifications.sh', '--click', found.reloadDialog] : ['notifications.sh'] },
	{ name: 'palette-run after the reload', run: ['palette-run.sh', '--dry-run', 'View: Show Explorer'] },
	{ name: 'window open-folder missing', run: ['window.sh', 'open-folder', join(root, 'no-such-folder')], fail: true },
	{ name: 'window open-folder sub', run: ['window.sh', 'open-folder', join(ws, 'sub')], check: o => (!samePath(String(o.json!.folder), join(ws, 'sub')) && `folder ${o.json!.folder}`) || (!samePath(String(o.json!.was?.folder), ws) && `was ${JSON.stringify(o.json!.was)}`) },
];

// What each section needs from the ones before it, built on a fresh launch.
const startR: Case = { name: 'setup: start-session r', run: () => ['start-session.sh', '--language', 'r', '--name', found.rName], check: o => (!/^r-/.test(o.json?.sessionId ?? '') && 'sessionId is not r-*') || void (found.r = o.json!.sessionId) };
const newPython: Case = { name: 'setup: start-session python --new', run: () => ['start-session.sh', '--language', 'python', '--name', found.pyName, '--new'], check: o => (!/^python-/.test(o.json?.sessionId ?? '') && 'sessionId is not python-*') || void (found.py = o.json!.sessionId) };
const groups: Group<Case>[] = [
	{ id: 'sessions', first: 'palette-run dry run', setup: [] },
	{ id: 'editor', first: 'open-file analysis.R', setup: [startR] },
	{ id: 'debug', first: 'debug wait running, not debugging', setup: [startR] },
	{ id: 'plots', first: 'console-run r plot', setup: [startR] },
	// R last, so Variables shows R's smoke_f.
	{ id: 'views', first: 'view-read Variables', setup: [newPython, startR, { name: 'setup: console-run r smoke_f', run: ['console-run.sh', '--language', 'r', 'smoke_f <- function(x) { y <- x + 1; y * 2 }'] }] },
	{ id: 'explorer', first: 'palette-run Show Explorer', setup: [] },
	{ id: 'notebook', first: 'open-file notebook.ipynb', setup: [] },
	{ id: 'terminal', first: 'palette-run new terminal', setup: [{ name: 'setup: open-file analysis.R', run: ['open-file.sh', 'analysis.R'] }, newPython] },
	{ id: 'settings', first: 'settings set workspace', setup: [] },
	{ id: 'notifications', first: 'notifications list', setup: [] },
	{ id: 'windows', first: 'shot --list', setup: [] },
];

/** Starts a helper in the background, for a case that watches what it does. */
function background(args: string[]): void {
	spawn('bash', [join(scripts, args[0]), '--session', SESSION, ...args.slice(1)], { cwd: repo, stdio: 'ignore', detached: true, env: { ...process.env, DRIVE_POSITRON_LOG: join(root, 'actions.log') } }).unref();
}

/** A case's `before`: deletes every open console session with panel.sh, for a case that starts from none. */
function closeAllSessions(): string | undefined {
	const list = () => (sh([join(scripts, 'panel.sh'), '--session', SESSION, 'sessions']).json?.sessions ?? []) as { id: string }[];
	for (const s of list()) { sh([join(scripts, 'panel.sh'), '--session', SESSION, 'delete-session', s.id]); }
	const left = list().length;
	return left ? `${left} sessions still open after closing them all` : undefined;
}

/** A case's `before`: widens the secondary side bar, where the Plots view is, so its filmstrip shows (it needs 300 px and several plots). */
function showFilmstrip(): string | undefined {
	const o = sh([join(scripts, 'panel.sh'), '--session', SESSION, 'resize', 'secondary', '600']);
	found.secondaryWidth = String(o.json?.before ?? 600);
	return o.json?.ok ? undefined : `panel.sh resize secondary 600: ${o.json?.error ?? o.stderr}`;
}

/** A case's `before`: shows the installed extensions, a container with one view, so the sidebar is titled "Extensions: Installed" and has no pane header. */
function showInstalledExtensions(): string | undefined {
	const o = sh([join(scripts, 'palette-run.sh'), '--session', SESSION, 'Extensions: Show Installed Extensions']);
	return o.json?.ok ? undefined : `palette-run.sh Extensions: Show Installed Extensions: ${o.json?.error ?? o.stderr}`;
}

/** A case's `before`: puts the cursor on line 9 of report.qmd, a line of code inside its first cell. */
function putCursorOnReportCode(): string | undefined {
	const o = sh([join(scripts, 'editor.sh'), '--session', SESSION, 'goto', '9']);
	return o.json?.ok ? undefined : `editor.sh goto 9: ${o.json?.error ?? o.stderr}`;
}

/** A case's `before`: puts the error console behind another, reads the Console view (which marks it stacked), then brings it back. */
function stackErrorConsoleForARead(): string | undefined {
	for (const args of [['panel.sh', 'console', found.first], ['ui.sh', 'read', 'Console'], ['panel.sh', 'console', found.py]]) {
		const o = sh([join(scripts, args[0]), '--session', SESSION, ...args.slice(1)]);
		if (!o.json?.ok) { return `${args.join(' ')}: ${o.json?.error ?? o.stderr}`; }
	}
	return undefined;
}

// ---- Running ---------------------------------------------------------------------

function sh(args: string[], stdin?: string, timeout = 120_000): Out {
	const r = spawnSync('bash', args, { cwd: repo, encoding: 'utf8', input: stdin ?? '', timeout, env: { ...process.env, DRIVE_POSITRON_SHOTS: join(root, 'shots'), DRIVE_POSITRON_LOG: join(root, 'actions.log') } });
	const last = (r.stdout ?? '').trim().split('\n').pop() ?? '';
	let json: Json | null = null;
	try { const v = JSON.parse(last); json = v && typeof v === 'object' ? v : null; } catch { /* a text answer */ }
	return { code: r.status ?? (r.error ? 124 : 1), json, text: r.stdout ?? '', stderr: (r.stderr ?? '') + (r.error ? String(r.error) : '') };
}

/** What is wrong with a case's result, or '' when it passed. */
function judge(c: Case, o: Out): string {
	const said = () => (o.json ? JSON.stringify(o.json) : (o.text + o.stderr).trim()).slice(0, 300);
	if (c.fail) {
		if (o.code === 0) { return `expected a failure, got exit 0: ${said()}`; }
		if (o.json ? o.json.ok !== false || !o.json.error : !o.stderr.trim()) { return `failed without ok:false and an error: ${said()}`; }
		try { return c.check?.(o) || ''; } catch (e) { return `check threw ${String(e)}: ${said()}`; }
	}
	if (o.code !== 0 || (o.json && o.json.ok !== true)) { return `exit ${o.code}: ${said()}`; }
	try { return c.check?.(o) || ''; } catch (e) { return `check threw ${String(e)}: ${said()}`; }
}

let instance: App | null = null;
function cleanup(): void {
	if (!instance) { return; }
	const i = instance;
	instance = null;
	if (keep) {
		console.log(`kept: ${join(scripts, 'stop.sh')} --cdp-port ${i.cdpPort} --run-dir ${i.runDir}`);
		return;
	}
	stopFixture(i);
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) { process.on(sig, () => { cleanup(); process.exit(130); }); }

function launch(): void {
	launchFixture({ session: SESSION, root, appArgs, web, onStarted: app => { instance = app; writeFileSync(join(root, 'instance.json'), JSON.stringify({ cdpPort: app.cdpPort, runDir: app.runDir })); } });
}

/**
 * A workspace with a .venv starts a Python session by itself; wait for its
 * prompt, so the sessions the cases start do not race it.
 */
function settle(): void {
	for (let i = 0; i < 45; i++) {
		if (sh([join(scripts, 'console-read.sh'), '--session', SESSION, '--language', 'python', '--prompt']).text.trim() === '>>>') { return; }
		spawnSync('sleep', ['2']);
	}
	throw new Error('the Python session the workspace starts was not ready within 90 s');
}

/**
 * The names the session cases ask for, read from what this machine has: the
 * Python session the workspace started, and the first R row of the runtime
 * picker. A CI image can have two R versions and a venv not named positron-python.
 */
function pickNames(): void {
	const s = sh([join(scripts, 'panel.sh'), '--session', SESSION, 'sessions']);
	const py = nameWords(s.json?.sessions?.find((x: Json) => x.language === 'python')?.name ?? '');
	if (!py) { throw new Error(`no Python session name in panel.sh sessions: ${s.text.slice(0, 200)}`); }
	found.pyName = py;
	// Discovery lists R after Python: reopen the picker until it shows an R row, as start-session does.
	let labels: string[] = [];
	let r: string | null = null;
	for (let i = 0; i < 15 && !r; i++) {
		const open = sh([join(scripts, 'palette-run.sh'), '--session', SESSION, 'Interpreter: Start New Console Session']);
		if (!open.json?.ok) { throw new Error(`could not open the runtime picker: ${open.text.slice(0, 200)}`); }
		const rows = sh([join(scripts, 'quickpick-enum.sh'), '--session', SESSION, '--json']);
		playwrightCli([`-s=${SESSION}`, 'press', 'Escape'], { stdio: 'ignore' });
		// --json prints the object indented, so sh()'s last-line parse misses it.
		let picker: Json = {};
		try { picker = JSON.parse(rows.text); } catch { /* no rows this time */ }
		labels = (picker.rows ?? []).map((x: Json) => x.label);
		r = nameWords(firstRow(picker.rows ?? [], 'r') ?? '');
		if (!r) { spawnSync('sleep', ['2']); }
	}
	if (!r) { throw new Error(`no R row in the runtime picker after 30 s, labels: ${JSON.stringify(labels)}`); }
	found.rName = r;
}

let run: Case[];
const groupOf = new Map<Case, string>();
try {
	groupIds(cases, groups).forEach((id, i) => groupOf.set(cases[i], id));
	for (const g of groups) { for (const c of g.setup) { groupOf.set(c, g.id); } }
	if (own.includes('--list')) { console.log(JSON.stringify(cases.map(c => ({ name: c.name, group: groupOf.get(c) })))); process.exit(0); }
	run = selectCases(cases, { quick: quickOnly, until, fromStart }, groups);
} catch (e) { console.log(String(e instanceof Error ? e.message : e)); process.exit(2); }
const results: SmokeResults = { startedAt: new Date().toISOString(), until, quick: quickOnly, web, launch: 'FAIL', launchProblem: '', cases: [] };
const start = Date.now();
const tally = { PASS: 0, FAIL: 0, KNOWN: 0 };
let current: { name: string; args: string[]; t0: number; group?: string } | null = null;
try {
	const t = Date.now();
	launch();
	settle();
	pickNames();
	console.log(`PASS ${String(Date.now() - t).padStart(6)} ms  launch, attach, first Python session ready, names: R ${found.rName}, Python ${found.pyName} (${web ? 'web, ' : ''}cdp ${instance!.cdpPort})`);
	results.launch = 'PASS';
	for (const c of run) {
		if (c.wait) { spawnSync('sleep', [String(c.wait / 1000)]); }
		current = { name: c.name, args: [], t0: Date.now(), group: groupOf.get(c) };
		const args = typeof c.run === 'function' ? c.run() : c.run;
		current.args = args;
		const t0 = current.t0;
		const unready = c.before?.();
		let o: Out = unready ? { code: -1, json: null, text: '', stderr: '' } : sh([join(scripts, args[0]), '--session', SESSION, ...args.slice(1)], c.stdin);
		let problem = unready ? `before: ${unready}` : judge(c, o);
		let tries = 1;
		// Something still on its way.
		for (; problem && !unready && c.retry && c.retryOn?.test(problem) && tries <= c.retry; tries++) {
			spawnSync('sleep', ['3']);
			o = sh([join(scripts, args[0]), '--session', SESSION, ...args.slice(1)], c.stdin);
			problem = judge(c, o);
		}
		const known = !!problem && !!c.known && (!c.knownWhen || c.knownWhen.test(problem));
		const status = !problem ? 'PASS' : known ? 'KNOWN' : 'FAIL';
		tally[status]++;
		current = null;
		results.cases.push({ name: c.name, status, helper: args[0], args: args.slice(1), problem: problem || '', ms: Date.now() - t0, group: groupOf.get(c) });
		console.log(`${status.padEnd(5)}${String(Date.now() - t0).padStart(6)} ms  ${c.name}${tries > 1 ? ` (${tries} tries)` : ''}${c.known && !problem ? '  (listed as known, passed this time: remove the mark once it passes every run)' : ''}`);
		if (problem) { console.log(`       ${known ? `known: ${c.known}\n       ` : ''}${problem}`); }
	}
} catch (e) {
	tally.FAIL++;
	if (results.launch === 'FAIL') { results.launchProblem = String(e instanceof Error ? e.message : e); }
	else if (current) { results.cases.push({ ...threwResult(current.name, current.args, e, Date.now() - current.t0), group: current.group }); }
	console.log(`FAIL  ${String(e instanceof Error ? e.message : e)}`);
} finally {
	cleanup();
}
console.log(`${tally.PASS} passed, ${tally.FAIL} failed, ${tally.KNOWN} known failures in ${Math.round((Date.now() - start) / 1000)} s`);
if (resultsFile) { writeFileSync(resultsFile, `${JSON.stringify(results, null, '\t')}\n`); }
process.exitCode = tally.FAIL ? 1 : 0;
