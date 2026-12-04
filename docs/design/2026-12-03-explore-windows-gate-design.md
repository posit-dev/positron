# Explore: let the gate pick Windows for a PR (#17627)

Status: draft. This version replaces the first design, which added a Windows run next to the Linux run. The default in this version (one OS for each PR) is a question to the author of #17376. #17627 says "Linux always runs", so the ticket must change if this design is approved.

## Why

Today an exploratory test runs on Linux unless someone starts a Windows run by manual dispatch. Some PRs change code that behaves differently on Windows, and a Linux run cannot find those bugs. Most Positron users are on Windows. I want the gate to send a PR to Windows when the PR needs it, and I want people to ask for an OS from a PR comment.

This is Phase 1 of #17376. T1 (#17624) and T2 (#17625) made the Windows explore job work end to end, with the same interpreters, Postgres and Databricks as Linux.

## How it works today

1. Someone comments `/explore [time limit] [focus]` on a PR, or the auto-run experiment starts a run. A manual dispatch of `test-exploratory.yml` is the third way.
2. The `resolve` job reads the comment. An optional time limit (`20m`) comes first, and the rest of the line is the focus.
3. If there is no focus, the `worthiness` job runs the gate (`gate.mjs`) in positron-builds through `explore-gate.yml`. The gate answers TESTABLE or NOT TESTABLE with a reason. `explore-gate.yml` writes `explore-gate.json` with `status`, `testable`, `reason` and `cost`. A named focus skips the gate.
4. The `dispatch` job starts one `explore-pr.yml` run in positron-builds on a lane branch (`explore-run/<run>`), waits for it, and collects one result for each model.
5. The bot posts one comment when the run starts (the "off exploring" comment). The `report` job edits that comment into the result: a title with the commit, one line of counts (`1 moderate · 1 minor`), and a "View report" link.

`explore-pr.yml` already has an `os` input (`linux` or `windows`). It refuses `windows` when the bot starts the run, so today only a manual dispatch reaches Windows.

## Goals

- The gate picks one OS for each PR: Windows when the changed code behaves differently on Windows, Linux for all other PRs.
- A PR comment can force an OS.
- Each result comment names its OS.

## Non-goals

- Two OSes from one request. A person who wants both sends two comments.
- One report that merges the findings from two OSes. That is Phase 2 of #17376.
- One explorer that drives several machines in one run. That is the design in #17376. I postpone it. See "Approaches".
- macOS.
- A cost limit for each OS.

## Anti-goals

- A comment format that differs from PR to PR. Each run has one comment, and the comment always has the same parts.
- A gate bug that skips runs. The gate fails open today, and the Windows question must fail open too. If the Windows answer is missing or unclear, the run goes to Linux.
- A gate that costs much more for a Linux PR than it costs today.

## Constraints

- The gate and the explore runs execute in positron-builds, which holds the Anthropic key. The positron workflow holds only the dispatch app key.
- Only main hands its harness SHA to positron-builds.
- Each bot run in positron-builds runs from its own lane branch, cut from main.
- A Windows run is slower than a Linux run. Windows runs took 40 to 75 minutes in the week of 2026-12-01. Linux runs took about 30 minutes.
- The backtest says that the gate picks Windows for about 12% of PRs.

## Approaches

I considered three ways to test on Windows.

1. One explorer drives Linux, Windows and macOS in one run, and picks the OS for each scenario. This is the request in #17376. It keeps one agent with all the context. But the agent, the helpers and Positron are on one runner today. This approach needs remote helpers, a network link between runners that run PR code (a new tailnet access policy and a security review), and a way to start a machine in the middle of a run. I postpone it until the simpler approach shows a gap.
2. Linux always runs, and a Windows PR gets a second run on Windows with a narrow focus. The Linux result stays as fast as today. But a Windows PR costs two builds and two agent runs, and one comment must report on two runs that end at different times.
3. Each PR gets one run. A Windows PR runs on Windows and all other PRs run on Linux. This costs less and changes little: one run, one report, one comment. A Windows PR gets a slower result, and nothing explores Linux on that PR.

