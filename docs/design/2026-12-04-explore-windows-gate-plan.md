# Explore: Gate Picks Windows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A plain `/explore` starts one run on the OS the gate picks, `/explore windows` and `/explore linux` force an OS, and each result comment names its OS.

**Architecture:** The gate (`gate.mjs`) answers a second question in the same model call and writes two new outputs. The positron workflow (`test-exploratory.yml`) parses an OS word from the comment, picks the OS from the comment or the gate, and passes `os` and the gate's note to `explore-pr.yml` in positron-builds. The comment renderer adds the OS to the title.

**Tech Stack:** GitHub Actions YAML, bash, Node ESM (`.mjs`) with `node --test`.

**Spec:** `docs/design/2026-12-03-explore-windows-gate-design.md` (this branch). Backtest data: `docs/design/2026-12-03-explore-windows-backtest/`.

## Global Constraints

- Two repos, two PRs. **Part A** is posit-dev/positron-builds. **Part B** is posit-dev/positron. Part A merges first: a workflow dispatch that names an input the target does not declare fails.
- Both branches are stacked on the T2 branches (`midleman/explore-databricks` in each repo, merged in on 2026-12-04). Do not open a PR before posit-dev/positron#17664 and posit-dev/positron-builds#1558 merge; then merge main in. No rebase and no force-push.
- Worktrees: positron `/Users/marieidleman/orca/workspaces/positron/explore-windows-gate`, builds `/Users/marieidleman/orca/workspaces/positron-builds-explore-windows-gate`. Do not push either branch.
- The positron worktree has no root `node_modules`, so the commit hook cannot run. Commit with `--no-verify`; hygiene is checked once at the end from another worktree.
- The gate fails open. A missing or unclear Windows answer means Linux. A gate that fails or writes no file means a Linux run.
- One model call for both gate questions.
- An upstream merge keeps today's path: no model call, no Windows answer, Linux.
- Each run has one PR comment. A declined run edits the "off exploring" comment, as today.
- Tabs in `.mjs` and `.ts`. ASCII punctuation only in code. Code comments are one or two lines.
- Never write a literal `@:` tag in a PR body outside Validation Steps.
- Unit tests: `cd .github/actions/pr-exploratory-test && node --test` (Node from `.nvmrc`).
- Workflow YAML has no unit tests. Each YAML task ends with `actionlint <file>` and the manual dispatch check in Task 9.

## Review Focus

1. **`/explore window title updates`** must treat `window` as focus text, and run the gate-free focused path on Linux. Test in Task 3.
2. **`/explore windows linux`** (two OS words) must start no run and get the bot's answer. Test in Task 3.
3. **A gate answer with `GATE: TESTABLE` but no `WINDOWS:` line** must run on Linux, not fail. Test in Task 1.
4. **`/explore linux` while a plain run waits for the gate** (its comment has no OS yet) must start. An unknown OS is not "the same OS". Covered in Task 6, checked in Task 9.
5. **A `WINDOWS: YES` note with a newline, backtick or 2,000 characters** must reach the agent on one line, capped, and must not break `$GITHUB_OUTPUT`. Test in Task 2.

---

## Part A: posit-dev/positron-builds

Branch `midleman/explore-windows-gate`, in the builds worktree named in Global Constraints.

### Task A1: Accept the gate's choice in `explore-pr.yml` and `explore-gate.yml`

**Files:**
- Modify: `.github/workflows/explore-pr.yml` (inputs near line 34-65, "Validate the request" near line 127, the two explore steps that pass `focus:` near lines 696 and 1192)
- Modify: `.github/workflows/explore-gate.yml:245-271` (the step that writes `explore-gate.json`)

**Interfaces:**
- Produces: `explore-pr.yml` input `priority` (string, default `""`); bot runs may send `os=windows`. `explore-gate.json` gains `windows` (`"true"`, `"false"` or `""`) and `windows_note` (string).
- Consumes: gate action outputs `windows` and `windows_note` (Task 2). They are empty until Part B merges.

