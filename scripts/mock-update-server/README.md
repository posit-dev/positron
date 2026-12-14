# Mock Positron update feed

A standalone dev tool that serves the `releases.json` documents
`AbstractUpdateService`
(`src/vs/platform/update/electron-main/abstractUpdateService.ts`) fetches, so the
update flow can be exercised from a source build without the real CDN and
without waiting for a release to ship.

It is **not** part of the shipped product -- it is a local Node server.

## What it serves

| Path | What asks for it | Response |
| --- | --- | --- |
| `/positron/<channel>/<platform>/releases.json` | the update check on macOS and Linux, and on Windows for a zip install or a source build | the advertised version as an `IUpdate` document |
| `/positron/<channel>/<platform>/<target>-releases.json` | the update check on a Windows installer build, where the file is prefixed with `product.json`'s `target` | same |
| `/positron/<channel>/release-notes/release-<version>.md` | the release notes button in the update tooltip | placeholder markdown |
| `/publish/<version>[/<commit>]` | you, to change what the feed advertises while Positron runs | plain-text confirmation |

Any channel (`releases`, `dailies`) and any platform each update service builds
resolves:

| OS | Platform segment | Feed file |
| --- | --- | --- |
| macOS | `mac/arm64`, `mac/x64` | `releases.json` |
| Linux | `deb/x86_64`, `deb/arm64`, `rpm/...` (`packageType`) | `releases.json` |
| Windows | `win/x86_64`, `win/arm64` | `user-releases.json` or `system-releases.json` for an installer build, or `releases.json` for a zip install or a source build, where `target` is unset |

Snap is absent on purpose: it has no HTTP feed and updates through the snap
store. The `url` in the response gets a plausible per-platform download name
(`.zip`, `.exe`, `.deb`, `.rpm`), though nothing downloads it.

Every response is sent with `Cache-Control: no-store` and no `Last-Modified` or
`ETag`. This matters: the main process fetches the feed through Electron's
`net.request`, which uses Chromium's HTTP cache, and a response carrying only
`Last-Modified` gets heuristic freshness of 10% of its age. Serving the feed as a
plain static file lets an edited feed be replayed from cache, which looks exactly
like the update check finding a version that is no longer being served.

## Setup

Updates are off in a source build for four separate reasons (no `quality`, not
built, an unsigned app the Electron auto-updater refuses, and a dev version newer
than any release). A gitignored `product.overrides.json` at the repo root, merged
over `product.json` when `VSCODE_DEV` is set, turns them on:

```json
{
	"quality": "dev",
	"updateUrl": "http://localhost:8902/positron"
}
```

`quality` is the opt-in: it is empty in the repo's `product.json`, so an unbuilt
Positron only has one if you put it there. That is what `devUpdateTesting` keys
on. Nothing else is required -- `update.positron.channel` already defaults to
`releases`.

By default the feed advertises one build newer than `product.json`
(`positronVersion`-`positronBuildNumber` + 1), so an update is available without
any further configuration. To compare against a different installed version, add
`positronVersion` / `positronBuildNumber` to the overrides, or start the server
with `--version`.

## Running it

```bash
npm run mock-update-server                        # port 8902, one build newer than product.json
npm run mock-update-server -- --port 9000
npm run mock-update-server -- --version 2026.09.0-2 --commit aaaaaaa
```

From VS Code, run the **Mock Update Server** task (Tasks: Run Task) instead.

Then launch Positron from sources with `./scripts/code.sh`. The check runs 30
seconds after startup, or on demand via **Check for Updates**.

## Testing a second update arriving mid-session