This design uses approach 3. The gap is small for most Windows PRs. A full Windows run tests the same feature logic that a Linux run tests. The run only misses a bug in the same change that shows only on Linux. A person can close the gap with `/explore linux`.

## The design

### The comment command

The command takes one OS word before the focus. Case does not matter.

| Command | What runs |
|---|---|
| `/explore` | One run. The gate picks Windows or Linux. |
| `/explore windows` | One run on Windows. |
| `/explore linux` | One run on Linux. |

- `win` and `windows` both mean Windows.
- `window` means Windows only when nothing follows it (`/explore window`). If text follows it, `window` is the first word of the focus. Focus text such as "window title updates" starts with that word.
- `linux` means Linux.
- An OS word skips the gate, as a focus does. The person asked for the run, so the run starts.
- A focus can follow the OS word: `/explore windows the interpreter picker`.
- A command that names two OSes does not start a run. The bot answers that one run uses one OS, and that two comments start two runs.

The manual dispatch form gets an `os` input with the values `auto`, `linux` and `windows`. `auto` is the default and means the same as a plain `/explore`. An auto-run uses `auto`.

### The gate

The gate keeps its TESTABLE question and gets a second one: does the changed code behave differently on Windows? It answers yes or no. For yes, it also gives a short note that names that code. `explore-gate.yml` adds the answer to `explore-gate.json` as two new fields, and the `worthiness` job returns them as outputs.

The Windows question follows the rules from the #17627 backtest:

1. Version bumps follow a fixed rule. A bump of a native binary (Kallichore, Ark, PET, ruff, pyrefly) means yes. An extension that is the same on every OS means no. A change to a submodule path such as `extensions/positron-r/ark` counts as a bump of that binary.
2. A shared code path that Linux also runs means no.
3. "This may ship" is not evidence.
4. An `@:win` tag on a PR that is not a bump is a hint to look harder, not a rule. Bump PRs carry the tag by default, so the gate ignores it there.
5. The Windows question does not ask whether the agent can reach the code. The TESTABLE question already decides that. The Windows question asks only whether the code behaves differently on Windows.
6. Today the gate declines a change whose code runs only on another platform. When the code runs only on Windows, the gate must answer TESTABLE with Windows yes, not decline.

