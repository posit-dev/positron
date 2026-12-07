# Changing exploratory-test

## How it works

A run is a chain of agents. Each one is a fresh session that sees only what it
is handed:

1. **Explorer** (`explorer.md`) drives Positron through drive-positron's
   helpers and writes two files to the run directory: `report.json`, the
   findings in the shape `renderer/report.schema.json` gives, and `ledger.md`,
   what it ran, the files a repro needs, its logs and screenshots. It checks
   the report with `renderer/lint-json.mjs` until it passes; the pipeline
   runs the same check once it is done and logs what is left.
2. **Verifier** (`verifier.md`) never touches the app. It reads the report,
   the ledger and the diff, and gives each finding a verdict: CONFIRMED, FALSE
   POSITIVE or UNRESOLVED. It also flags a finding that matches a known issue
   or one closed as not planned, and rewrites a title, feature, cause,
   observed or test list the evidence contradicts; the card and the issue say
   when it revised the cause. It replies with a `json` block, which
   `parseVerifyReply` in `finish.mjs` reads, then its notes. Each runner
   reports the files the session read, so a screenshot it lists but never
   opened is asked about once, then shown as not checked. So is a finding
   whose reply has no `setup` list of the run's own setup. An UNRESOLVED
   verdict names the evidence that is missing, for a person to follow up.

Each of them writes what it decided into `report.json`: verdicts, known
issues, and what each pass cost. `renderer/render.mjs` (or `run.mjs` in CI,
through the same `writeRunPage`) then turns `report.json` into `index.html`.