- [ ] **Step 1:** Add the `priority` input after `focus`: description "Code to test first; the whole change is still the target. Set by the gate for a Windows run."
- [ ] **Step 2:** In "Validate the request", delete the block that refuses `os != linux` for a bot run, and its comment. Change the `os` input description to "Machine to explore on: linux or windows".
- [ ] **Step 3:** Pass `priority: ${{ inputs.priority }}` to the `pr-exploratory-test` action in both explore steps (Linux and Windows), next to `focus:`.
- [ ] **Step 4:** In `explore-gate.yml`, add `WINDOWS: ${{ steps.gate.outputs.windows }}` and `WINDOWS_NOTE: ${{ steps.gate.outputs.windows_note }}` to the env of the JSON step, and add both to the `jq -n` object as `windows` and `windows_note`. For `status=refused` and `status=error`, write both as `""`.
- [ ] **Step 5:** Run `actionlint .github/workflows/explore-pr.yml .github/workflows/explore-gate.yml`. Expected: no output.
- [ ] **Step 6:** Commit both files: `explore: accept an OS and a priority note from the dispatcher`.

---

## Part B: posit-dev/positron

All paths below are under `.github/actions/pr-exploratory-test/` unless they start with `.github/workflows/` or `.claude/`.

### Task 1: Parse the Windows answer

**Files:**
- Modify: `lib.mjs` (next to `parseGate`, line 176)
- Test: `lib.test.mjs`

**Interfaces:**
- Produces: `parseWindows(text: string): { windows: boolean, note: string } | null`. It reads the first line that starts with `WINDOWS:` (case-insensitive). `YES` with no note returns `null`, as `parseGate` does for a decline with no reason.

- [ ] **Step 1: Write the failing tests**

```js
test('parseWindows reads yes with its note, and no', () => {
	assert.deepStrictEqual(parseWindows('GATE: TESTABLE - x\nWINDOWS: YES - `updateService.win32.ts` branches on install type'), { windows: true, note: '`updateService.win32.ts` branches on install type' });
	assert.deepStrictEqual(parseWindows('windows: no - a shared path'), { windows: false, note: '' });
});
test('parseWindows gives null for a missing line, a bare yes, or text that is not a string', () => {
	assert.deepStrictEqual([parseWindows('GATE: TESTABLE - x'), parseWindows('WINDOWS: YES'), parseWindows('WINDOWS: MAYBE'), parseWindows(undefined)], [null, null, null, null]);
});
```

- [ ] **Step 2:** Run `node --test lib.test.mjs`. Expected: FAIL, `parseWindows` is not exported.
- [ ] **Step 3:** Implement `parseWindows` with a JSDoc comment.
- [ ] **Step 4:** Run `node --test lib.test.mjs`. Expected: PASS.
- [ ] **Step 5:** Commit: `explore: parse the gate's Windows answer`.

### Task 2: The gate asks the Windows question

**Files:**
- Create: `platform-signals.md` (the platform table, moved from `.claude/skills/positron-review/SKILL.md:204-216`)
- Modify: `.claude/skills/positron-review/SKILL.md` (replace the table with a pointer to the new file; keep the sentence that says how to use it)
- Modify: `lib.mjs` (new helpers), `gate.mjs`, `action.yml` (gate outputs near line 137)
- Test: `lib.test.mjs`

**Interfaces:**
- Consumes: `parseWindows` (Task 1), `describeChange` entries (`{ path }`).
- Produces:
  - `NATIVE_SUBMODULES = ['extensions/positron-r/ark']` (exported const).
  - `windowsByRule(entries): string`: the note when a changed path equals a `NATIVE_SUBMODULES` entry, else `''`. Note text: `` `extensions/positron-r/ark` moved: a new Ark binary, built separately for Windows. ``
  - `cleanNote(note: string): string`: one line, whitespace collapsed, at most 500 characters.
  - `windowsQuestion(signals: string): string`: the prompt block for the second question.
  - Gate outputs `windows` (`true` or `false`) and `windows_note`, declared in `action.yml`.