The signals come from the Windows rows of the platform table in the positron-review skill (#17435), plus explicit `isWindows` and `win32` branches. I move that table into one reference file that both the positron-review skill and the gate read.

An upstream VS Code merge stays as it is today. The gate passes it without a model call, so it gets no Windows answer and runs on Linux. A person can add `/explore windows`.

### The run

The `dispatch` job starts one `explore-pr.yml` run with `os` set. In positron-builds, `explore-pr.yml` accepts `os=windows` from the bot.

A Windows run that the gate picked tests the whole PR. The gate's note goes to the agent as a priority, not as a limit: test the Windows-specific code first, then the other changes. A Windows PR must not get less testing than other PRs.

The note does not use the `focus` input of `explore-pr.yml`. A focus limits the agent to the named area. The note needs a new input, and the agent's instructions must say "test this first", not "test only this".

A Windows run that a person forced without a focus tests the whole PR and has no note, because the gate did not run.

If the gate declines, no run starts. The `report` job edits the "off exploring" comment into the declined note, as today, so the PR gets one comment for one request.

If `explore-gate.yml` fails or writes no answer, the run goes to Linux, as an unclear Windows answer does. The comment gets its `· Linux` label as usual.

### A request while a run is going

Today a `/explore` with no focus is skipped when a run is already going on the same commit. The check now looks at the OS:

- A plain `/explore` is skipped when a run is going on that commit on either OS.
- `/explore windows` or `/explore linux` is skipped only when a run on that OS is going on that commit.
- A request with a focus is never a repeat, as today.

So `/explore linux` while a Windows run is going starts a second run with its own comment.

### The result comment

Each run has one comment, as today. The comment now names the OS after the commit:

```
🔎 Exploratory testing 9d5a9fe · Windows

1 moderate · 1 minor   View report →
```

- A Linux run shows `· Linux` in the same place.
- For a `/explore` comment, the "off exploring" comment is posted before the gate runs, so it has no OS at first. The OS appears when the gate answers. For an auto-run, the comment is posted after the gate, so it shows the OS from the start.
- The gate's Windows note shows on the report page, not in the comment.
- Two runs on one PR give two comments. The OS label shows which report is which.

## Left to the builder

- The names of the new gate outputs and JSON fields, and how the gate prompt asks the second question. One model call for both questions is better than two, because the gate runs on every PR.
- The name of the new `explore-pr.yml` input that carries the gate's note, and the wording that tells the agent to test that code first.
- How the "run is going" check learns the OS of a run, for example a hidden marker in the comment.
- The exact wording of the bot's answer to a command that names two OSes.
- Where the shared platform table file lives, as long as both readers can reach it in their checkouts.

## Calls I made

These are my calls, not decisions that Marie made. She can change each one.

- An OS word skips the gate, so `/explore windows` on a PR with only docs changes still starts a run. #17627 says that the comment "forces a Windows run", and a focus skips the gate in the same way today.
- A command that names two OSes starts no run. The other choice is to start two runs from one comment.
- The submodule rule is code, not a prompt rule. `gate.mjs` maps a change to a native binary's submodule path (for example `extensions/positron-r/ark`) to Windows yes before it asks the model. Only code makes the #17421 case certain. The other version-bump rules stay in the prompt.
- The gate gives one TESTABLE verdict for the PR. It judges against the Linux environment description (`environment('linux')` in `lib.mjs`). The one exception is code that runs only on Windows, which is TESTABLE with Windows yes (rule 6). After T2, both descriptions list Postgres and Databricks, so the two rarely disagree.
- A diff with only tests, docs or CI files is still declined when the gate runs.
- A plain `/explore` is skipped when a run is going on either OS. The other choice is to run the gate and skip only if it picks the OS that is already going.
- The list of the 5 correct yes answers in "Success" is my reading of the backtest results against the six rules. The first backtest did not record which 5 it counted. By the same reading, #17465 and #17536 are the wrong yes answers outside version bumps.

## Backtest of the built gate (2026-12-04)

I ran the built `gate.mjs` over the 67 PRs. Three of them ran twice. The data is in `results-fixed.json` and the script is `run-gate.mjs`, both in the backtest folder.

- All 8 PRs that must get yes got yes. #17439 got yes in 1 of its 2 runs.
- #17543 got no.
- 4 other PRs got yes: #17536 (it also bumps Kallichore, so my reading above was wrong), #17466 (an Ark bump), #17505 and #17399 (each has an explicit platform branch). I count none of them as wrong.
- The gate picked Windows for 12 of the 67 PRs, which is 18%.
- The gate declined 15 of the 67 PRs as not testable before it asked the Windows question.
- The 70 runs cost $8.30, which is $0.12 for each run.
- The gate's rule for old test helpers was not part of this measure. All these PRs are older than the helpers, so the rule sends each of them to Linux.


## Success

The backtest data (the 67 PRs, the draft prompt, the script and the results) is in `docs/design/2026-12-03-explore-windows-backtest/`.

- I run the fixed Windows question over the 67 PRs. The draft question answered yes for 8 of them. The fixed question must keep the 5 correct ones: #17516, #17510, #17487, #17448 and #17401. It must also answer yes for #17421, and for #17532 and #17439, which change code that runs only on Windows. It must answer no for #17543, a bump of an extension that is the same on every OS. Outside version bumps, it can give at most 2 wrong yes answers.
- A plain `/explore` on a PR that the gate flags produces one Windows run and one comment with `· Windows`.
- A plain `/explore` on a PR that the gate does not flag produces one Linux run and one comment with `· Linux`.
- A `/explore linux` comment while that Windows run is going produces a second run and a second comment with `· Linux`.