Local and CI runs share every step after the explorer: `completeRun` in
`renderer/pipeline.mjs` checks the report, runs the later passes in order and
writes what each cost, and is given only a way to run an agent. Locally that is `claude -p` (`renderer/agents/claude-cli.mjs`), which uses the
person's own login; in CI it is an Agent SDK session (`run.mjs`). So a change
to the order, a retry or a fallback goes in `pipeline.mjs`, and both get it.
A local run's explorer is a `claude -p` session too, started by `pipeline.mjs
run --brief`; CI starts its own. Either way a time limit is a hook that tells
the agent once it is up (`renderer/time-up-hook.mjs` locally), and the agent
is stopped only if it is still going ten minutes later.

No step after the explorer can fail the run. A crashed or empty reply leaves
the report as the explorer wrote it, with the findings marked unreviewed.

## When a PR gets a run

A run on a PR starts in one of three ways:

1. **Someone comments `/explore`.** `test-exploratory.yml` runs if both the
   commenter and the PR author are active `positron-dev` members and the
   branch is in this repo.
2. **The PR is sent for review and looks worth it.** `test-exploratory-suggest.yml`
   then posts a tip saying to comment `/explore`. Nothing runs until someone does.
3. **The same, and the author is on the auto-run list.** The workflow
   starts `test-exploratory.yml` itself, with no comment, as an experiment
   for one release ([#16610](https://github.com/posit-dev/positron/issues/16610)).

For 2 and 3, a PR goes through three checks, each stricter than the last
about cost:

1. **When:** a reviewer is requested, or a PR that already has one leaves
   draft.
2. **Free checks** (`skipReason` in `suggest-lib.ts`). Skipped if the PR is
   closed or a draft, its branch is on a fork, it targets `release/*`, its
   author is a bot or not an active `positron-dev` member (except
   `positron-projects[bot]` while it is on the auto-run list), the thread already
   has a tip, an `/explore` or a run's result, or no file it changes is
   product code (tests, docs, `.md`, `.github/` and `.claude/` are not).
3. **The judge** (`buildSuggestPrompt`). One model call with no tools reads
   the title, description and diff. It says yes only for a change a user can
   see or do with edge cases a reviewer reading the diff would miss, and no
   when unsure. An error means no. The call runs in posit-dev/positron-builds
   (`explore-suggest.yml`), which holds the Anthropic key, with main's copy of
   `suggest.ts`. When it says no to an auto-run author's PR, the PR gets a
   note with the reason and says to comment `/explore <what to test>` to run
   it anyway. A later "no" edits that note. The note goes once something
   newer speaks for the PR: a tip, or any run's first comment on it. An
   auto-run the gate refuses posts nothing, so the note stays, except a
   refusal the author can act on: merge conflicts, new commits pushed
   while the run was starting, or GitHub not computing the merge. That is
   posted, and the message says to comment `/explore`. Other authors get
   no note.

Every run, however it started, then goes through the worthiness check
(`gate.mjs`, run in positron-builds by `explore-gate.yml`) unless a focus was
given. It is lenient the other way: it
declines only a change it can name a blocker for. On a `/explore` run it says
why in the PR. An automatic run posts nothing until the check passes. If the
check declines it, the PR gets the same "Not run" comment, with how to run it
anyway: comment `/explore <what to test>`, since a focus skips the check.

So a PR gets at most one tip or one automatic run, ever. Commenting
`/explore` runs it again after new pushes. A plain `/explore` while a plain
run on the PR's current commit is still queued or going, automatic or not, is
skipped with a reply linking to that run; one with a focus runs alongside it.

### The auto-run list

`EXPLORE_AUTO_RUN_AUTHORS` is a repo variable (Settings > Secrets and
variables > Actions > Variables): GitHub logins separated by commas. Edit it
to add or remove someone; empty it to end the experiment. No PR needed.

Add `positron-projects[bot]` to auto-run the agent PRs that `claude.yml`
opens. It is the only bot the list lets through, so other bots, such as the
drive-positron nightly's `positron-bot[bot]`, stay skipped.

An automatic run's name starts with `Exploratory auto-run #<PR>`, followed by
the branch, and the suggest workflow skips a PR that already has a run with
that prefix. If starting the run
fails, it posts the tip instead.

Its first PR comment says it was automatic: "Started automatically" when a
run starts, "Checked automatically" when the gate turns the PR down. A
failure comment that replaces it says "Started automatically" too. A report
comment does not: it carries a hidden marker instead, which the outcomes
page reads.

To try the whole path before merging, dispatch `test-exploratory-suggest.yml`
from your branch with dry run off. The run it starts uses your branch's
harness.

### What happened to a run's findings

`node .github/actions/pr-exploratory-test/outcomes.mjs [--pr N] [--out rows.jsonl]`
decides, for each confirmed finding on PRs with a result comment, whether it
was fixed in the PR, fixed later (on main, or its matching issue was closed
as completed), filed as an issue (a matching issue opened after the run is
still open), won't fix (an issue the verifier matched, known or not planned,
is closed as not planned now, or a matching issue opened after the run was
closed that way), not
fixed (the PR merged or closed with no fix found), or is
pending while its PR is open. A filed issue counts as a finding acted on but
not as a fix, and so does won't fix: the team chose to leave the behavior, and
closing an issue that way mustn't raise the % fixed. It diffs the files the
finding's cause names and asks Opus (`--model` picks another) whether the
change addresses it, on your own `claude` login. Older runs published only the page, so their findings are
read from it. Read every "fixed" row before trusting the numbers.
A finding that also happened on a build of main (Origin inherited) is not
counted, since the PR didn't cause it. Two cases still count. If a commit on
the PR fixed it, it counts as fixed in the PR and its row says "Already on
main". If it is the bug the PR was meant to fix (the verifier listed an issue
the PR says it closes as a possible duplicate), the fix didn't hold, and its
row says "Fix didn't hold". An inherited finding doesn't wait for its PR to
merge: a matching issue marks it filed as an issue even while the PR is open.
Rows in the Already on main group show what became of the finding: its issue
number, Fixed later, or Won't fix.

Runs from before main was replayed have no trusted origin. Their origins
were checked by hand and are set in `finding-overrides.json`, keyed by
`<run>#<finding>`, with a reason (`why`) for each. An entry there wins over the
report's own origin. An entry can also set `outcome` for a finding the checks
get wrong; its `why` shows as the evidence, and no model check runs for it.

`node .github/actions/pr-exploratory-test/outcomes-page.mjs rows.jsonl > outcomes.html`
turns those rows into the PR outcomes page: how many findings developers fixed, and how many
before merging, a bar of every outcome, the fix rate by severity, and collapsible
By PR and Evidence sections. Clicking a bar segment opens the evidence for
that outcome, with links to each report, PR and fixing commit or issue.
A date picker narrows everything to findings whose run was posted in the last
7, 30 (the default) or 90 days, all time, or a custom range, kept in
`?range=`. The page embeds every row and filters in the browser; without
JavaScript it shows all time.
Hovering or focusing a PR link shows a card with the PR's title, author, size
and the first paragraph of its description, saved on each row (`prPreview`)
when the rows are built, so the page makes no GitHub calls.

positron-builds' `explore-outcomes.yml` does both every night and deploys the page to
Posit Connect with `outcomes-publish.mjs`. The content was made once with
`CONNECT_API_KEY=<your key> node outcomes-publish.mjs create`, which prints
its GUID; that went in the `EXPLORE_OUTCOMES_CONNECT_GUID` repo variable. Only
its owner can open it until others are added in Connect, and if the user
behind the workflow's `CONNECT_API_KEY` isn't the owner, add them as a
collaborator so the deploy is allowed. The rows go
up beside the page, and the next run passes them as `--previous`, so a
finding already fixed is kept rather than checked again. Not fixed isn't
final: a matching issue moves it to filed as an issue, and a later fix, or that
issue closing as completed, moves it to fixed later. For a not-fixed
finding on a merged PR, the answer to whether the PR fixed it is
kept too, since that diff can't change; the checks for a later fix on main or
a matching issue still run every night. Each row also saves the model replies
its checks used, and the next run reuses a reply when the model and the prompt
are exactly the same, so an unchanged diff or issue costs no model call. A
reply from a cut diff, or one that answered unclear, is asked again. A merged PR that no longer changes
any of the finding's files, though the tested commit did, is change dropped:
what the run found never shipped, so it is left out of the % fixed. An answer read from a diff that
was cut for length is never kept, so it is asked again. To check every
finding again, as after a change to the checks, run the workflow by hand
with `recheck` on. In
CI the model is reached through the API (`--api`), and a call that takes
more than 10 minutes counts as unclear.

### Where filed issues end up

`node .github/actions/pr-exploratory-test/triage.mjs --out triage.json` reads
every `ai-discovered` issue whose body links to a report finding and records
where it stands today: completed, in a release or backlog milestone, in
Future, closed another way, or awaiting triage (no milestone). Severity comes
from the report and the skill version from the run's `stats.json`. Issues
with no report link are left out, unless `--outcomes rows.jsonl` (the
PR outcomes rows) matched one to a finding and it mentions the PR the
report ran on; those are marked matched. The model match alone isn't enough,
since someone could find the same bug on their own. It makes no model calls.

`node .github/actions/pr-exploratory-test/triage-page.mjs triage.json > triage.html`
turns that into the Triage outcomes page: a bar of every outcome, the same
outcomes by severity and by feature, the type, source and skill version
counts, and every issue. Selecting a bar segment lists those issues, and
`?issue=N` lists one, which is how the PR outcomes page links to it.

The two pages share a top row (a switch between them and the date picker)
and a footer, from `explore-pages.mjs`. The same nightly workflow builds
both, in separate jobs; triage runs after publish so it reads that night's
rows. The triage job runs only once the
`EXPLORE_TRIAGE_CONNECT_GUID` repo variable is set, from
`CONNECT_API_KEY=<your key> node outcomes-publish.mjs create triage`.

## Where things live

The top of `renderer/` holds only what gets run: the pipeline, `render.mjs`,
lint, publishing and the scripts the explorer calls, each with its test. What
they use is in four folders: `page/` builds the report page, `lint/` holds the
write-up rules, `agents/` starts agents and reads their replies, and `shared/`
holds the text helpers and the ledger parser.

| To change | Edit |
|---|---|
| What an agent is told | `explorer.md`, `verifier.md` |
| Why each agent's rules exist, and what checks them | `RULES.md` |
| Step order, retries, fallbacks | `renderer/pipeline.mjs` |
| How a local run starts an agent, and its time limit | `renderer/agents/claude-cli.mjs`, `renderer/time-up-hook.mjs` |
| The verifier's prompt and how verdicts are applied | `renderer/agents/finish.mjs` |
| The report format | `explorer.md` (what to write), `renderer/report.schema.json` (the shape), `renderer/lint-json.mjs` (runs every check on report.json: against the ledger, and the write-up rules), `renderer/lint/lint-wording.mjs` and `renderer/lint/lint-ledger.mjs` (the write-up rules), `renderer/lint/lint-rules.mjs` (each rule's ID and severity), `renderer/page/report-json.mjs` (what the page reads) |
| Reading the ledger | `renderer/shared/ledger.mjs` |
| The page | `renderer/page/html.mjs` (template), `renderer/page/report-css.mjs` (tokens), `renderer/page/page-scripts.mjs` (its scripts), `renderer/page/page-common.mjs` (icons and shared helpers), `renderer/shared/text.mjs` (markdown to safe HTML) |
| A finding card's agent prompt (also saved as `findings/finding-<n>.md` for `@claude fix finding <n>`), GitHub issue and feedback links | `renderer/page/card-actions.mjs` |
| Linked issues the agents see | `renderer/known-issues.mjs` |
| Secrets | `renderer/redact.sh` (text), `renderer/scan-shots.mjs` (screenshots) |
| Publishing a local run | `renderer/publish.sh` |
| Run stats, usage counts | `renderer/stats.mjs`, `renderer/shared/usage.mjs` |
| CI's prompt and agent sessions | `.github/actions/pr-exploratory-test/run.mjs`, `lib.mjs`, `session.mjs` |
| Whether a PR gets a run | `gate.mjs` (declines `/explore`), `suggest.ts` (suggests it) |
| The PR comment | `renderPrComment` in `lib.mjs`, posted by `comment.mjs` |
| The workflows | `test-exploratory.yml` (`/explore` and manual runs), `test-exploratory-suggest.yml`, `exploratory-test-checks.yml`; in positron-builds, `explore-pr.yml`, `explore-gate.yml`, `explore-lane.yml` (the per-run branches), `explore-suggest.yml`, `explore-outcomes.yml` |

Launching and driving the app belongs to drive-positron. See its
[CONTRIBUTING.md](../drive-positron/CONTRIBUTING.md).

## Rules

- **Bump the version when a run could find or judge findings differently.**
  That is `metadata.version` in SKILL.md; `versioned-files.txt` lists the
  files that count: the prompts, the lint, and the code that sets what agents
  may do and turns their replies into the report. Add a new file of that kind
  to it. Stats and feedback are grouped by version, so
  such a change under an old number muddies both. One bump per PR is enough. A
  change to how the page looks needs none.
- **A rule in `explorer.md` lands with proof it works:** a lint check with a
  test that fails without it, or a comparison of full runs. A lint check gets an ID and a
  severity in `lint-rules.mjs`. Add or update its row in `RULES.md` in the
  same PR, naming the ID, and read that file before cutting one.
- **Verdicts annotate, they never delete.** A wrong FALSE POSITIVE that
  removed a real finding would be invisible to everyone.
- **Order lives in `pipeline.mjs`.** Don't add a step to SKILL.md or to
  `run.mjs`. They only say how to run an agent.
- **CI-only facts stay in `run.mjs`.** The pre-attached session and the
  skipped prelaunch go in its prompt tails, not in the agent files, which
  local runs read too.
- **A format change lands in three places at once:** `explorer.md`,
  `report.schema.json` and `report-json.mjs`, with a test.
  `explorer-format.test.mjs` checks explorer.md's templates against the
  schema, but the schema accepts fields it does not name, so a field the page
  never reads is dropped without a word.
- **Decide what publishing does with a new run-directory file.**
  `publish.sh` strips working files and redacts the rest. A file it doesn't
  know about gets uploaded.
- **New `.mjs` files go on `.eslint-allowed-javascript-files`**, beside the
  others. ASCII only, tabs for indentation.

## Test it

```bash
(cd .claude/skills/exploratory-test/renderer && npm ci && node --test)   # ~10 s
(cd .github/actions/pr-exploratory-test && npm ci && node --test)        # ~1 s
```

`exploratory-test-checks.yml` runs both, plus the version check, on any PR
that touches these folders.

No test runs a real agent. For a change to a prompt or to the pipeline,
replay a saved run: copy a run directory whose `report.json` is as the
explorer left it, and run `node renderer/pipeline.mjs run <copy> --repo <checkout>
--base <sha> --head <sha>` on it. A replay sends no usage row: a CI run has
`cost.json`, and a local one keeps the `usage-reported` marker from its first
render. That covers everything after the explorer. For the explorer,
run the skill locally on a small branch, or run `explore-pr.yml` by hand in
positron-builds, from a throwaway branch cut from its main, with `harness_ref`
set to your branch. `test-exploratory.yml` and a `/explore` comment always run
main's copy of the harness, so they won't test your change.

`page/page.test.mjs` pins the whole page, less its stylesheet and scripts,
for two saved runs under `renderer/fixtures/`, and the scenes in `page/report.test.mjs` pin the cases
those runs do not reach, each named for what the page should do in it
(`fixtures/scenes.expected.txt`). Lint's cases are scenes too, in
`lint/lint-ledger.test.mjs` (`fixtures/lint-scenes.expected.txt`). A change
fails them at the first line that moved; when the change is meant, run
`UPDATE_PAGES=1 node --test page/page.test.mjs page/report.test.mjs
lint/lint-ledger.test.mjs` from `renderer/` and review the diff of the saved
output before committing it. A new case gets a scene, not a test of its
markup or message.

To see a template change on a past run, re-render it:
`node renderer/render.mjs <run dir>/report.json`.
