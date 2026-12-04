# Explore: let the gate add a Windows run (#17627)

## Why

Today an exploratory test runs on Linux unless someone starts a Windows run by manual dispatch. Some PRs change code that behaves differently on Windows, and a Linux run cannot find those bugs. I want the gate to add a Windows run when a PR needs one, and I want people to ask for a Windows run from a PR comment.

This is Phase 1 of #17376. T1 (#17624) and T2 (#17625) made the Windows explore job work end to end, with the same interpreters, Postgres and Databricks as Linux.

## How it works today

1. Someone comments `/explore [time limit] [focus]` on a PR, or the auto-run experiment starts a run. A manual dispatch of `test-exploratory.yml` is the third way.
2. The `resolve` job reads the comment. An optional time limit (`20m`) comes first, and the rest of the line is the focus.
3. If there is no focus, the `worthiness` job runs the gate (`gate.mjs`) in positron-builds through `explore-gate.yml`. The gate answers TESTABLE or NOT TESTABLE with a reason. `explore-gate.yml` writes `explore-gate.json` with `status`, `testable`, `reason` and `cost`. A named focus skips the gate.
4. The `dispatch` job starts one `explore-pr.yml` run in positron-builds on a lane branch (`explore-run/<run>`), waits for it, and collects one result per model.
5. The bot posts one comment when the run starts (the "off exploring" comment). The `report` job edits that comment into the result: a title with the commit, one line of counts (`1 moderate · 1 minor`), and a "View report" link. GitHub sends no notification for the edit.

`explore-pr.yml` already has an `os` input (`linux` or `windows`). It refuses `windows` when the bot starts the run, so today only a manual dispatch reaches Windows.

## Goals

- The gate decides whether a PR also needs a Windows run, and gives that run a narrow focus.
- A PR comment can choose the OS: Linux, Windows, or both.
- One PR comment shows the result for each OS, in today's format.

## Non-goals

- One merged report with duplicate findings marked "both". That is Phase 2.
- A Windows-only answer from the gate. The gate answers `linux` or `linux + windows`. A person can still ask for Windows only.
- macOS.

## Anti-goals

- A Linux result that waits for Windows. Windows builds more slowly, and a Windows run that hangs must not hold back the Linux result.
- A comment that changes for every PR. A PR that runs only on Linux must look the same as today.
- A gate bug that skips runs. The gate fails open today, and the Windows question must fail open too. If the Windows answer is missing or unclear, only Linux runs.

## Constraints

- The gate and the explore runs execute in positron-builds, which holds the Anthropic key. The positron workflow holds only the dispatch app key.
- Only main hands its harness SHA to positron-builds.
- Each bot run in positron-builds runs from its own lane branch, cut from main.
- A Windows explore run costs more and takes longer than a Linux one. The backtest says the gate adds Windows to about 12% of PRs.

## Approaches

I considered three ways to run and report two OSes.

1. One comment, filled in as each OS finishes. The Linux line appears first, and the Windows line says "pending" until its run ends. Linux results arrive as fast as today. This extends the comment people already know.
2. One comment, posted when both runs end. This is the tidiest result, but Linux waits for Windows, and a stuck Windows run holds back both.
3. Two comments, one for each OS. This is the simplest to build, but readers get two results for one request, which is confusing.

Marie picked approach 1. The missing notification is not new, because today's comment also finishes silently.

## The design

### The comment command

The command takes OS words before the focus. The order of the OS words does not matter, and case does not matter.

| Command | Linux | Windows |
|---|---|---|
| `/explore` | Always | Only if the gate finds Windows-specific code |
| `/explore linux windows` | Yes | Yes |
| `/explore windows` | No | Yes |
| `/explore linux` | Yes | No, even if the gate would add Windows |

- `win` and `windows` both mean Windows.
- `window` means Windows only when nothing follows it (`/explore window`). If text follows it, `window` is the first word of the focus. Focus text like "window title updates" starts with that word.
- `linux` means Linux.
- A naming of an OS chooses only where the run happens. Without a focus, the gate still runs and can still decline the whole run, as it does today. A focus still skips the gate.
- `/explore windows` with no focus runs the gate. If the gate finds Windows-specific code, the Windows run gets the gate's narrow focus. If it finds none, the Windows run tests the whole PR, as a Linux run does.
- `/explore linux windows <focus>` gives the same focus to both runs.

The manual dispatch form gets an `os` input with the values `auto`, `linux`, `windows` and `both`. `auto` is the default and means the same as a plain `/explore`. An auto-run uses `auto`.

### The gate

The gate keeps its TESTABLE question and gets a second one: does the changed code behave differently on Windows? It answers yes or no and, for yes, a short focus that names that code. `explore-gate.yml` adds the answer to `explore-gate.json` as two new fields, and the `worthiness` job returns them as outputs.

The Windows question follows the rules from the #17627 backtest:

1. Version bumps follow a fixed rule. A bump of a native binary (Kallichore, Ark, PET, ruff, pyrefly) means yes. An extension that is the same on every OS means no. A change to a submodule path such as `extensions/positron-r/ark` counts as a bump of that binary.
2. A shared code path that Linux also runs means no.
3. "This may ship" is not evidence.
4. An `@:win` tag on a PR that is not a bump is a hint to look harder, not a rule. Bump PRs carry the tag by default, so the gate ignores it there.
5. The Windows question does not ask whether the agent can reach the code. The TESTABLE question already decides that. The Windows question asks only whether the code behaves differently on Windows.
6. Today the gate declines a change whose code runs only on another platform. When the code runs only on Windows, the gate must answer TESTABLE with Windows yes, not decline.

