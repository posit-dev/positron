// Asks the draft gate OS question for each sampled PR via the local claude CLI.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';

const [D, REPO] = process.argv.slice(2);
const sample = JSON.parse(readFileSync(`${D}/sample.json`, 'utf8'));
mkdirSync(`${D}/out`, { recursive: true });

function prompt(c) {
	const stat = execFileSync('git', ['-C', REPO, 'diff', '--stat=200', `${c}^1`, c]).toString();
	return [
		'A Linux exploratory-testing run always happens for this change. Decide whether it ALSO needs a second run on Windows, and answer in one line.',
		'', 'These are the files the change touches:', '', '```', stat, '```', '',
		`Read any of them with \`git -C ${REPO} diff ${c}^1 ${c} -- <path>\`, and the commit message with \`git -C ${REPO} log -1 ${c}\`. Do not rule without reading the parts you rule on.`,
		'', 'Ignore files under `.github/` and `.claude/`, tests, and docs.', '',
		'The Windows run is an agent driving a built Positron desktop app on Windows: UI, console, terminal, settings, opening files and folders, starting Python and R. It cannot test the web build, Remote SSH, WSL, or dev containers.', '',
		'Answer WINDOWS: YES only when BOTH hold:',
		'1. The diff changes code that behaves differently on Windows. Signals: path building or comparison (`/` joined by hand, fsPath vs path, path.sep, drive letters or drive case, spaces, case-insensitive compares, `~` or os.homedir()); spawning processes (shell syntax and quoting, .exe/.cmd/.bat shims, PATH splitting with `:` vs `;`, signals, chmod or executable bits, symlinks); interpreter or tool discovery (Scripts\\python.exe vs bin/python, the registry, conda/pyenv/uv locations, R_HOME); native binaries (ark, kallichore, pet, node-pty, x64 vs arm64); CRLF vs LF in parsed text, file watchers, encodings; explicit isWindows / process.platform === "win32" branches; files only Windows uses.',
		'2. The agent can reach that changed code by using the running app.',
		'', 'A signal word alone is not enough: name the code and how a user reaches it. Code that is cross-platform by construction (uses URI/path APIs correctly, no platform branch) is NO. If unsure, NO.', '',
		'Reply with exactly one line and nothing else:', '',
		'WINDOWS: YES - <the Windows-sensitive code, file, and how a user reaches it>', '', 'or', '',
		'WINDOWS: NO - <why Linux covers it>',
	].join('\n');
}

function run(pr) {
	const out = `${D}/out/${pr.n}.json`;
	if (existsSync(out)) {
		return Promise.resolve();
	}
	return new Promise(res => {
		const p = spawn('claude', ['-p', prompt(pr.c), '--model', 'sonnet', '--output-format', 'json', '--max-turns', '30',
			'--allowedTools', 'Bash(git:*)', 'Read', 'Grep', 'Glob'], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] });
		let s = '';
		p.stdout.on('data', d => s += d);
		p.on('close', () => {
			writeFileSync(out, s || '{}');
			console.log(`done ${pr.n}`);
			res();
		});
	});
}

const queue = [...sample];
await Promise.all(Array.from({ length: 6 }, async () => {
	while (queue.length) {
		await run(queue.shift());
	}
}));

const rows = sample.map(pr => {
	let j = {};
	try {
		j = JSON.parse(readFileSync(`${D}/out/${pr.n}.json`, 'utf8'));
	} catch { }
	const line = (j.result || '').split('\n').find(l => /WINDOWS:/.test(l)) || `(no answer) ${(j.result || '').slice(0, 80)}`;
	return { n: pr.n, t: pr.t, line: line.trim(), cost: j.total_cost_usd ?? 0 };
});
writeFileSync(`${D}/results.json`, JSON.stringify(rows, null, 1));
const yes = rows.filter(r => /WINDOWS:\s*YES/.test(r.line));
console.log(`YES ${yes.length}/${rows.length}; cost $${rows.reduce((a, r) => a + r.cost, 0).toFixed(2)}`);