- [ ] **Step 1: Write the failing tests**

```js
test('windowsByRule answers yes for a native submodule bump only', () => {
	assert.match(windowsByRule([{ path: 'extensions/positron-r/ark' }, { path: 'README.md' }]), /positron-r\/ark/);
	assert.strictEqual(windowsByRule([{ path: 'extensions/positron-r/src/ark.ts' }]), '');
});
test('cleanNote gives one capped line', () => {
	assert.strictEqual(cleanNote('a\r\n\tb   c'), 'a b c');
	assert.strictEqual(cleanNote('x'.repeat(2000)).length, 500);
});
test('windowsQuestion states the six rules and the answer format', () => {
	const q = windowsQuestion('| signal | targets |');
	for (const part of ['WINDOWS: YES - ', 'WINDOWS: NO', 'Kallichore', 'This may ship', '@:win', '| signal | targets |']) { assert.ok(q.includes(part), part); }
});
```

- [ ] **Step 2:** Run `node --test lib.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Move the table to `platform-signals.md` and point the skill at it. Run `grep -c "Spawning processes" .claude/skills/positron-review/SKILL.md .github/actions/pr-exploratory-test/platform-signals.md`. Expected: `0` and `1`.
- [ ] **Step 4:** Implement the three helpers. `windowsQuestion` states rules 1 to 5 of the spec's "The gate" section in the model's terms, tells it to use only the Windows rows of the table plus explicit `isWindows` and `win32` branches, and asks for a second line: `WINDOWS: YES - <the code that behaves differently on Windows>` or `WINDOWS: NO`.
- [ ] **Step 5:** Change `gate.mjs`:
  - `emit(testable, reason, note, cost, windows = { windows: false, note: '' })` also writes `windows=` and `windows_note=` (through `cleanNote`) to `$GITHUB_OUTPUT`.
  - The docs-only decline and the upstream-merge pass stay as they are, with the default (no Windows).
  - Append `windowsQuestion(...)` to the prompt, and change "Reply with exactly one line" to two lines. Read `platform-signals.md` next to `gate.mjs`; if the read fails, pass `''` and log it.
  - Replace the blocker "the changed code path only runs on a platform this container is not" with: code that runs only on Windows is TESTABLE with `WINDOWS: YES`; code that runs only on macOS is still a blocker (spec rule 6).
  - After `parseGate`: `const byRule = windowsByRule(entries)`; the Windows answer is `byRule ? { windows: true, note: byRule } : (parseWindows(text) ?? { windows: false, note: '' })`.
  - `main().catch` keeps emitting `true` with no Windows.
- [ ] **Step 6:** Add `windows` and `windows_note` to the outputs of `action.yml`, with the `testable` output as the pattern.
- [ ] **Step 7:** Run `node --test`. Expected: PASS, including `imports.test.mjs`.
- [ ] **Step 8:** Commit: `explore: the gate answers whether a change behaves differently on Windows`.

### Task 3: Parse the OS word from the command

**Files:**
- Create: `command.mjs` (no imports from `lib.mjs`: the `resolve` job has no `npm ci`)
- Test: `command.test.mjs`

**Interfaces:**
- Produces: `parseCommand(rest: string): { timeLimit: string, os: 'auto' | 'linux' | 'windows', twoOses: boolean, focus: string }`. `rest` is the comment text after the command word, already on one line. Order: optional time limit (`^[0-9]+m$`), optional OS word, focus (capped at 500). Run as a script, it reads `$REST` and prints `time_limit=`, `os=`, `two_oses=` and `focus=` lines.

- [ ] **Step 1: Write the failing test**

```js
const p = r => { const { timeLimit, os, twoOses, focus } = parseCommand(r); return [timeLimit, os, twoOses, focus]; };
test('parseCommand reads the time limit, the OS word and the focus', () => {
	assert.deepStrictEqual([
		p(''), p('20m'), p('Windows'), p('win the picker'), p('20M LINUX'), p('window'),
		p('window title updates'), p('windows linux'), p('linux win x'), p('the windows installer'),
	], [
		['', 'auto', false, ''], ['20m', 'auto', false, ''], ['', 'windows', false, ''], ['', 'windows', false, 'the picker'], ['20m', 'linux', false, ''], ['', 'windows', false, ''],
		['', 'auto', false, 'window title updates'], ['', 'windows', true, ''], ['', 'linux', true, 'x'], ['', 'auto', false, 'the windows installer'],
	]);
});
```

- [ ] **Step 2:** Run `node --test command.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement `parseCommand` and the script entry (`if (import.meta.url === pathToFileURL(process.argv[1]).href)`).
- [ ] **Step 4:** Run `node --test`. Expected: PASS.
- [ ] **Step 5:** Commit: `explore: parse an OS word from the /explore command`.