The signals come from the Windows rows of the platform table in the positron-review skill (#17435), plus explicit `isWindows` and `win32` branches. I move that table into one reference file that both the positron-review skill and the gate read.

### The runs

The `dispatch` and `report` jobs run once for each chosen OS. Each OS gets its own lane branch, its own `explore-pr.yml` run with `os` set, and its own report page. Each run gets the time limit from the command. The Windows run gets the gate's Windows focus, or the person's focus, or no focus, as the command table says.

In positron-builds, `explore-pr.yml` accepts `os=windows` from the bot.

If the gate declines, neither OS runs, and the declined note is the same as today.

An upstream VS Code merge always gets Windows as well as Linux. Today the gate passes these merges without a model call, and that stays. Merges come about once a month, and they often change code that runs only on Windows.

### A request while a run is going

Today a `/explore` with no focus is skipped when a run is already going on the same commit. An auto-run counts as a run. With this change, the check looks at each OS on its own:

- A request is skipped only for an OS that already has a run going on that commit.
- `/explore windows` while a Linux-only run is going starts a Windows run. That Windows run adds its line to the comment that already exists, and it does not post a new comment.
- A plain `/explore` while a Windows run is going starts the Linux run, plus Windows only if Windows is not already running.
- A plain `/explore` while a Linux run is going is skipped when the gate of that run decided about Windows. If that run came from `/explore linux`, no gate decided about Windows: the plain `/explore` runs the gate and starts a Windows run if the gate says yes. It does not start a second Linux run.
- If every requested OS is already running, the bot answers "already running", as today.

The comment records, for each OS, a machine-readable marker that the check reads: the OS, the positron-builds run ID, and how the OS was chosen (by the gate or by the person). For example: `<!-- explore-run os=windows run_id=123 chosen=person -->`. The check uses the run ID to ask the positron-builds Actions API whether that run is still going. It does not use the run ID of the positron workflow. A request with a focus is never a repeat, as today.

### The result comment

A run on Linux only keeps today's comment exactly, with no OS label.

When Windows is in the run, each OS gets its own line, in today's format:

```
🔎 Exploratory testing 9d5a9fe

Linux · 1 moderate · 1 minor   View report →
Windows · pending              View run →
```

- A line that is still running says "pending" and links to its run.
- When the run ends, the line shows the counts and "View report", as today.
- If the run fails or times out, its line says so and links to the run. The other line stays as it is.
- The runs can end in any order. GitHub replaces the whole comment body on each edit, so two `report` jobs that edit at the same moment can lose a line. A read-and-check loop cannot fully stop this: a job can check its line, exit, and then lose it to a later write from the other job. So the `report` jobs for one comment share a GitHub Actions concurrency group (keyed by the comment ID, without cancel-in-progress). The second job waits until the first one ends, then reads the latest body and changes only its own line. Every job that edits the comment uses this group, including the one that adds the "Windows · pending" line. A group holds only one waiting job, and with two OSes that is enough.
- A Windows-only run shows only the Windows line.
- The Windows focus shows on the Windows report page, not in the comment.

For a `/explore` comment, the "off exploring" comment is posted before the gate runs. If the gate adds Windows, the comment gets the "Windows · pending" line after the gate answers, and the Linux line gets its "Linux ·" label at the same time. A comment never shows one labeled line next to one unlabeled line. For an auto-run, the comment is posted after the gate, so it can show both lines from the start.

Until Phase 2, a bug that shows on both OSes can appear in both reports. The Windows focus is narrow, so I expect this to be rare.

## Left to the builder

- The names of the new gate outputs and JSON fields, and how the gate prompt asks the second question.
- How each `report` job finds and changes only its own line, for example with a hidden marker for each OS in the comment body.
- How the per-OS legs are written in the workflow (a matrix or two jobs).
- The exact wording for a failed or timed-out line.
- Where the shared platform table file lives, as long as both readers can reach it in their checkouts.

## Calls I made

These are my calls, not decisions that Marie made. She can change each one.

- The submodule rule is code, not a prompt rule. `gate.mjs` maps a change to a native binary's submodule path (for example `extensions/positron-r/ark`) to Windows yes before it asks the model. Only code makes the #17421 case certain. The other version-bump rules stay in the prompt.
- The gate gets the requested OSes as a new input. When only Windows is requested, the gate judges TESTABLE against the Windows environment description (`environment('win32')` in `lib.mjs`), not the Linux one. After T2, both descriptions list Postgres and Databricks, so the two rarely disagree.
- A diff with only tests, docs or CI files is still declined for every OS.
- The gate gives one TESTABLE verdict for the whole PR. When Linux is requested, it judges against the Linux description. Code that runs only on Windows is TESTABLE with Windows yes (rule 6), and Linux still runs, because Linux always runs when the PR is testable. The gate declines the whole run only when no requested OS can test it.

## Success

The backtest data (the 67 PRs, the draft prompt, the script and the results) is in `docs/design/2026-12-03-explore-windows-backtest/`.

- I run the fixed Windows question over the 67 PRs. It must answer yes for the 5 correct ones, for #17421, and for #17532 and #17439, which change code that runs only on Windows. It must answer no for the version-bump noise. Outside version bumps, it can give at most 2 wrong yes answers.
- A `/explore windows` comment on a test PR produces a Windows run and a comment with only a Windows line.
- A PR that the gate flags produces one comment where the Linux line fills in first and the Windows line fills in later.
