---
name: merge-upstream-vscode
description: This skill should be used when merging upstream changes from vscode-server into the Positron IDE repository. Invoke it when the git repository contains the conflicted changes from an upstream merge.
---

# Merge Upstream VSCode

## Background

Positron is a fork of a project called 'vscode-server'
(https://github.com/rstudio/vscode-server), which is _itself_ a fork of VS Code,
aka Code OSS (https://github.com/microsoft/vscode). vscode-server is a version
of Code OSS that has been customized to run in Posit Workbench (annotated in the
source as PWB). Positron, this repository, is a fork of vscode-server, and runs
in both Posit Workbench and as a standalone desktop app for macOS, Windows, and
Linux.

On a regular basis, changes are merged from Code OSS into vscode-server, and
then from vscode-server into Positron.

The skill is typically invoked in the middle of a cherry-pick merge from
vscode-server into Positron. The working tree is dirty and contains conflicted
changes from the upstream merge.

Your goal is to resolve the conflicts that arise in this second phase until the
code compiles cleanly and passes tests.

## General Principles

### Extension

Positron's main goal is to _extend_ Code OSS with addtional functionality; only
in a few places do we actually need to override or modify the upstream code. So
where genuine conflicts are encountered, your goal should generally be to resolve
them in a way that preserves Positron's changes while still integrating with the
upstream code.

Here is an example:

```
	// extensions/copilot has its own code style
	'!extensions/copilot/**',

	'!src/vs/base/browser/dompurify/**',
	'!src/vs/workbench/services/keybinding/browser/keyboardLayouts/**',
	'!src/vs/workbench/contrib/terminal/common/scripts/psreadline/**',

<<<<<<< HEAD
	// --- Start Positron ---
	'!scripts/positron/**/*',
	// --- End Positron ---
=======
	// Files with licences
	'!src/vs/platform/endpoint/common/licenseAgreement.ts',
>>>>>>> 83301f3f7d9 (Upstream Code OSS changes from 1.124.0 to 1.130.0)
```

In this case, Positron has added an entry to an array in the same place as the
upstream change, so the conflict can be resolved creating a change that preserves
both the upstream and Positron changes.

### Modification

In other places, Positron needs to modify the upstream code to add or change
functionality. In these cases, the conflict can be resolved by accepting the
upstream changes and then reapplying the Positron changes. For example:

```
<<<<<<< HEAD
			// --- Start Positron ---
			.pipe(jsonEditor({ commit, date: readISODate(sourceFolderName), version, positronVersion, positronBuildNumber, quality: releaseChannel }))
			// --- End Positron ---
=======
			.pipe(jsonEditor((json: Record<string, unknown>) => {
				json.commit = commit;
				json.date = readISODate(sourceFolderName);
				json.version = version;
				// Stamp agentSdks from the per-platform results file produced
				// by `build/agent-sdk/produce.ts`. REH-only: REH-web is
				// browser-served and the agent host is node-only, so the
				// SDK config has no consumer there.
				if (type === 'reh') {
					const agentSdks = readAgentSdkResults();
					if (Object.keys(agentSdks).length > 0) {
						json.agentSdks = agentSdks;
					}
				}
				return json;
			}))
>>>>>>> 83301f3f7d9 (Upstream Code OSS changes from 1.124.0 to 1.130.0)
```

Here, Positron has added several fields to the JSON object that are not present
in the upstream code. The correct resolution to this class of conflict is to
accept the upstream change and then reapply the Positron change by adding the
missing fields, matching the new formatting and adding appropriate change
markers..

### Chat gating

Positron doesn't ship a chat extension, so it keeps upstream's chat setup permanently hidden. `ChatEntitlementContext.withConfiguration` in `src/vs/workbench/services/chat/common/chatEntitlementService.ts` always reports `hidden: true` (Positron-marked). This keeps upstream's setup agents from registering, and hides every surface gated on `Setup.hidden.negate()`, including the chat view's own fallback. Without it, a user with `chat.disableAIFeatures: false` gets an empty chat view. The chat view appears only when an extension registers a default chat participant, such as a sideloaded Copilot Chat.

`chat.disableAIFeatures` still defaults to `true` (Positron-marked in `src/vs/workbench/contrib/chat/browser/chat.shared.contribution.ts`), and `ai.enabled: false` hides chat regardless. After each merge, check that these Positron changes survived:

- the always-hidden `withConfiguration`
- the `true` default
- the `ai.enabled` and `chat.disableAIFeatures` checks in `_isAIDisabled` and the default-agent gating in `src/vs/workbench/contrib/chat/common/participants/chatAgents.ts`
- the Copilot sign-in suppression in `chatSetup/chatSetupContributions.ts`, including `f1: false` on the "Use AI Features with Copilot for free..." command, which upstream shows while setup is hidden
- the dropped `chat.disableAIFeatures: false` write in that command's `run`. Setup is still reachable from sign-in prompts, and the write would undo the user's choice to hide the chat view.
- `ChatStatusBarEntry` stays unregistered in `src/vs/workbench/contrib/chat/browser/chat.shared.contribution.ts`. It is Copilot's status, sign-in, and quota menu.

If upstream adds a setup surface gated on `Setup.hidden` being true, or one that ignores it, suppress it. `gateCopilotContribution` was removed with the Copilot Chat extension; don't bring it back.

`test/e2e/tests/assistant/chat-command-palette-gating.test.ts` checks the two switches end to end, and `test/e2e/tests/assistant/copilot-signin-suppressed.test.ts` checks the setup surfaces stay hidden.

### Chat action preconditions

Positron's own chat actions are gated differently. Positron defines
`ChatContextKeys.available` (`enabled` AND `aiFeaturesEnabled`, in
`chat/common/actions/chatContextKeys.ts`) and uses it in place of upstream's
`ChatContextKeys.enabled` in action preconditions, or ANDs `aiFeaturesEnabled`
into them, so the actions hide when AI is off. Upstream edits these
preconditions on most merges (1.149 changed about a dozen in `chatActions.ts`,
`chatExecuteActions.ts`, `chatNewActions.ts`, `agentSessionsActions.ts` and
others). Take upstream's new precondition as written, then swap `enabled` back
to `available` (or re-add `aiFeaturesEnabled`) inside a Positron marker. When
upstream moves an action into a factory or helper, as it did with
`newChatIconVariantAction()`, move the gate into the factory's precondition
rather than dropping it.

## Upstream Divergence

Because vscode-server and Positron merge upstream release branches, it is
frequently the case that merge conflicts arise that are simply conflicts between
two upstream release branches. If a merge conflict arises that contains no
Positron or PWB (Posit Workbench) change markers, it is often a simple conflict
between two upstream release branches that can be resolved by accepting the
upstream changes.

This is especially common in chat/AI related files.

Here's an example:

```
<<<<<<< HEAD
                    "key": "updateModePolicy",
                    "value": "Configure whether you receive automatic updates. Requires a restart after change. The updates are fetched from a Microsoft online service."
=======
                    "key": "updateMode",
                    "value": "Configure whether you receive automatic updates. The updates are fetched from a Microsoft online service."
>>>>>>> 83301f3f7d9 (Upstream Code OSS changes from 1.124.0 to 1.130.0)
```

This is clearly a conflict between two Microsoft changes. Just accept the
incoming (upstream) change.

Note that many `.json` files don't support comments, and therefore don't
contain change markers. In these cases, read the code carefully to determine
which changes need to be preserved.

## Upstream Took Positron's Change

Upstream regularly ships a fix or feature that Positron already has, either
because Positron upstreamed it or because Positron pulled an upstream fix in
early. In 1.149 that happened four times: the snippet/suggest cursor fix in
`cursor.ts`, the `onDidRequestOpenExternal` event in `browserView`, the
untrusted-workspace configuration fix in `configuration.ts`, and the webview
Cmd+C patch in `webviewShellMessaging.test.ts`.

- Take upstream's version and drop Positron's copy and its markers. Then check
  the file against upstream: if it's identical, Positron no longer touches it.
- Don't keep both. The two copies usually have the same names, so keeping both
  gives a duplicate emitter, field or registration that may still compile. For
  an event or API, grep for the declaration, the emitter, the `fire` and any
  forwarding, and check each exists once.
- The change often spans several files (an interface, its electron-main
  implementation and a forwarding service). Resolve them together, so no file
  keeps Positron's copy while another takes upstream's.
- Keep Positron's tests if they cover a path upstream's tests don't.

When Positron pulls in an upstream fix early, put the upstream PR or commit in
the Positron marker's comment, so the next merge can recognize it.

## Conflicts That Need a Specific Fix

- **Conflicted, but no conflict markers.** Generated files such as
  `src/vs/monaco.d.ts` and `src/vs/editor/common/standalone/standaloneEnums.ts`
  can show as both-modified with no markers. Both are generated from
  `editorOptions.ts`. Check that their `EditorOption` enum matches the source
  enum (same entries, order and values) and keeps Positron's options, then
  stage them as they are.
- **Webview CSP hash.** `src/vs/workbench/contrib/webview/browser/pre/index.html`
  allows its inline module script by a `sha256-` hash in its CSP. If either side
  changed that script, recompute the hash from the merged script; taking either
  side's hash breaks every webview. Use the method of the `matches the preload
  script CSP hash` test in `webviewShellMessaging.test.ts`: SHA-256 of the text
  inside `<script async type="module">`, with CRLF converted to LF, as base64.
- **A rename that git paired wrongly.** Git's rename detection can match a file
  one side deleted to an unrelated new file on the other side. In 1.149 it
  paired upstream's deleted `update/browser/media/releasenoteseditor.css` with
  the new `sessions/common/theme.ts`, though Positron's `releaseNotesEditor.ts`
  still imports the CSS. For a rename-paired conflict, check the contents of
  both paths and grep for imports of the old path. Write the new file's upstream
  content, recreate the old file if Positron still uses it, and `git add` both.
- **A Positron override that runs before upstream's new logic.** When upstream
  adds routing to a base class method, a Positron override that handles the
  case itself and returns before calling `super` skips the new routing, with no
  conflict and no compile error. In 1.149, Positron's `FileDecisionAction.run`
  in `chatEditingActions.ts` searched the editing session before upstream's new
  session-working-set routing, so Keep/Undo on working-set rows went to the
  wrong place. Only a core Mocha test caught it. For every Positron override in
  a conflicted or changed upstream class, read what upstream's base method now
  does and call it first where it applies.

## Deleted Files

For files that have been changed upstream but deleted in Positron, resolve the
conflict by deleting the file in Positron.

## Github Workflows and Azure Pipelines

Positron doesn't use any Github workflows from upstream. Changes to upstream
workflows that Positron already deleted show up as modify/delete conflicts;
resolve them by deleting.

New workflows are different: they merge without conflicts and then run on
`posit-dev/positron` (on push, schedule, or issue events), and Dependabot
opens PRs to bump their actions. Find the workflows upstream added:

```bash
git diff --cached --diff-filter=A --name-only HEAD -- .github/workflows
```

Delete every new workflow (`.yml`, and gh-aw `.lock.yml` with its `.md`
source), plus the files that only that workflow uses: its `shared/` prompts,
its `.github/actions/<name>/` action, `.github/aw/`, and its
`build/lib/test/*.test.ts`. Before deleting a companion file, `git grep` for
its path. Keep it if a Positron workflow, a kept action, or build code still
uses it (for example `.github/workflows/workspace_image/`, which
`build/azure-pipelines/common/workspaceImage.ts` imports). Leave docs and
`CODEOWNERS` lines that mention the deleted workflows, so they keep merging
cleanly.

In 1.149 this meant deleting `issue-triage.lock.yml`, `pr-workspace-images.yml`,
`pr-pnpm-store.yml`, `pr-ripple.yml`, `rulesets.yml` and
`pwb-dependency-audit.yml`.

`scripts/pwb-dependency-audit.sh`, which only that last workflow used, is
deleted too. Keep it deleted: it updates the dependencies of upstream projects.
Positron uses `scripts/dependency-audit.mts`. If the merge changes the "Lockfile
refresh" section of `.claude/commands/review-upstream-merge.md`, do not bring
back the step that runs the deleted script.

Positron doesn't use Azure Pipelines either. Changes under `build/azure-pipelines/` need no attention.

## Upstream Additions Positron Doesn't Use

Some upstream additions merge without conflicts but still change how the repo behaves for Positron engineers, or what Positron ships. Review what upstream added and renamed outside the source tree, not just the conflicted files. During the cherry-pick, those changes are already staged:

```bash
git diff --cached -M --diff-filter=AR --name-status HEAD -- ':!src' ':!extensions' ':!test'
```

Known cases, with what to do on every merge:

- **Root `.mcp.json`.** In 1.143 upstream renamed `.vscode/mcp.json` to `.mcp.json`. Claude Code reads a root `.mcp.json` and prompts every engineer to enable its servers; `.vscode/mcp.json` is read only by VS Code, and `test/mcp/README.md` links to it. Keep the file at `.vscode/mcp.json` (with the `servers` / `cwd` format) and port any server changes into it. Don't take the rename.
- **GitHub cloud agent config.** `.github/sandbox.yml` and `.github/hooks/` (plus `build/npm/cloudSandboxSetup.ts` and `build/lib/test/cloudSandbox.test.ts`) configure GitHub's cloud coding agent. Positron removed them in 1.143. Resolve modify/delete conflicts on them by deleting, and delete any new hook files upstream adds there.
- **Copilot CLI shim.** Positron deleted the `copilot_shim/` Rust crate in 1.143 (only upstream's Azure pipelines build it) and commented out its `rust-analyzer.linkedProjects` entry in `.vscode/settings.json`. Resolve modify/delete conflicts under `copilot_shim/` by deleting. The references to it elsewhere (`build/azure-pipelines/copilot-shim/`, `resources/linux/copilot-link.sh`, the `#ifdef CopilotShim` parts of `code.iss`) do nothing in Positron; leave them rather than adding conflicts in ~30 upstream files. They stay even though Positron removed the Copilot Chat extension, because the Copilot SDK stays (see "Copilot Chat extension (removed)" below). The Windows launcher is the exception because it ships, see "Check what ships" below.
- **pnpm (adopted in 1.149).** Upstream moved from npm to pnpm in 1.149 and Positron adopted it fully. Positron's packages are members of the root `pnpm-workspace.yaml` (a Positron block that mirrors `workspaceMembers` in `build/npm/dirs.ts`), and `test/e2e` is a separate install root (`separateRoots`) because its native modules (canvas, @vscode/sqlite3) build for Node, not Electron. Never bring back a `package-lock.json`. Keep Positron's blocks in `pnpm-workspace.yaml` (`allowBuilds`, `overrides`, `hoistPattern`, `packageExtensions`) and the `positronHooks.ts` wrapper in `.pnpmfile.mjs`. The `hoistPattern` exclusion of `@types/vscode` matters: without it the built-in extensions' type checks fail with hundreds of errors against `src/vscode-dts`.
- **Phantom dependencies.** pnpm doesn't hoist transitive packages to the root, so Positron code that uses a package it doesn't declare breaks, often only once `node_modules` is rebuilt from scratch. Declare the package in the using package's `package.json` (or through `packageExtensions` for the ai-lib submodule) rather than adding a public hoist pattern. A tree first installed with npm hides these: pnpm leaves npm's hoisted folders in each `node_modules`, so the code works locally and fails in CI. A symlink under `node_modules` is pnpm's; a plain folder is an npm leftover, and pnpm renames some of them to `.ignored_<name>`. In 1.149 each of these passed locally and failed CI's compile job, one per run:
  - **An undeclared import.** `Cannot find module` (Node, postinstall) or `Could not resolve "<pkg>"` (esbuild). positron-python's `scripts/install-pet.ts` imports `decompress`, which only `download` depended on. positron-r imports `semver`, which it had from `@vscode/vsce`.
  - **Missing types for a declared import.** `TS7016: Could not find a declaration file for module '<pkg>'`, from webpack's or tsgo's type check. positron-python declares `minimatch` 5, which ships no types; `@types/minimatch` came in through `@types/glob`. Install scripts that run with `ts-node` hit the same error.
  - **A `types` entry in a tsconfig.** `TS2688: Cannot find type definition file for 'node'`. positron-supervisor's tsconfig lists `types: ["node", "mocha"]` with `typeRoots: ["./node_modules/@types"]` but never declared `@types/node`. Declaring it as `22.x` then failed the type check with `TS2416` in `NamedPipeHttpAgent.ts`: 22.20.7 types `Agent.createConnection`, which the 22.5.5 that npm had installed didn't. It's now pinned to `22.5.5`.
  - **A build script that reads a fixed `node_modules` path.** `assertDuckdbVersionsMatch` in `build/lib/positron-duckdb-runtime.ts` read `<ext>/node_modules/@duckdb/node-bindings/package.json`, and failed with `not installed` for all three DuckDB extensions. With pnpm only the direct dependency (`@duckdb/node-api`) is linked into the extension; its own dependencies sit next to its real path in `node_modules/.pnpm`. It now resolves them from there. Look for the same pattern in any Positron build code that reads `path.join(<ext>, 'node_modules', <pkg>)` for a package that isn't a direct dependency.

  To find them before CI does, clean-install and run the scan, then the CI compile job's task (see Step 4):

  ```bash
  node .claude/skills/merge-upstream-vscode/scripts/find-phantom-deps.ts
  ```

  It checks the import and tsconfig `types` cases. It doesn't catch missing types for an import that resolves (the `minimatch` case); only `pnpm run gulp core-ci` does. Known false positives as of 1.149: `@vscode/internal-github` (configuration-editing, github) and `EmmetFlatNode` (emmet) are ambient `declare module`s, positron-ipywidgets/renderer's `vscode-notebook-renderer` and `@jupyterlab/nbformat` are type-only and the renderer builds, `ggplot2` (positron-r) is an R package in a test string, and ai-lib's `esbuild` import is in its own tests.

  For the version to declare, use what the package had on main: `git show main:<ext>/package-lock.json` lists the hoisted copy it actually got. Prefer a range that `pnpm-lock.yaml` already resolves to that version, so the lockfile change is a few lines. A wider range can resolve to a newer version than the code was built against; `@types/*` packages change types within a minor version, so pin those to main's version. Add only what failed. Adding `@types/<pkg>` to an extension whose tsconfig has `noImplicitAny: false` turns an untyped import into a typed one and can bring new type errors into the merge.
- **Script order under pnpm.** `npm run x -w a -w b -w c` runs the workspaces one at a time, in the order given. `pnpm --filter a --filter b --filter c run x` does not: it orders packages only by the dependency edges in the workspace graph and runs the rest in parallel. A dependency declared as a plain range such as `*` is not an edge (only `workspace:` ranges are), and an `overrides` entry that maps it to `workspace:*` changes resolution, not the order. The ai-lib packages hit this in 1.149: ai-provider-bridge declares `"ai-config": "*"`, so `build:ai-lib` built all three in parallel and the bridge failed with `Could not resolve "ai-config"` on a clean CI checkout. Root `package.json` now chains one `pnpm --filter <pkg> run build` per package with `&&`. When converting an npm script that names several workspaces, or taking an upstream one, check whether it relies on the order; if it does, chain it the same way.
- **ESLint -> oxlint (1.149).** Upstream lints with oxlint, generated from `eslint.config.js` by `build/lib/oxlintConfig.ts`, and its local rules in `.eslint-plugin-local/` use `@oxlint/plugins`, not `eslint`. Positron's config blocks may only have `name` / `files` / `ignores` / `rules`. eslint-plugin-react loads as the JS plugin `react-js` (oxlint reserves `react`), and rules oxlint lacks run as `eslint-js/...` (e.g. `eslint-js/no-restricted-syntax`, in rules and disable directives alike). New Positron local rules must use `@oxlint/plugins` types.
- **event-stream (removed in 1.149).** Build code uses `build/lib/streams.ts` (`through`, `merge`, `mapStream`, `mapStreamSync`). Port any Positron build file that still uses `event-stream`.
- **`IClipboardService.writeImage`.** Upstream's `writeImage` takes image bytes; Positron's data-URI version is `writeImageDataUri`. Don't merge them back into one name.
- **`showWindow` / `hideWindow` in `INativeHostService`.** Positron keeps its own `hideWindow` (returns a boolean and leaves fullscreen first) and adds an epoch bump to upstream's `showWindow`. Upstream's `hideWindow` stays commented out.
- **Update service feed URL.** Positron's `AbstractUpdateService` declares `buildUpdateFeedUrl(channel)` and keeps its own `doIsLatestVersion`. Upstream's wrapper `getUpdateFeedUrl(quality, commit, options)` around a 3-argument `buildUpdateFeedUrl` can't coexist with it, so Positron drops the wrapper and upstream's `getUpdateFeedUrl` overrides in `updateService.{darwin,linux,win32}.ts`. Expect conflicts there on every merge. In 1.149 upstream rewrote `updateService.darwin.ts` (an `IDarwinUpdateHost` over `electron.autoUpdater`, early staging, restart telemetry); Positron's version is built on that structure, with every `autoUpdater` call going through `this.host`. Upstream additions to `IUpdateService` (e.g. `setEarlyStagingDefault`) need a no-op in every implementation, including `workbench/services/update/browser/updateService.ts`.
- **Welcome page Agents banner.** Positron replaces the welcome page's categories slide with its React page and omits upstream's Agents banner. `gettingStarted.ts` comments out the banner's imports, constructor injections, helpers (`setAgentsWindowGraphicLayout`, `fitAgentsWindowGraphic`) and the autorun that positions it, in Positron markers. Comment out whatever banner code upstream adds next, including imports that become unused. Keep general features such as `GettingStartedFocusOutline` live.
- **E2E app shutdown.** `test/e2e/infra/{code,electron,playwrightDriver}.ts` are Positron's forks of `test/automation`, and git applies upstream's automation changes to them by rename. Take upstream's additions that don't conflict (diagnostics, new options), but keep Positron's process-tree kill and exit flow in `code.ts` over upstream's SIGTERM-only `kill()`. Switching would change how the e2e harness shuts the app down.
- **`@vscode/copilot-api` (dropped in 2026.12.0).** Positron doesn't ship the package (its license doesn't allow it). It's gone from root `package.json`, `remote/package.json` and `remote/reh-web/package.json`; don't take upstream changes that add it back. `copilotApiService.ts` imports only its types (resolved by `src/typings/copilot-api.d.ts`) and takes `CAPIClient` / `RequestType` from `positronCopilotApiUnavailable.ts`, whose client throws on construction (Positron-marked). Tests that make real Copilot API requests are skipped with a Positron note (`copilotApiService.test.ts`, `codexSkuTelemetry.test.ts`, some `copilotAgent.test.ts` tests). If upstream adds another runtime import from the package, point it at the stand-ins.
- **npm-only cache checks (dropped in 1.149).** Main's warn-only stable extensions cache check (`build/npm/verify-stable-cache.ts`, `build/npm/compare-lock.ts`, `.github/cache-scripts/stable-install-outputs.txt` and its step in `.github/actions/restore-build-caches/action.yml`, from #17651) and `build/npm/verify-core-cache.ts` compare npm's `package-lock.json` with `node_modules/.package-lock.json`, which pnpm doesn't write. Keep them deleted. A pnpm version of the check would be new work.

### Copilot Chat extension (removed)

Positron removed the built-in Copilot Chat extension (`extensions/copilot`, `GitHub.copilot-chat`) in 2026.12.0. Positron doesn't build, ship, or test it. Users may sideload it, and Positron makes no effort to keep it working. Upstream changes hundreds of files in the directory each release, so expect it to come back on every merge.

**1. Delete it again after the cherry-pick.** Files upstream modified show up as "deleted by us" conflicts. Files upstream added are staged without any conflict, so the directory partly comes back even when `git status` shows no conflicts there.

```bash
git rm -r -q --ignore-unmatch extensions/copilot
rm -rf extensions/copilot
```

**2. Handle files upstream moved out of the directory.** A file upstream moves from `extensions/copilot` to another path shows up as a rename/delete conflict at the new path, which the `git rm` above doesn't catch. List what's still conflicted with `git diff --name-only --diff-filter=U` and look for those paths.

- Keep the file if its new home is outside `extensions/copilot` and something Positron builds imports it.
- Otherwise delete it.

**3. Keep its install, build, and test wiring out.** Positron removed or disabled:

- the root `package.json` scripts: `compile` and `watch`/`watch-transpile` without the copilot part, and `compile-copilot`, `watch-copilot`, `watch-copilotd`, `kill-watch-copilotd`, `copilot:setup`, `copilot:get_token`
- the `extensions/copilot` and `extensions/copilot/chat-lib` entries in `workspaceMembers` in `build/npm/dirs.ts`, and in `packages` in `pnpm-workspace.yaml` (Positron-marked there). The `layoutRoots` entry stays; it does nothing with no members under it.
- the copilot lane in `build/next/build-fast.ts` (Positron-marked). Upstream's `copilot` types and fields stay; Positron takes the lane out of `buildLanes`, `fullPlan`, `runAllFull` and `readEnvironment`, so it always plans `skip`. `build/next/test/build-fast.test.ts` expects `skip` for it (Positron-marked).
- the Copilot ripgrep shim step in the package tasks in `build/gulpfile.vscode.ts` and `build/gulpfile.reh.ts` (Positron-marked)
- the "Copilot - Build" and "Kill Copilot - Build" tasks in `.vscode/tasks.json`, and their entries in the compound tasks' `dependsOn`
- the copilot suite in `.vscode-test.js` (Positron-marked), `scripts/test-integration.sh`, and `scripts/test-integration.bat`

Don't take upstream changes that add these back. Root `package.json`, `.vscode/tasks.json`, and the two `test-integration` scripts don't carry change markers for this, so check them by hand even when they merge cleanly.

These stay, as no-ops when the directory is missing. Check that the Positron ones survived:

- The gulp task `compile-copilot-extension-build`. Release workflows in this repo and in `positron-builds` call it by name. Positron makes it a no-op (Positron-marked in `build/gulpfile.extensions.ts`); keep the task name.
- `packageCopilotExtensionStream` in `build/lib/extensions.ts` returns an empty stream when the directory is missing. It matches vscode-server, so take upstream changes to it.
- `checkCopilotEnginesVersion` in `build/hygiene.ts` returns early when `extensions/copilot/package.json` is missing (Positron-marked). Without that, the precommit hook fails whenever root `package.json` is staged, and `gulp hygiene` always fails.
- `build/lib/oxlintConfig.ts` comments out the `copilot-local` entry in `oxlintJsPlugins` (it pointed at `extensions/copilot/.eslintplugin/index.ts`) and `toOxlintConfig` drops `copilot-local/*` rules (both Positron-marked). Without that, oxlint can't load its config. Leave upstream's `copilot-local` blocks in `eslint.config.js` alone; they only match files under `extensions/copilot`. If upstream adds another plugin under `extensions/copilot`, drop it the same way.

Then list every remaining reference:

```bash
git grep -n "extensions/copilot" -- ':!build/azure-pipelines' ':!.github/CODENOTIFY' ':!.github/skills' ':!.github/instructions' ':!*.md'
```

References that are only globs or test fixtures (eslint, the `.eslint-*` lists, hygiene, filters, `.vscode/launch.json` `outFiles`, in-memory test paths) do nothing; leave them so they keep merging cleanly. The same goes for `.github/actions/detect-changes` and `.github/actions/test-chat-lib`, which no Positron workflow uses. Anything that installs, compiles, packages, reads files from, or runs tests in `extensions/copilot` has to go. Neither `build/npm/dirs.ts` nor `pnpm-workspace.yaml` may list it.

**4. Check that no built-in extension depends on it.** This should print nothing:

```bash
git grep -l -i "github.copilot-chat" -- 'extensions/*/package.json'
```

If upstream adds a built-in extension that depends on Copilot Chat, stop and raise it with the user.

**5. Check that these Positron changes survived:**

- `CopilotAgent` is neither imported nor registered (Positron-marked) in `src/vs/platform/agentHost/node/agentHostMain.ts` and `agentHostServerMain.ts`. If upstream adds another place that registers `CopilotAgent`, skip it there too.
- `github.copilot-chat` is in neither list in `src/vs/platform/extensionManagement/common/positronExtensionBlocklist.ts`. Don't add it back.

**Don't remove these along with the extension:**

- `@github/copilot-sdk` (root and `remote/package.json`), `copilotRuntimeVersion`, `build/lib/copilot.ts`, and the agent host under `src/vs/platform/agentHost/`. The agent host imports the SDK at startup, and it runs third-party agents (Claude, Codex). Take upstream SDK bumps and agent host changes as normal.
- `product.json` `defaultChatAgent`. Chat setup code reads it in many places; accept upstream changes to it.

### Before deleting an unused upstream file

- **Check what imports it.** A file can look like part of an unused feature and still be load-bearing. In 1.143, `build/npm/cloudSandbox.ts` arrived with the cloud agent config, but `preinstall.ts` and `postinstall.ts` import it, so deleting it breaks `pnpm install`. Grep for the file's basename before deleting. If the module is a no-op for Positron (`cloudSandbox.ts` returns early unless `GITHUB_ENVIRONMENT_ID` is set), keep it rather than editing the upstream importers.
- **Weigh the merge cost.** Every deleted file that upstream keeps changing becomes a modify/delete conflict on later merges. Delete only what causes a real problem (a prompt, a CI job, something that ships). Leave inert code that belongs to a feature Positron plans to remove, and note it as deferred in the log.

### Check what ships

Release packaging lives in the `positron-builds` repo, checked out next to this one (`../positron-builds`), not in `.github/workflows`. Read its release workflows before deciding whether an upstream packaging change reaches users.

In particular, `build-release-windows.yml` zips the whole Windows package folder into `Positron-win32-<version>-<arch>.zip` for extension testing. Anything gulp writes into that folder ships in the zip, even when `code.iss` keeps it out of the installers (they exclude `\bin\*`). In 1.143 that was the Copilot CLI launcher, `bin/copilot-shim/copilot`. Positron comments out the block that writes it in `build/gulpfile.vscode.ts` (search for `renderCopilotShimLauncher`), and drops the helper from the `./lib/copilot.ts` import. Check that both Positron markers survived the merge.

When you comment out build code like this, remember `build/tsconfig.json` sets `noUnusedLocals`: also remove imports that become unused, inside the same Positron marker, and confirm with `cd build && pnpm run typecheck`.

## Design Decisions

You will occasionally encounter a merge conflict that requires major, nontrivial
design decisions. If this happens, stop and ask the user how to proceed,
explaining the problem and suggesting solutions while noting the tradeoffs.

## Splitting the Work Across Sub-agents

A large merge (1.149 had 234 conflicted paths) is often split across sub-agents. Split it so that each one can finish its files:

- **Split by coupling, not by directory.** An interface and all its implementations, or an event and everything that declares, fires and forwards it, belong to the same sub-agent. In 1.149, a split by directory gave `IUpdateService` (`platform/update` and `workbench/.../update`) and `browserView` (`platform/browserView` and `workbench/contrib/browserView`) to two sub-agents each, and each could only flag the other half. Before splitting, grep the conflicted files for shared interface and event names, and group the files that share them.
- **Give each sub-agent its own scratch folder** (e.g. `<scratchpad>/forkA/`) for helper scripts. In 1.149 one sub-agent overwrote another's `res.py` partway through.
- **Have each one report what it couldn't finish.** Ask for a "Flags" section listing the files outside its scope that need a matching change, the decisions it made, and what it didn't verify. Act on every flag after they finish.
- **Sub-agents don't compile.** Running build-check on the combined result is the first check that their work fits together. Run it before the tests, and expect cross-file errors (duplicate imports, a missing interface member in a file another sub-agent resolved).
- **Don't run heavy jobs in parallel.** Resolving conflicts in parallel is fine. Builds and test suites in parallel slow each other into timeouts (see Step 5).

## Logs

Write a log file as you work indicating how you resolved each conflict and why,
for the user to review. Place it in the root of the repository, named
'merge-log-X-YYY.txt', replacing X-YYY with the upstream version.

Make a special note of any design decisions you made during the merge that did
not require you to consult the user.

When you remove, keep, or defer an upstream addition, add it to "Known cases" under "Upstream Additions Positron Doesn't Use" in this skill, saying what the next merge should do with it (e.g. "keep deleted", "don't take the rename"). The log isn't committed, so the next merge only sees what's in the skill. Otherwise it quietly brings the addition back.

## Committing

Do not make any commits. The user will do so instead.

Don't stage the merge log. It's for the user's review and stays untracked.

## Step by step

### Step 1: Review

Review the conflicts in the working tree as a whole to note patterns and any big picture issues.

Also review the non-conflicting files upstream added or renamed outside the source tree; see "Upstream Additions Positron Doesn't Use". Delete new upstream workflows; see "Github Workflows and Azure Pipelines".

### Step 2: Resolve

Resolve the conflicts one by one. Once a file is free of conflict markers, stage
(don't commit) it and move on to the next file.

### Step 3: Install

Positron installs with pnpm, at the version that `packageManager` in the root
`package.json` pins (`corepack enable pnpm` provides it). There are four pnpm
install roots, each with its own `pnpm-lock.yaml`: the repository root (whose
workspace covers the built-in extensions, the test folders and the ai-lib
packages; see `pnpm-workspace.yaml`), `build/`, `remote/` and `test/e2e`. The
root install's postinstall installs the other three (see `separateRoots` in
`build/npm/dirs.ts`).

Once all conflicts are resolved, run `pnpm install` at the repository root, then
`pnpm --dir test/e2e install` (the root install doesn't cover `test/e2e`). You
may need to `nvm install` first if the change introduces a new Node version.
Don't hand-merge a conflicted `pnpm-lock.yaml`: take either side and let
`pnpm install` regenerate it from the `package.json` files. Stage the updated
lockfiles (all four roots). If you see problems, fix them and run `pnpm install`
again until all lockfile issues are resolved.

Once `pnpm install` succeeds, run `pnpm install --frozen-lockfile` (the
equivalent of `npm ci`, and what CI runs) until it passes, to confirm that every
lockfile matches its `package.json` files. A frozen install fails instead of
updating an outdated lockfile. Run it with `pnpm_config_frozen_lockfile=true`
in the environment as well: the root postinstall installs `build/` and
`remote/` frozen only then (or in CI), so without it a stale lockfile in one of
those roots is silently updated instead of reported. Run
`pnpm --dir test/e2e install --frozen-lockfile` too. Overrides need the
same care as before: pnpm reads `overrides` only from the root
`pnpm-workspace.yaml` (Positron's are in its Positron block), never from a
member's `package.json`.

#### Build ai-lib from a clean tree

Postinstall builds the ai-lib packages (`build:ai-lib`), and Positron compiles against their `dist/`. A local install can't catch a build-order bug there: the `dist/` from an earlier build is still on disk, and CI starts from a clean checkout. After any change to `build:ai-lib`, `build/npm/postinstall.ts`, the ai-lib submodule pointer or how pnpm runs scripts, rebuild ai-lib from nothing. Delete the `tsconfig.tsbuildinfo` files too: ai-config and ai-credentials are `composite` projects, so with a leftover `.tsbuildinfo` `tsc` sees its output as current and emits nothing.

```bash
rm -rf ai-lib/packages/*/dist ai-lib/packages/*/tsconfig.tsbuildinfo
pnpm run build:ai-lib    # must exit 0 and leave a dist/ in all three packages
```

#### Check for new postinstall artifacts

The `test / vscode` CI job fails with `pnpm install created N files outside
node_modules/` if postinstall writes a file that no cache covers
(`.github/cache-scripts/check-uncached-artifacts.sh` checks it). On a cache hit
the install is skipped, so an uncached artifact would be missing. Upstream
changes to the install scripts usually merge without conflicts, and no local
step catches this: your tree already has the file, and the CI lab reuses warm
volumes. Check the install scripts by hand:

```bash
git diff <pre-merge-commit> HEAD -- build/npm/ package.json .pnpmfile.mjs pnpm-workspace.yaml | grep -nE "writeFile|mkdir|\.build/|path\.join\(root"
```

For each new output path outside `node_modules/` (for example, the
`.build/typings/electron.d.ts` download from `build/npm/electronTypes.ts`), add it
to `NPM_CORE_ARTIFACT_PATHS` in `.github/cache-scripts/cache-paths.sh`. Then add
the script that writes it, plus any file that pins its content, to
`buildScripts` in `.github/cache-scripts/generate-package-locks-hash.sh`, so the
cache key changes when they do. The `node_modules` folders themselves need no
entry: `cache-paths.sh` derives them from `build/npm/dirs.ts`. A new separate
install root (a new entry in `separateRoots`) is picked up the same way, with its
lockfile, `pnpm-workspace.yaml` and `.pnpmfile.mjs` hashed automatically.

### Step 4: Compile

Once installation is complete, compile the code to check for compile errors:
`pnpm run compile`.

Once the basic compilation test is passing, verify that you can run a release
build. If you're on macOS: `pnpm run gulp vscode-darwin-arm64`

#### Run CI's compile job from a clean install

The "compile / Compile Positron" job of the release build in `positron-builds` runs `pnpm install --frozen-lockfile` on a clean checkout, then `pnpm run gulp core-ci`. That task bundles and type-checks every built-in extension and runs the build's own checks. On the 1.149 merge branch it failed three times in a row with phantom dependencies (see "Phantom dependencies"), each of which passed locally because the tree had been installed with npm before. A run on the CI lab's warm volumes doesn't catch them either. Before pushing, and after any change to dependencies, reproduce the job on a clean install:

```bash
# Every node_modules folder, except in other worktrees. Don't use `git clean -X` for this:
# even with a node_modules pathspec it also removes .build/, .profile-oss/ and .vscode-test/.
find . \( -path ./.git -o -path ./.claude/worktrees \) -prune -o -type d -name node_modules -prune -print | xargs rm -rf
pnpm install
node .claude/skills/merge-upstream-vscode/scripts/find-phantom-deps.ts
pnpm run gulp core-ci                             # about 2 minutes on an M-series Mac when it passes
```

Make sure nothing else is installing or cleaning in the checkout while `pnpm install` runs; in 1.149 a concurrent clean deleted `@parcel/watcher`'s build folder mid-compile, which failed the install with `unable to open output file`. Rerunning the install fixed it. `core-ci` stops at its first failure, so after each fix rerun it until it finishes.

Two lines in the CI log of this job look like errors but aren't: `better-sqlite3 install: Error: Could not detect abi for version <electron version>` (the prebuilt download fails and it builds from source, ending with `gyp info ok`), and npm-era `Browserslist: caniuse-lite is outdated`. Search for `errored after` to find the real failure.

#### Typecheck the build tooling

`pnpm run compile` and the release build both run the **gulp** pipeline. They do
NOT exercise `build/next/` (the transpile-based build the dev daemons and
`launch.json` use), and they do not typecheck anything under `build/`. Those
files run via `--experimental-strip-types`, so a type error there -- for example
a call site not updated after the merge changed a function's signature -- has no
static check and fails only at runtime. Run the build folder's own typecheck to
cover them:

```bash
cd build && pnpm run typecheck && cd ..
```

This catches the whole class of "the merge added a required parameter and one
Positron call site wasn't updated" semantic conflicts (e.g. a 2-vs-3 argument
mismatch reported as `error TS2554: Expected 3 arguments, but got 2`).

This suite is not fully green at baseline -- `main` carries a few pre-existing
errors (e.g. unused-var warnings in the platform `gulpfile.vscode.*.ts` files).
The goal is **no new errors in files the merge touched**: scan the output for
anything under `build/next/` or any build file that appears in your merge diff,
and ignore the known pre-existing noise elsewhere.

#### Smoke-launch a dev build

The release build passing does NOT mean a dev build works -- they are different
build systems, and Positron code that only the dev path touches (anything in
`build/next/`) can be broken while the release build is green. This is the most
common way engineers actually run Positron, so verify it explicitly:

```bash
pnpm run build-stop && pnpm run build-start && pnpm run build-check
```

`build-check` must report **0 errors from every daemon**, including
`watch-client-transpile`. Do not accept a "Finished transpilation with N errors"
line: `build-check` only prints the summary count, not the underlying error. To
see what actually failed, attach to the offending daemon directly, e.g.
`pnpm exec deemon --attach -- pnpm run watch-client-transpile`. A transpile error there
means a file didn't emit its `.js`, so the workbench fails to load at runtime
with `ERR_FILE_NOT_FOUND` / "Failed to fetch dynamically imported module" even
though every gulp-based check passed.

#### Check the default themes

Theme regressions produce no conflicts, compile errors, or test failures. Upstream turning a redesign on by default (e.g. `workbench.experimental.modernUI` in 1.143), or adding colors to the `light_modern` / `dark_modern` themes that Positron's themes inherit, can quietly break Positron's colored activity bar and editor tabs. Follow `references/themes.md` to find these in the diff, and check both Default Positron themes in the smoke-launched build.

#### Keep Modern UI off

Positron does not currently use upstream's Modern UI Update. Upstream turned `workbench.experimental.modernUI` on by default in 1.143. Positron overrides the default to `false` in `src/vs/workbench/browser/workbench.contribution.ts`, inside a Positron marker, and comments out its `experiment: { mode: 'auto' }` so an upstream rollout can't turn it back on. Users can still enable it.

On every merge, check that the override survived. If upstream rewrites that setting block, the conflict can look like a plain upstream divergence, and taking upstream's side turns Modern UI back on with no compile or unit test failure:

```bash
grep -n -A10 "\[LayoutSettings.MODERN_UI\]:" src/vs/workbench/browser/workbench.contribution.ts
```

Modern UI on by default shows up as a scatter of unrelated e2e failures, so suspect it first when you see this pattern. In 1.143 it caused all of these:

- 28px pane headers instead of 22px (Help pane reopened 6px too tall)
- smaller panes, so plot screenshots stopped matching their baselines and editor lines and Data Explorer summary rows ended up out of view
- the context menu close animation, which needs the `modern-ui` class

Don't update tests or baselines to match Modern UI. Keep the setting off. Turning Modern UI on is a product decision; raise it with the user rather than changing the default yourself.

### Step 5: Test

Run the unit tests and the extension host tests. Investigate and fix any
failures, and keep running until they pass.

"Unit tests" means BOTH runners, not just one. The Positron vitest suite is fast
and needs no build daemons, so it's tempting to run it and assume units are
covered -- but it does not execute the core Mocha `.test.ts` files, which is
exactly where upstream's own tests collide with Positron's edits. A green vitest
run is NOT evidence that units pass. You must run the core Mocha suite to green
before treating unit tests as done or relying on CI:

```bash
pnpm run build-start && pnpm run build-check   # daemons must be green first
pnpm run test:core                             # the full core Mocha suite
```

Do not push the merge with the core Mocha suite unrun. If the log records units
as "not run yet," they are not done -- CI will find what you skipped. The `test /
unit` CI job runs this suite, so any red here is a red CI job.

Run the core Mocha suite on a quiet machine. Its tests use 5s timeouts, so
another heavy job at the same time (a release build, a second test run, several
sub-agents) turns slow tests into failures. In 1.149 a rerun under a load
average of about 11 took 3 hours instead of 10 minutes, and 18 of its 20
failures were timeouts that passed when their files ran alone. Before
investigating a timeout, rerun its file by itself:
`./scripts/test.sh --run <file>.test.ts`.

Some failures don't come from the merge. Recognize them rather than
investigating them again:

- **Locale.** `ChatAgentMergeContentPart` file labels expect `3:33 PM` and fail
  on a non-US locale (en_CA renders `3:33 p.m.`). They pass with
  `LANG=en_US.UTF-8`.
- **Timing.** `ChatListWidget` "falls back to a full refresh when the request or
  the transcript changes" renders words progressively and fails on a slow or
  busy machine. Neither the renderer nor the test has Positron edits.
- **Electron request cancellation.** "Request Service - Electron redirects"
  "aborts the Chromium request when cancelled while reading the body" times out
  on macOS, with `requestService.ts` and the test identical to upstream's. Watch
  it in CI rather than changing it.

Check that the file has no Positron edits and is identical to upstream's before
filing a failure under this list. Add any new one you confirm.

These are the recurring ways an upstream `.test.ts` collides with Positron's
edits. Watch for all of them, not just the first:

- **New constructor dependency.** The merge adds a `@IService` parameter to an
  upstream class, and its upstream `.test.ts` doesn't stub the service, so it
  throws at construction. A variant: the test *does* stub it but registers the
  stub AFTER `createInstance(...)` of the class -- order matters, stub first.
  Recurring casualties: `chatAgents.test.ts`, `defaultAccount.test.ts`,
  `extensionGalleryService.test.ts`.
- **Positron flips an upstream default.** A test assumes an upstream config
  default, but Positron changed it (e.g. `telemetry.telemetryLevel` defaults to
  `off`, not `all`), so the test's expected value no longer holds. Fix the test
  setup to establish the value it needs explicitly rather than leaning on the
  default.
- **Positron's AI gate hides the chat action under test.** Positron gates chat
  actions on `ai.enabled` (`AI_ENABLED_KEY`) and on `ChatContextKeys.available`
  (see "Chat action preconditions"), and upstream's chat tests set neither. The
  action is then disabled and the test fails on a missing item or a no-op run.
  In 1.149 this was about ten suites (`chatSessionWorkingSet`, `chatInputPart`,
  `chatExecuteActions`, `chatNewActions`, `chatOpenActions`, ...). Set
  `[AI_ENABLED_KEY]: true` in the test's `TestConfigurationService`, or bind
  `ChatContextKeys.aiFeaturesEnabled` to `true` in its context, inside a Positron
  marker.
- **Positron's top action bar adds a row to the workbench grid.** Upstream
  layout tests that index into the grid (`layout.test.ts` reads the middle
  section by index) are off by one. `layout.test.ts` has a fake top action bar
  part and `MIDDLE_SECTION_INDEX = 3`; keep both, and include
  `positron-top-action-bar` in expected part lists.
- **PWB behavioral patch invalidates a negative assertion.** PWB patches
  `isProposedApiEnabled` to always return true, so any upstream test asserting
  that a proposed-API check *throws* (`checkProposedApiEnabled`) can never pass.
  Skip such a test with a `// --- Start Positron ---` note explaining the patch.
- **Positron edited the production class, not the test.** Positron modified an
  upstream class (new fields it reads, new gates it checks -- e.g. reading
  `positronVersion` or gating on `update.positron.channel`) but the upstream
  test still exercises the pre-Positron behavior. Update the test to set up the
  Positron inputs the production code now reads.
- **A Positron vitest copy of an upstream test goes stale.** Some upstream
  (mostly vscode-server) Mocha tests have a Positron `.vitest.ts` port next to
  them (e.g. `socketOwnership.test.ts` and `socketOwnership.vitest.ts`). When
  upstream changes the module and its `.test.ts`, the port doesn't conflict and
  isn't updated, so it fails. In 1.143, `socketOwnership` became async and the
  vitest port compared un-awaited Promises. Many of these ports are
  `describe.runIf(linux)`, so they're skipped on macOS and fail only in the
  `test / vitest` CI job. For each upstream `.test.ts` the merge changed, check
  for a sibling port and apply the same change to it:

  ```bash
  git diff --name-only <pre-merge-commit> HEAD -- '*.test.ts' \
    | sed 's/\.test\.ts$/.vitest.ts/' | xargs ls 2>/dev/null
  ```
- **The browser runner fails to resolve a bare package import.** The `test /
  vscode` job runs the core suite three times: Electron (`scripts/test.sh`), node
  (`pnpm run test-node`), and Chromium (`pnpm run test-browser-no-install`). The
  Electron and browser runners each have an import map
  (`test/unit/{electron,browser}/renderer.html`), and each maps Positron's ESM
  package dependencies (React, `@dnd-kit`, etc.) to `out/esm-package-dependencies`.
  Before 1.143 the browser map had no Positron entries. Any test file whose
  imports reached Positron React code was silently dropped: the log shows `BAD
  <file>` and no failure. That was 380 files. A *dynamic* `import()` in
  `suiteSetup` fails instead, with `Failed to resolve module specifier
  "react/jsx-runtime"`. If you see that error, or the `BAD` count climbs, check
  that both maps list the same packages. To reproduce: `pnpm run
  test-browser-no-install --browser chromium --run <file>.test.ts`. The `BAD`
  lines only show in a full run.
- **The browser runner's Chromium is not Electron's.** The browser runner uses
  the Chromium that `@playwright/test` pins, which can be several major versions
  ahead of Electron's. A test that asserts a CSSOM string can pass under Electron
  and fail in Chromium. In 1.143, `paneCompositePart.test.ts` expected
  `element.style.height` to read back `calc(100% + 0px)` after the code set
  `calc(100% - 0px)`. That's true in Chromium 139-150 (Electron 43 ships 150),
  but Chromium 156 (Playwright 1.64) returns `calc(100% - 0px)` unchanged. Don't
  pin either spelling. Compare against what the current engine returns for the
  same input.

A new upstream test can also fail because of a real Positron bug that predates
the merge. In 1.149, a `modernUI.contribution` high-contrast test failed because
`consoleTabList.css` has an unscoped `.tabs-container` rule that also styles the
editor tab bar. If you skip such a test to keep the merge moving, say in the
skip's Positron note what the bug is, list it in the log as a follow-up, and ask
the user to file an issue. A skip with no issue stays forever.

#### Extension host tests

The `test / ext-host` CI job runs three driver scripts in sequence, matching
`.github/workflows/test-ext-host.yml` in `posit-dev/positron-builds`: an Electron driver, then
`scripts/test-remote-integration.sh` (upstream API/language suites, Remote), then
`scripts/test-web-integration.sh` (Chromium). A red job can come from any of the
three, not just the first.

The Electron driver depends on how the workflow was triggered. PR runs use
`scripts/test-integration-pr.sh` (Positron extensions only). Merge-to-branch and
Full Suite runs, which is what a merge branch gets, use `scripts/test-integration.sh`.
That script also runs the Agent Host E2E suites (`scripts/test-agent-host-e2e.ts`)
and the node `*.integrationTest.ts` files, and `set -e` stops it at the first
failing suite. Run `scripts/test-integration.sh`, not the PR driver.

Passing locally or in the CI lab doesn't prove these pass in CI. The ext-host job
runs in an **unprivileged** container (`--user 0:0`, no `--privileged`), so user
namespaces are blocked there. The CI lab container is `privileged: true`, and macOS
uses a different sandbox, so anything that sandboxes with `bwrap` (e.g. the Codex
agent host) passes in both and fails only in CI. Run the drivers in an
unprivileged container from the CI image that reuses the lab's checkout and
volumes (same options and env as the workflow's `container:` block, plus
`GITHUB_ACTIONS=true`; start Xvfb on `:10`). The Remote driver also needs the
license issuer at `../positron-license/pdol/target/debug/` next to the checkout
(link `/positron-license` from the image and put the lab's `license.txt` there as
`pdol_rsa`). Check `unshare -U true` fails there before trusting the result.

The same container also breaks new upstream node `*.integrationTest.ts` files that pass on macOS and in upstream's CI. Two kinds showed up in 1.143:

- **A child Electron process run as root.** The container runs as root, and Electron then exits with `FATAL: Running as root without --no-sandbox is not supported`. The test runner gets `--no-sandbox` from `LINUX_EXTRA_ARGS` in `scripts/test-integration.sh`, but a test that starts its own Electron child (e.g. `gpuProcess.integrationTest.ts` runs its fixture through `VSCODE_TEST_ELECTRON_PATH`) doesn't. Add `--no-sandbox` to that child's args only when `process.getuid?.() === 0`, inside a Positron marker.
- **A Linux tool the CI image doesn't install.** Upstream's runners have tools Positron's image lacks (e.g. `fuser` from `psmisc`), so the test fails with `spawnSync <tool> ENOENT`. If the test covers upstream-only infrastructure (like the agent-host e2e storage wrapper), skip it when the tool is missing. Adding the package to the image is an option, but that's a separate repo (`positron-ci-images`).

To find candidates before CI does, list the new integration tests that spawn processes:

```bash
git diff --diff-filter=A --name-only <pre-merge-commit> HEAD -- '*.integrationTest.ts' \
  | xargs grep -lE "execFile|spawn|VSCODE_TEST_ELECTRON_PATH"
```

Read this job's failure carefully: it has a signature that looks green. Every
suite can report `N passing` and `Extension host test runner exit code: 0` while
the job still ends in `##[error]Process completed with exit code 1`. When that
happens the failure is in the driver script, not a test:

- **`set -e` cleanup race.** The drivers `rm -rf` a throwaway user-data temp dir
  at the end. A builtin extension (notably `ms-python`) can still be writing a
  bytecache into it during teardown, so `rm` fails with `rm: cannot remove ...
  Directory not empty` and `set -e` turns that into exit 1. That one `rm:` line
  sits just above the exit code, after the last suite's `exited with code: 0`.
  These temp-dir cleanups must be best-effort (`|| true`); don't chase it as a
  test failure.
- **Unhandled rejection at shutdown.** A rejected promise logged as `rejected
  promise not handled within 1 second` can fail the process after tests pass.
  Note it appears benignly in many suites (e.g. copilot's `GitHubLoginFailed`);
  only treat it as the cause if it correlates with the failing process.

So when the ext-host job is red, don't stop at the mocha summary. Scan the tail of
the failing suite for a non-test line (`rm:`, a stack trace, a crash) between the
last `exited with code: 0` and the final exit code.

Next, install all e2e test dependencies and run the test suite. Investigate any
failures and fix them if they are caused by the merge.

#### Triage e2e failures by shared stack frame

A merge rarely breaks dozens of features at once. When a Full Suite run shows many e2e failures across unrelated areas, look for one page-object helper they all go through before debugging tests one by one. In 1.143, all 75 failures on three platforms (connections, apps, autocomplete, data explorer, and more) were one race in `QuickInput.selectQuickInputElement`.

- If the merge job fails with `Missing blob reports for shards` and `Directory does not exist: ...all-blob-reports`, the shards crashed before running any tests, usually in a setup step. Find the failing step in each shard's log (`##[error]` near an `outcome=failure` line) before suspecting the merge. In 1.143, both Windows shards failed in `setup-r-windows` with `there is no package called 'pak'`. That happened because R 4.6.2 was released before its Windows installer was on CRAN, so the `rig add` above it got a 404. Main had already fixed this (#16996), so merging `origin/main` into the merge branch was the whole fix. For infrastructure failures like this, check `git log HEAD..origin/main -- .github/` before writing a fix of your own.
- The shard jobs (`e2e / electron-1` ... `-4`) report success even when tests fail. Only the merge job (`e2e / electron`, `e2e / chromium`, `e2e / electron-win`) goes red. Its "Check test results" step lists the failing tests.
- The merge job's log prints `REPORT_URL`. Its directory also serves `results.json`. Group the failures in that file by the top non-`node_modules` stack frame, and by the deepest failing `test.step` title (e.g. `Run command: workbench.action.clearEditorHistory`). One frame for every failure means one helper fix.
- `results.json` attachment paths point into the runner's blob-report directory and can't be downloaded. For the trace and error-context of a single test, decode the base64 zip embedded in the report's `index.html`. Its per-file JSON maps each attachment to `data/<sha>.<ext>` under the report URL. Then read the click/expect call logs from `trace.trace` inside the trace zip.

**Watch for upstream UI motion.** Upstream is adding open/close animations (e.g. 1.143's quick input close animation under `modern-ui.monaco-enable-motion`). A widget that's closing still counts as visible for its animation. A helper that checks `isVisible()` right after an action and then retries (re-clicks) it will hit an element that's fading out. Playwright retries "element is not visible" with no timeout of its own, so the helper's `toPass` budget expires. Fix the helper to wait for the expected state first and to give every retry action its own `timeout`. Don't add sleeps or turn off motion.

### Step 6: Check the test tag map

The `pr-tags` CI job fails if the merge touches a Positron-owned source dir that
has no entry in `.github/workflows/test-tag-paths-map.json`. A merge often pulls
Positron edits into upstream dirs that aren't mapped yet (e.g. a change under
`src/vs/platform/policy/`), so check this before pushing. Reproduce the exact CI
check locally:

```bash
source scripts/lib/pr-tags-lib.sh
find_unmapped_positron_dirs "$(git diff --name-only origin/main...HEAD)" \
  .github/workflows/test-tag-paths-map.json
```

On a large merge this takes a minute or two (it reads each changed file's
copyright header). Add every dir it prints to the map: a feature tag list like
`["@:console"]` if that dir has e2e coverage, or `[]` if it doesn't. For an
upstream dir where only a Posit-owned file or two live, map the dir to `[]` and,
if a Posit-owned file has coverage, add a longer per-file key for it.

Note this local check is stricter than CI: the `pr-tags` job only sees the first
3000 changed files (GitHub's API cap), so on a big merge it can miss dirs this
command catches. Map them anyway.

### Step 7: Document

Summarize all your findings and any design decisions you made during the merge
at the end of the log file. Include any manual steps engineers will need to take
when pulling down the merged code.

## Step 8: Final Tests

Prompt the user to commit the change (a prerequisite to running the CI lab
tests). Tell them you're done with the merge and preliminary tests are passing,
and you need a commit to run the next phase.

After verifying that the user has commited the changes, run all the tests in the
Docker CI lab environment. Again, investigate failures and fix them. Think about
whether each failure is a real product bug or needs test code/expectations
updated.

Note all test failures and their resolution in the log file, especially if the
test needed to be updated to match new or changed behavior.

## References

See these references for more information:
- `change-markers.md`: how to interpret, create and use change markers (Start Positron, Start PWB)
- `package-json.md`: how to handle conflicts in package.json and pnpm-lock.yaml files
- `codicons.md`: how to handle conflicts in codicon.ttf and codiconLibrary.ts files
- `themes.md`: how to catch theme regressions from upstream default-on settings and new inherited colors