### Task 4: Name the OS in the comment, and give the agent the note

**Files:**
- Modify: `lib.mjs` (`renderPrComment` line 586, `buildTaskLine` line 647), `comment.mjs`, `run.mjs:36,218`, `action.yml`
- Test: `lib.test.mjs`

**Interfaces:**
- Produces:
  - `renderPrComment({ ..., os })` with `os` of `'windows'`, `'linux'` or `''`. Title: `**🔎 Exploratory testing** 9d5a9fe · Windows`. An empty `os` leaves the title as today. The `declined` state never shows an OS.
  - `buildTaskLine(focus, upstream = null, priority = '')`. With a priority and no focus, the diff stays the target and one sentence follows: "Test this first, because it behaves differently on this OS, then test the other changes:" and the quoted note. A focus wins over a priority.
  - Action inputs `os` (comment mode, env `OS`) and `priority` (explore mode, env `PRIORITY`).

- [ ] **Step 1: Write the failing tests**

```js
test('renderPrComment names the OS after the commit', () => {
	const title = os => renderPrComment({ state: 'running', headSha: '9d5a9fe0000', os }).split('\n')[0];
	assert.deepStrictEqual([title('windows'), title('linux'), title('')].map(t => t.replace(/^.*\*\* /, '')), ['9d5a9fe · Windows', '9d5a9fe · Linux', '9d5a9fe']);
});
test('buildTaskLine adds a priority as test-first, and a focus wins', () => {
	const line = buildTaskLine('', null, '`updateService.win32.ts` branches on install type');
	assert.ok(line.includes('Read the diff') && line.includes('Test this first') && line.includes('> `updateService.win32.ts`'));
	assert.ok(!buildTaskLine('the picker', null, 'note').includes('Test this first'));
});
```

- [ ] **Step 2:** Run `node --test lib.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement both changes. Use `·` for the dot, as the title uses `\u{1F50E}`.
- [ ] **Step 4:** Wire the inputs: `comment.mjs` reads `process.env.OS` into `renderPrComment`; `run.mjs` reads `PRIORITY` into `buildTaskLine`. Follow the path that `FOCUS` takes from `run.mjs` to the report page, and show the priority on the report page in the same place, labeled "Tested first". The comment does not show it.
- [ ] **Step 5:** Run `node --test`. Expected: PASS.
- [ ] **Step 6:** Commit: `explore: name the OS in the PR comment and pass the gate's note to the agent`.

### Task 5: `resolve` reads the OS

**Files:**
- Modify: `.github/workflows/test-exploratory.yml` (`workflow_dispatch` inputs line 29, `resolve` lines 121-380, `announce` lines 395-415)

