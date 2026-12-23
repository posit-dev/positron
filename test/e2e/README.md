# Positron E2E Test Guide

This document provides guidelines and setup instructions for effectively running and managing end-to-end tests in the Positron project.

## Table of Contents

- [Test Structure Overview](#test-structure-overview)
- [Setup](#setup)
- [Dependencies](#dependencies)
- [Running Tests](#running-tests)
- [Test Project](#test-project)
- [Remote WSL Tests](#remote-wsl-tests)
- [Pull Requests and Test Tags](#pull-requests-and-test-tags)
- [Running Tests in Github Actions](#running-tests-in-github-actions)
- [Notes About Updating Specific Tests](#notes-about-updating-specific-tests)

## Test Structure Overview

### Test Code Location

All Positron end-to-end (E2E) test code resides in the `test/e2e` directory. For each area under test, there is typically a corresponding Page Object Model (POM) class to assist with locating and interacting with page elements.

```plaintext
test/
└── e2e/
    ├── infra/   <-- contains the driver, browser, electron, test runner, etc. files
    ├── pages/   <-- contains all the Positron POMs
    └── tests/   <-- contains all the tests, organized by area
```

### Test Template

An [example test](https://github.com/posit-dev/positron/blob/main/test/e2e/tests/example.test.ts) is available to help guide you in structuring a new test.

## Setup

### Environment Variables

In order to run the tests you'll need to have four environment variables set. These are so Positron knows what R and Python versions to load. Copy `.env.e2e.example` to `.env.e2e` in the root of the repo and update the values:

```bash
POSITRON_PY_VER_SEL=3.11.5
POSITRON_R_VER_SEL=4.2.1
POSITRON_PY_ALT_VER_SEL=3.13.0 (Pyenv)
POSITRON_R_ALT_VER_SEL=4.4.2
```

Make sure you have the selected R and Python version installed that you are using for the environment variables.

_Note: If you are using Pyenv for your alternate Python interpreter, please add ` (Pyenv)` to the variable value._

## Dependencies

Below are the different package and environment dependencies you'll need to install that are used in the smoke tests.

### Python Dependencies

```bash
python -m pip install --upgrade pip
python -m pip install -r test/e2e/test-files/requirements.txt
python -m pip install ipykernel
```

### R Dependencies

```bash
Rscript -e "pak::local_install_dev_deps(root = 'test/e2e/test-files', ask = FALSE)"
```

### Graphviz

Graphviz is external software that has a Python package to render graphs. Install for your OS:

- **Debian/Ubuntu** - `apt install graphviz`
- **Fedora** - `dnf install graphviz`
- **Windows** - `choco install graphviz`
- **Mac** - `brew install graphviz`

### Conda

Some smoke tests use Conda environments. Install a lightweight version of Conda:

- [miniforge](https://github.com/conda-forge/miniforge/tree/main?tab=readme-ov-file#install) (On Mac, you can `brew install miniforge`. The equivalent installer may also be available via package managers on Linux and Windows.)
- [miniconda](https://docs.anaconda.com/miniconda/#quick-command-line-install) (On Mac, you can `brew install miniconda`. The equivalent installer may also be available via package managers on Linux and Windows.)

### Resemblejs

Make sure that you have followed the [Machine Setup](https://connect.posit.it/positron-wiki/machine-setup.html) instructions so that you can be sure you are set up to build resemblejs (which depends on node-canvas).

### Test Dependencies

Several tests use the QA content examples now bundled in-repo at `test/e2e/test-files`. You will need to install the dependencies for those projects. A few current tests also use additional packages. You can look in the [positron-full-test.yml](https://github.com/posit-dev/positron/blob/39a01b71064e2ef3ef5822c95691a034b7e0194f/.github/workflows/positron-full-test.yml) Github action for the full list.

## Running Tests

### Install

`test/e2e` is a separate pnpm install root (with its own `pnpm-lock.yaml`), which the root `pnpm install` doesn't install. After the root install, install the test dependencies, and again whenever `test/e2e/pnpm-lock.yaml` changes:

```bash
pnpm --dir test/e2e install
```

### Build

The tests are written in TypeScript, but unlike the main Positron code, these files aren’t automatically transpiled by the build daemons. To run the tests, you’ll need to start the build watcher:

```bash
pnpm --dir test/e2e run watch
```

_You may see errors in test files before you run this builder step once, as it's looking for types in the not-yet-existing build artifacts._

### Launch Tests

#### Playwright Test Extension

We use Playwright as the test framework for end-to-end tests in Positron. Make sure to install the [Playwright Test](https://marketplace.visualstudio.com/items?itemName=ms-playwright.playwright) extension for VS Code to explore and debug tests effectively. Also, don't be afraid to use their [Help Docs](https://playwright.dev/docs/writing-tests) - they are a great source of information!

#### Test Explorer

1. Open the **Testing** extension.
2. Ensure the correct project is selected; otherwise, no tests will populate in the Test Explorer.
   - `e2e-electron`: Standard Electron app testing
   - `e2e-chromium`: Chromium browser testing with managed server
   - `e2e-server`: Browser testing with external Positron server
   - `e2e-workbench`: Browser testing against container containing both Positron and Workbench
3. Expand the file tree to locate the desired test.
4. Use the action buttons next to each test to:
   - **Run Test**: Executes the selected test.
   - **Debug Test**: Launches the test in debug mode.
   - **Go to Test**: Opens the test in the editor.
   - **Watch Test**: Monitors the test for changes and reruns it.

> [!TIP]
> To manually run and debug Positron against Workbench (`e2e-workbench` project), see
> [`docker/environments/wb-local/README.md`](../../docker/environments/wb-local/README.md) (`pnpm run pwb`).

#### Running Specific Tests

- Navigate to the relevant spec file in the editor.
- Ensure the correct project is selected in the Test Explorer (you can run both `web` and `electron` tests simultaneously, but tests not tagged with `@:web` won't run in a browser).
- Use the green play button next to each test to:
  - Left-click: Run the test.
  - Right-click: Access additional options (Run/Debug).

#### Command Line

Run tests directly from the CLI with these scripts:

```shell
# run entire electron test suite
pnpm run e2e

# run entire web test suite
pnpm run e2e-chromium

# run entire pr test suite
pnpm run e2e-pr

# re-run only failed tests from last run
pnpm run e2e-failed

# craft your own custom command
pnpm exec playwright test <testName> --project e2e-electron --grep <someTag> --workers 3
```

#### Hiding Test Windows

Each test launches a Positron window that takes focus from what you're doing. To keep the windows hidden, set `E2E_HIDE_WINDOWS=true`:

```shell
E2E_HIDE_WINDOWS=true pnpm exec playwright test <testName> --project e2e-electron
```

Electron projects launch the app with `--hidden-window`, which only works when running from source, so it has no effect when `BUILD` is set. Browser projects run headless, which skips tests that need a headed browser. Headless Chromium is a separate download: `pnpm exec playwright install chromium-headless-shell`. This is off by default and in CI.

#### UI Mode

Launch Playwright’s UI mode for a graphical view of test traces, making debugging easier for complex interactions:

```shell
pnpm run e2e-ui
```

#### Target a Positron Build

To test against a specific build, set the BUILD environment variable:

```bash
# Run all tests
BUILD=/Applications/Positron.app pnpm run e2e

# Run PR-tagged tests
BUILD=/Applications/Positron.app pnpm run e2e-pr
```

**Note:** During the setup phase, the script will automatically detect and display the version of Positron being tested. This helps verify that the correct build is being used.

## Test Project

Before any of the tests start executing the test framework provisions the test workspace by copying the in-repo `test/e2e/test-files` directory (R and Python files that are run by the automated tests, plus data files such as Excel, SQLite, & parquet that support the test scripts) into the workspace path and git-initializing it. If you add test content under `test/e2e/test-files`, please be sure that the data files are free to use in a public repository.

For Python, add any package requirements to `test/e2e/test-files/requirements.txt`. We generally do NOT pin them to a specific version, as tests can be run against different versions of python and conflicts could arise. If this becomes a problem, we can revisit this mechanism.

For R, add any package requirements to the "imports" section of `test/e2e/test-files/DESCRIPTION`.

## Remote WSL Tests

The `e2e-remote-wsl` project (tag `@:remote-wsl`, tests under `test/e2e/tests/remote-wsl/`) exercises connecting Positron to a [WSL](https://learn.microsoft.com/windows/wsl/) distro via the `open-remote-wsl` extension. These tests run **only on Windows** and are excluded from the normal suites.

### Prerequisites

- Windows with WSL installed and at least one glibc-based distro registered (e.g. `Ubuntu`). The REH (remote extension host) is a glibc `linux-x64` binary, so musl distros (Alpine) won't work. Pick the distro with `POSITRON_WSL_DISTRO` (defaults to `Ubuntu`).
- A Positron REH tarball reachable from inside the distro. A dev build's `product.json` has no `commit`/`version`, so the extension's default download URL (a CDN template with `${version}`/`${commit}`) can't be resolved. Provide a local tarball instead and point the extension at it with `POSITRON_WSL_SERVER_DOWNLOAD_URL`.
- For the Python and R tests, the distro must have Python and R interpreters installed and discoverable by Positron. The session picker matches the version in `POSITRON_PY_VER_SEL` / `POSITRON_R_VER_SEL` (bare version strings, e.g. `3.12.11`, `4.4.3`); since the in-distro interpreters differ from the local Windows ones, override them with `POSITRON_PY_WSL_VER_SEL` / `POSITRON_R_WSL_VER_SEL`. When unset, the local selectors are used as-is.

### Build a local REH

```bash
# From the repo root. Produces ../vscode-reh-linux-x64
pnpm run gulp vscode-reh-linux-x64

# Package it so `bin/positron-server` lands at the tarball root (the extension extracts with
# --strip-components 1, stripping the top-level vscode-reh-linux-x64/ directory).
tar czf positron-reh-linux-x64.tar.gz -C .. vscode-reh-linux-x64
```

### Run

```bash
# Dev build (no BUILD). The file:// URL is read from inside the distro via /mnt/c.
POSITRON_WSL_DISTRO=Ubuntu \
POSITRON_WSL_SERVER_DOWNLOAD_URL=file:///mnt/c/path/to/positron-reh-linux-x64.tar.gz \
POSITRON_PY_WSL_VER_SEL=3.12.11 \
POSITRON_R_WSL_VER_SEL=4.4.3 \
pnpm exec playwright test --project e2e-remote-wsl --workers=1
```

The suite connects to the distro and waits for the `WSL: <distro>` remote indicator, then: runs `uname` in a terminal to confirm the workbench is executing inside Linux; starts a Python session and evaluates code, checking the result in the console and Variables pane; and does the same for R.

> [!NOTE]
> CI for this project (a Windows runner that provisions WSL + the REH) is not yet wired up; it is planned as a follow-up.

## Pull Requests and Test Tags

### Test Tag Rules

When creating a pull request, the test runner automatically scans the PR description for test tags to determine which E2E tests to run.

- **Always-on Tests:** Tests tagged with `@:critical` always run, and you can’t opt out of them.
- **Custom Tags:** If your changes affect a specific feature, you can include additional tags in the PR description to trigger relevant tests.

### How to Add a Test Tag

1. Use the format `@:tag` anywhere in your PR description (e.g., `@:help`, `@:console`).
2. Once added, a comment will appear on your PR confirming that the tag was found and parsed correctly.

> [!NOTE]
> **Add tags before the tests start**. If you update tags _after_ opening the PR, push a new commit or re-run the `required-tests` check to apply the changes. The PR comment will confirm the detected tags, and tests will run based on the tags present at execution time.
> For a full list of available tags, see this [file](https://github.com/posit-dev/positron/blob/main/test/e2e/infra/test-runner/test-tags.ts).

### Automatic Tags (from changed files)

In addition to scanning your PR description, the `e2e / tags` job derives tags from the files your PR changes, so the right suites run even if you forget to tag them. Derived tags are **added to** (never replace) the tags you write, and `@:critical` always runs.

- **Source / extension changes** map to feature tags via [`.github/workflows/test-tag-paths-map.json`](https://github.com/posit-dev/positron/blob/main/.github/workflows/test-tag-paths-map.json) (for example, a change under `contrib/positronConsole/` adds `@:console`).
- **E2E test-file changes** map to the minimal tag(s) needed to guarantee the touched/added tests actually run, chosen to add as few additional sibling tests as possible -- see [`scripts/derive-test-change-tags.mjs`](https://github.com/posit-dev/positron/blob/main/scripts/derive-test-change-tags.mjs). A test file with no declared tags gets a warning in the job log instead of a guessed tag.
- **Ark submodule bumps** (a change to the `extensions/positron-r/ark` pointer) add `@:ark` plus `@:win` and `@:web`, so the ark-tagged suites run on Linux, Windows, and the browser -- an ark update can regress R behavior on any platform.
- **ai-lib submodule bumps** add `@:assistant`. **Posit Assistant version bumps** (the `posit.assistant` entry in `product.json`) add `@:assistant` and `@:workbench` and start the Workbench lane, since the Workbench assistant tests run Posit Assistant itself.
- **Workbench-only changes** add `@:workbench` and start the Workbench lane, since no other lane covers them. That means Workbench e2e files (under `test/e2e/tests/workbench/` or `test/e2e/pages/workbench/`, or `test/e2e/infra/workbench*.ts`) and the Workbench managed-credentials code listed in `WORKBENCH_LANE_PATHS` in [`scripts/lib/pr-tags-lib.sh`](https://github.com/posit-dev/positron/blob/main/scripts/lib/pr-tags-lib.sh). Comment-only and tag-only edits to a test file don't count.
- **Opt out:** add `@:no-auto-tags` to the PR description to disable this derivation for the PR (the `@:critical` floor still applies). Ark, ai-lib, and Posit Assistant bumps still add their tags.
- **Unmapped dirs:** if your PR touches a Positron dir with no entry in the map, the E2E Tests comment will note it so you (or a maintainer) can add a mapping. When the dir is upstream and only holds a few Posit-owned files, map the dir to `[]` and add a tagged entry per file -- the longest matching key wins, so upstream changes in that dir stay untagged.
- **Typo'd tags:** any `@:tag` in your description that isn't declared in [`test-tags.ts`](https://github.com/posit-dev/positron/blob/main/test/e2e/infra/test-runner/test-tags.ts) is dropped and called out in the E2E Tests comment instead of silently matching nothing.

> [!NOTE]
> The description scan matches the literal `@:tag` text **anywhere** in the body, including prose and code spans. Writing something like `@:win` or `@:web` in a sentence will enable those runs. If a tag you didn't intend shows up, check your description for a stray mention.

### Running Windows and Browser Tests

By default, only Linux E2E tests run. If you need to include additional environments:

- Add `@:win` to your PR description to run tests on Windows. (Note: Windows tests take longer to complete.)
- Add `@:web` to run browser-based tests.

`@:win` and `@:web` are the only tags that start an additional lane on a PR. The other lane tags (for example `@:workbench`, `@:rocky-electron`, or `@:remote-ssh`) still select tests, but their lanes do not run on a PR at this time. This includes the Workbench lane that the automatic tags above refer to.

### Shards

The `e2e / tags` job counts the tests that each lane will run. If a lane has more than 200 tests, the job splits the lane into shards of up to 200 tests. For example, an Ark bump with feature tags runs the Linux lane as the jobs `electron-1`, `electron-2`, and `electron-3`. A job named `electron` then merges the shard reports into one report and sets the pass or fail result. The E2E Tests comment shows the test count and the shard count for each lane. Most PRs run only `@:critical` and use one shard.

## Running Tests in Github Actions

New tests are not complete until they run successfully in Github Actions. The tests do not run in this repository. They run in the private repository `posit-dev/positron-builds`, against the commit under test. The default lane uses an Ubuntu instance, so if you are developing your tests using a Mac or on Windows, this is an opportunity to test a different operating system.

There are three lanes:

- **PR lane.** The [Test: PR (dispatch)](https://github.com/posit-dev/positron/actions/workflows/test-pr-dispatch.yml) workflow starts the tests in `positron-builds` for each PR and waits for the result. The PR shows one `required-tests` check and one status for each lane (for example `unit / vitest` and `e2e / electron`). The PR lane runs with the test credentials. A PR from a fork is not tested automatically, and its `required-tests` check fails with a message. A maintainer runs it through the Full Suite lane: see [Testing a PR from a Fork](#testing-a-pr-from-a-fork-posit-internal).
- **Merge lane.** Each push to `main`, `prerelease/**`, or `release/**` runs the full suite with credentials.
- **Full Suite lane.** Posit staff can run the tests, with credentials, against `main`, a release tag, or a commit of this repository.

### Running the Full Suite Lane (Posit-internal)

Use the Full Suite lane to run your new tests against your commit before merge, or to run more tests than the PR lane selects. You need access to `posit-dev/positron-builds`.

```shell
gh workflow run test-full-suite.yml --repo posit-dev/positron-builds --ref main \
  -f positron_ref=<main, refs/tags/<release tag>, or the full SHA of your commit> \
  -f grep='@:critical' \
  -f run_e2e_web=false -f run_e2e_windows=false -f run_ext_host=false \
  -f notify_on=never
```

- A commit that is not on `main` must be given by its full SHA, and it must be on a branch of this repository. The lane refuses a branch name, because a branch can move after the run starts. The lane also refuses the commit of a fork, unless a listed approver starts the run: see [Testing a PR from a Fork](#testing-a-pr-from-a-fork-posit-internal).
- The run has the test credentials, so no test skips for a missing credential.
- With no inputs but `positron_ref`, the lane runs every e2e test on Ubuntu (Electron and Chromium) and Windows, and the extension host suites. That is the full suite, and it uses many runners.
- `grep` accepts tags (comma-separated), test titles, or file names. Set it to run fewer tests.
- `run_e2e`, `run_e2e_web`, `run_e2e_windows` and `run_ext_host` are on by default. Set the ones you do not need to `false`.
- `run_unit` is off by default. Set it to `true` to add the unit suites.
- `notify_on` is `failures_only` by default, which posts a failed run to Slack. Use `never` for a run that is only for you.
- To repeat one test, set `grep` to its title and `repeat_each` to the number of runs.
- More lanes are off by default: the web lane on Rocky, openSUSE, SLES and Debian (`run_e2e_web_rocky` and so on), `run_e2e_pyrefly`, `run_e2e_remote_ssh`, `run_e2e_connect`, `run_e2e_jupyter`, and Workbench on the last stable release, on Rocky and on openSUSE (`run_e2e_workbench_stable`, `run_e2e_workbench_rocky`, `run_e2e_workbench_suse`).

### Testing a PR from a Fork (Posit-internal)

A PR from a fork is not tested automatically. There are two ways to run the full CI on its change. In both, read the full diff first, because the tests run with the test credentials.

| | Copy the PR to a branch of this repository | Run the Full Suite lane on the fork's commit |
|---|---|---|
| Who can do it | Each person with write access | A listed approver only |
| A new push | Tested automatically, as for each PR | Needs a new read of the diff and a new manual run |
| Test results | Statuses on the new PR | A link that you add to the fork PR by hand |
| Merge | The usual way, with a green `required-tests` | With the bypass option, because `required-tests` stays red |
| The contributor's PR | Closed without a merge; the commits keep their author | Merged |

**Copy the PR to a branch** when the work with the contributor is complete or the contributor no longer answers, when you want to add commits of your own, or when you expect more than one or two pushes before the merge. In many cases this is the easier way.

**Run the Full Suite lane on the fork's commit** when the contributor still works on the PR and you want test results before the review ends, or when the change is small and you want the contributor's own PR to be the one that merges.

#### Copy the PR to a branch of this repository

1. Read the full diff of the PR. A push to a branch of this repository starts the PR lane with the test credentials.
2. Check out the PR, and push it as a branch of this repository:

   ```shell
   gh pr checkout <number>
   git switch -c feature/<name>
   git push -u origin feature/<name>
   ```

3. Add your own changes to the branch, if you have any.
4. Open a PR from the new branch. Refer to the original PR in the description, and fill in the release notes, the QA notes and the test tags. You are now the owner of this PR.
5. Thank the contributor, tell them that the PR was moved, and close their PR without a merge.

#### Run the Full Suite lane on the fork's commit

A run in the Full Suite lane has the test credentials, so the lane runs the commit of a fork only for a listed approver. The list is the `LANE_CREDENTIAL_APPROVERS` variable of `posit-dev/positron-builds`.

1. Read the full diff of the head commit of the PR. Make sure that the change touches only the code and tests you expect. If it changes a workflow, a script, `package.json`, a lockfile or a build file, stop and ask the team before you start the run.
2. Start the Full Suite lane with the full SHA of the commit that you read. The lane refuses a branch name and a PR ref for a fork.

   ```shell
   gh workflow run test-full-suite.yml --repo posit-dev/positron-builds --ref main \
     -f positron_ref=<full SHA of the head commit> \
     -f grep='<tags for the area of the change>' \
     -f run_e2e_web=false -f run_e2e_windows=false \
     -f notify_on=never
   ```

   This sample runs the tagged e2e tests on Ubuntu (Electron) and the extension host suites. Remove `run_e2e_web=false` or `run_e2e_windows=false` to add the web or Windows lane when the change can behave differently there. Remove `grep` to run every test.
3. Add a link to the run in the PR. The run does not report a status to the PR.
4. After a new push to the fork, read the new diff and start a new run with the new SHA.
5. To merge, the PR needs one approval, as each PR does. The `required-tests` check stays red on a PR from a fork, so merge with the bypass option in the merge box, or with `gh pr merge <number> --admin --squash`. Members of the `positron-dev` team can do this. Merge only after the Full Suite run passes.

### Github Actions Test Artifacts

When a run is complete, you can debug any test failures that occurred using the HTML report. It has error info, test steps and screenshot(s). The report is the `playwright-report-<project>` artifact on the run in `positron-builds`, and it is kept for 3 days. For the merge lane, the report is also on the report server at `https://positron-reports.tail00da2.ts.net`, which you can open only from the Posit tailnet.

Traces, log attachments and crash dumps are on by default locally. In CI, a lane that turns on traces keeps them for failed and retried tests. Log attachments follow the same rule in a lane that turns them on, and crash dumps are off. To override either way, set `E2E_TRACES`, `E2E_ATTACH_LOGS` or `E2E_ATTACH_CRASH_DUMPS` to `on` or `off`. Before anything is uploaded, CI scans the artifacts for secret values and skips the upload if it finds any.

> [!TIP]
> To reproduce and debug a CI failure locally using the actual CI image, see [`.devcontainer/ci-arm/README.md`](../../.devcontainer/ci-arm/README.md).

## Notes About Updating Specific Tests

### Plot Tests That Use Resemblejs

In order to get the "golden screenshots" used for plot comparison is CI, you will need to temporarily uncomment the line of code marked with `capture master image in CI` or add a similar line of code for a new case. We must use CI taken snapshots because if the "golden screenshots" are taken locally, they will differ too much from the CI images to be useable with a proper threshold. You can't compare the current runtime plot against a snapshot until you have established a baseline screenshot from CI that is saved to `test/e2e/plots`.

### Critical Tests

If your test should run on all PRs, tag it with `@:critical`. Existing `@:critical` tests balance coverage and execution time (~15 min). If your test covers an untested area, consider adding it to this set. When in doubt, ask your friendly QA team.