This is what makes "Restart to Update" install the version that is latest at
restart time (posit-dev/positron#8284) rather than the one that was pending when
the update was first found.

1. Launch Positron. Within 30s the tooltip reads **Restart to Update** with the
   advertised version.
2. Publish a newer version while it is still running:

   ```bash
   curl localhost:8902/publish/2026.09.0-3/bbbbbbb
   ```

3. Either wait up to 30s for the pending update to re-check the feed, or click
   **Restart to Update**, which re-checks first and postpones the restart when it
   finds something newer. The tooltip passes through **Downloading Newer Update**
   and settles back on **Restart to Update** with the new version.
4. Click **Restart to Update** again. It proceeds this time, and the main log
   records which version the install would have used:

   ```
   update#doQuitAndInstall - dev update testing, would install 2026.09.0-3 2026.09.0-3
   ```

## Faking a pending update from a hosted build

The mock feed is enough for a source build, but a signed build is the only place
the real download and Squirrel's second `checkForUpdates` can be exercised, and
there the flow above needs two dailies to publish while Positron is running.
**Developer: Stage Pending Update from Feed URL...** (macOS and Windows, update
state `Idle` or `Ready`; from `Ready` it replaces the pending update) skips the
wait: give it the URL of a feed document that advertises
an *older*, still-hosted build (`releases.json` on macOS, `<target>-releases.json`
on a Windows installer build), and the update service downloads and stages that build as the
pending update. The channel feed is left alone, so the pending
update's next re-check (or **Restart to Update**) sees the real latest release as
newer and runs the overwrite flow end to end.

For example, if the channel is currently at `2026.10.0-47`, publish a copy of
the `2026.10.0-31` document somewhere reachable, run the command with its URL,
wait for **Restart to Update** to show `-31`, and then either wait five minutes
or click **Restart to Update**. The tooltip should pass through **Downloading
Newer Update** and settle on `-47`.

Under `devUpdateTesting` the same command fetches the document itself and walks
the simulated download, so it also works against this mock server:

```bash
npm run mock-update-server -- --port 9000 --version 2026.09.0-1   # the "older" build
```

then enter `http://localhost:9000/positron/releases/mac/arm64/releases.json`, or
on Windows `http://localhost:9000/positron/releases/win/x86_64/releases.json`.

## Testing a failed overwrite download on a hosted build

Two scripts run the flow above end to end on a signed build, then cut the overwrite download partway through and check what the update service does next. Both stage the current release as the pending update, use **Restart to Update** to start downloading the current daily over it, and cut `cdn.posit.co` once a couple of megabytes have arrived. They drive the app through the `drive-positron` helpers in a throwaway profile, with `update.mode` set to `manual`, and print a PASS/FAIL table at the end; the logs, screenshots and the proxy's log stay in the results folder.

The two platforms are expected to behave differently, because Squirrel (macOS) deletes its staged update when its check starts, while on Windows Positron keeps the pending installer itself:

| | macOS | Windows |
| --- | --- | --- |
| Script | `test-overwrite-failure-macos.sh [--no-install] <.app, .dmg or .zip>` | `test-overwrite-failure-windows.sh <Positron.exe or install folder>`, in Git Bash |
| After the cut | Idle; **Restart to Update** is no longer offered | the pending update is restored and re-staged; its installer is still in the update cache |
| Then | a retry about 5 minutes later downloads and stages the daily | the 5-minute overwrite re-check runs again |
| Install check | **Restart to Update** installs the daily | **Restart to Update** installs the restored release |
| Build under test | copied to a temp folder; the original is untouched | **replaced**: the background installer applies the staged update however Positron exits; reinstall to run again |
| Needs | `sudo` (see below), a build older than the daily | a per-user installer build (not a zip or a system install) |

Both need jq, node and `node_modules` in the checkout, and refuse to start while another Positron is running. They take 10-15 minutes.

The cut comes from `cut-proxy.ts`, a local proxy that tunnels everything and, on `GET /cut`, closes every open tunnel to `cdn.posit.co` and refuses new ones, so the download fails at once instead of stalling. On Windows the app reaches it through `--proxy-server`. Squirrel ignores that switch and follows only the macOS system proxy, so the macOS script points the system proxy at it (hence `sudo`) for the minute or two around the cut, and refuses to run if a proxy is already configured. If that script is killed before it cleans up, turn the proxy off in System Settings > Network > Details > Proxies.

The proxy also works by hand:

```bash
node --experimental-strip-types scripts/mock-update-server/cut-proxy.ts --port 8903
curl localhost:8903/status    # open tunnels and bytes received
curl localhost:8903/cut       # close tunnels to cdn.posit.co and refuse new ones
curl localhost:8903/restore
```

## Limits

A source build cannot install what a feed advertises: on macOS it is unsigned, so
Electron's auto-updater refuses it outright, and on Windows there is no Inno
install for the downloaded installer to swap into. Under `devUpdateTesting` both
services simulate the download instead (`simulateStagedUpdate`, shared on
`AbstractUpdateService`), holding each state for a few seconds so the UI is
observable, and `doQuitAndInstall` logs rather than installing. So this exercises
which version the service *selects* and hands over -- not the install itself,
which needs a real signed build.

The overwrite re-check interval is also shortened from 5 minutes to 30 seconds
under `devUpdateTesting`, so each attempt does not take five minutes.

Useful log lines (main channel, `--log debug` for the URLs):

```
update#doReconfigure - update URL is ...
update#checkForUpdates, <version> is available
update#checkForOverwriteUpdates ... newer update available, restarting update machinery
update#checkForOverwriteDownload - newer update confirmed
update#simulateStagedUpdate - dev update testing, staging update without downloading it
```