**Interfaces:**
- Consumes: `command.mjs` script (Task 3).
- Produces: `resolve` outputs `os` (`auto`, `linux`, `windows`) and `two_oses` (`true` or empty). `worthiness` output value `os` is a new reason next to `run`, `focus` and `off`.

- [ ] **Step 1:** Add a dispatch input `os`: `type: choice`, options `auto`, `linux`, `windows`, default `auto`, description "Machine to explore on. auto lets the worthiness check pick."
- [ ] **Step 2:** In `resolve`, add a sparse checkout of `.github/actions/pr-exploratory-test/command.mjs` at `github.sha` into `.harness`, before "Check command and membership".
- [ ] **Step 3:** In the comment step, replace the bash that reads `time_limit` and `focus` from `$rest` with one call: `REST="$rest" node .harness/.github/actions/pr-exploratory-test/command.mjs`, and read its four lines into shell variables.
- [ ] **Step 4:** After the membership checks, if `two_oses` is true, write `two_oses=true` and `pr_number` to `$GITHUB_OUTPUT` and exit 0 without `ok=true`.
- [ ] **Step 5:** Write `os=$os` with the other outputs. `worthiness` is `focus` when a focus is named, `os` when `os` is not `auto`, else `run`. The dispatch step does the same with `inputs.os`. An auto-run sends `auto`.
- [ ] **Step 6:** In `announce`: add `needs.resolve.outputs.two_oses == 'true'` to the job's `if`, and a step that posts: "This `/explore` named two operating systems, and one run uses one. Comment `/explore windows` and `/explore linux` separately to start two runs." Pass `os: ${{ needs.resolve.outputs.os != 'auto' && needs.resolve.outputs.os || '' }}` to "Post running comment". Extend the `WHY` text of "Say why the worthiness check is skipped" for the `os` reason: "An OS was named, and the run is then the person's call".
- [ ] **Step 7:** Run `actionlint .github/workflows/test-exploratory.yml`. Expected: no output.
- [ ] **Step 8:** Commit: `explore: read an OS from the /explore command and the dispatch form`.

### Task 6: The repeat check looks at the OS

**Files:**
- Modify: `.github/workflows/test-exploratory.yml:220-240,276-285` (`busy_run` and its caller)

**Interfaces:**
- Consumes: the OS in the comment title (Task 4), `os` from Task 5.

- [ ] **Step 1:** In `busy_run`, also capture the OS from each comment: `(capture("Exploratory testing\\*\\* [0-9a-f]{7} · (?<o>Windows|Linux)").o // "")`, lower-cased, into `seen` as `os`.
- [ ] **Step 2:** Give `busy_run` a second argument, the OS asked for. With `auto`, any going run on the head counts, as today. With `linux` or `windows`, only a run whose comment names that OS counts. A run with no OS yet, or an auto-run with no comment yet, does not count for an OS request.
- [ ] **Step 3:** Call it with `$os`. The call stays inside `if [ -z "$focus" ]`.
- [ ] **Step 4:** Run `actionlint .github/workflows/test-exploratory.yml`. Expected: no output.
- [ ] **Step 5:** Commit: `explore: a repeat /explore is skipped only for the same OS`.

### Task 7: Dispatch on the chosen OS

**Files:**
- Modify: `.github/workflows/test-exploratory.yml` (`worthiness` lines 481-616, `ack-auto` lines 617-658, `dispatch` lines 659-760, `report` line 1053)

**Interfaces:**
- Consumes: `explore-gate.json` fields `windows` and `windows_note` (Task A1); `explore-pr.yml` inputs `os` and `priority` (Task A1).
- Produces: `worthiness` outputs `windows` and `windows_note`. `dispatch` output `os` (`linux` or `windows`), the single place the OS is decided.

- [ ] **Step 1:** In "Read the verdict", read `.windows` and `.windows_note` from the file (the note through the same one-line clean-up as `reason`, capped at 500). Write `windows=true` and `windows_note=...` only in the `testable = true` branch and only when `.windows` is `"true"`. Add both to the job outputs.
- [ ] **Step 2:** In `dispatch`, add a first step `id: os` that writes `os=`: `needs.resolve.outputs.os` when it is not `auto`; else `windows` when `needs.worthiness.outputs.windows == 'true'`; else `linux`. Add `os` to the job outputs.
- [ ] **Step 3:** In "Dispatch the explore run", add `-f "os=$OS"` and `-f "priority=$PRIORITY"` to `args`. `PRIORITY` is `needs.worthiness.outputs.windows_note` when the gate picked Windows, else empty. Add ` [win]` before the suffix of a Windows run's title, inside the 72-character limit.
- [ ] **Step 4:** Rename `ack-auto` to `ack` and let it also run for a comment run that the gate passed: `if` becomes `always() && needs.resolve.outputs.ok == 'true' && needs.worthiness.outputs.testable != 'false' && (inputs.auto_run_pr != '' || (github.event_name == 'issue_comment' && needs.resolve.outputs.worthiness == 'run'))`. Add `announce` to `needs`. Pass `os` (the same expression as Step 2), `comment-id: ${{ needs.announce.outputs.comment_id }}`, `focus`, and `auto-run: ${{ inputs.auto_run_pr != '' }}`. Update every `needs.ack-auto` reference, and the comments that name the job.
- [ ] **Step 5:** In `report`, pass `os: ${{ needs.dispatch.outputs.os }}` to "Post result comment".
- [ ] **Step 6:** Run `actionlint .github/workflows/test-exploratory.yml` and `grep -c "ack-auto" .github/workflows/test-exploratory.yml`. Expected: no output, and `0`.
- [ ] **Step 7:** Commit: `explore: run on the OS the gate or the command picked`.

### Task 8: Backtest the gate's Windows question

**Files:**
- Modify: `docs/design/2026-12-03-explore-windows-backtest/run.mjs` (import `windowsQuestion` and `windowsByRule` from `lib.mjs` and use them, so the backtest asks the shipped question)
- Create: `docs/design/2026-12-03-explore-windows-backtest/results-fixed.json`

- [ ] **Step 1:** Run the backtest over the 67 PRs in `sample.json`, plus #17421, #17532 and #17439. It uses the local `claude` CLI and costs about what the first backtest cost; `results.json` has the per-PR cost.
- [ ] **Step 2:** Check the results against the spec's "Success" section. Yes for #17516, #17510, #17487, #17448, #17401, #17421, #17532 and #17439. No for #17543. At most 2 wrong yes answers outside version bumps.
- [ ] **Step 3:** If a check fails, change the wording in `windowsQuestion`, update its test, and run the failing PRs again. Do not add a rule that names one PR.
- [ ] **Step 4:** Commit the script and `results-fixed.json`: `explore: backtest results for the shipped Windows question`.

### Task 9: End-to-end check after both PRs merge

No files. The workflow runs only from main, so this happens after the merge. Marie starts each run; do not start one without her OK.

- [ ] **Step 1:** `/explore` on an open PR that changes a `.win32.ts` file. Expected: the "off exploring" comment gains `· Windows` when the gate answers, one `explore-pr.yml` run with `os=windows`, and a result comment titled `... · Windows`. The report page shows "Tested first" with the gate's note.
- [ ] **Step 2:** `/explore linux` on the same PR while that run is going. Expected: a second run and a second comment titled `... · Linux`.
- [ ] **Step 3:** `/explore` on a PR with no Windows-specific code. Expected: one Linux run, comment titled `... · Linux`.
- [ ] **Step 4:** `/explore windows linux`. Expected: the two-OS answer and no run.
- [ ] **Step 5:** `/explore window title updates` on any PR. Expected: a focused Linux run with focus "window title updates".
- [ ] **Step 6:** Update #17627 to match the design, after Marie approves the text.
