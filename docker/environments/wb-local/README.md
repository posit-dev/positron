# Local Positron & Workbench environment (`npm run pwb`)

Run Positron and Posit Workbench together on your machine, against versions you
pick, in one command.

## Prerequisites

- Docker Desktop with 8+ CPUs and 16 GB RAM.
- `workbench.lic` and `connect.lic` in `docker/environments/wb-local/`.
- `.env` is created from `.env.example` on first run; you are prompted for
  `WB_PASSWORD` if it is unset.
- Optional: `fzf` for arrow-key pickers (without it you get a numbered prompt).
  Install with `brew install fzf` (macOS), `sudo apt install fzf` (Debian/Ubuntu),
  `winget install junegunn.fzf` (Windows), or `conda install -c conda-forge fzf`.
- Windows: one extra setup step, see [Windows](#windows).

## Quick start

1. Login once, when prompted for a password, enter your **GitHub Personal Access Token**, not your GitHub password. The token needs `read:packages` scope.

   ```bash
   docker login ghcr.io -u <your_github_username>
   ```

2. Drop `workbench.lic` and `connect.lic` into `docker/environments/wb-local/`.
3. Create `.env` from `.env.example`. Secrets are in 1Password.
4. `npm run pwb`.

First run asks which Positron and Workbench you want, installs them, and brings
the stack up. Open http://localhost:8787 and log in as `user1` and password as set in `WB_PASSWORD`.

## Windows

Works on Windows x64 (the same amd64 packages CI installs). Run the commands from
PowerShell or Windows Terminal like anywhere else; the script itself executes
under Git Bash, and you never need a Git Bash window.

That last part is the one setup step. npm has to be pointed at Git Bash:

```bash
npm config set script-shell "C:\Program Files\Git\bin\bash.exe"
```

Without it npm runs scripts through `cmd.exe`, where bare `bash` resolves to
`C:\Windows\System32\bash.exe` -- the WSL launcher -- so the script would run
inside a Linux distro that typically has no reachable Docker daemon and no `gh`.
It detects that case and tells you rather than failing obscurely.

Two things behave differently than on macOS or Linux:

- Prefer PowerShell or Windows Terminal over a mintty (Git Bash) window.
  `npm run pwb -- shell` runs `docker exec -it`, and the `fzf` pickers both want
  a real Windows console; mintty is not one.
- The license files must be LF, not CRLF. Connect refuses to parse a CRLF
  license and just answers 402 forever, and rstudio-server rejects one outright.
  Both are staged through a CR strip now, so a license saved on Windows is
  handled, but see [Troubleshooting](#troubleshooting) if you hit it another way.

## Commands

| Command | What it does |
| --- | --- |
| `npm run pwb` | Bring the stack up. First run: pick versions and install. Already installed: (re)start and show status. Safe to re-run anytime. |
| `npm run pwb -- --reinstall` | Re-run the pickers and reinstall, to switch Positron/Workbench versions. |
| `npm run pwb -- --credentials=<type>` | Install with a managed data-source connection: `databricks`, `snowflake`, `azure`, or `aws`. See [Managed credentials](#managed-credentials). |
| `npm run pwb -- --workbench=<release\|daily\|URL> --positron=<release\|daily\|TAG>` | Skip the version pickers. Required when there is no TTY (agents, CI, piped runs). See [Non-interactive runs](#non-interactive-runs). |
| `npm run pwb -- --positron-build=<run\|file>` | Swap a Positron Workbench build from a GitHub Actions run, or a local tarball, in place of the official one. See [Testing a Positron build](#testing-a-positron-build). |
| `npm run pwb -- --vsix=<file>` | Install an extension `.vsix` for `user1`. Repeatable. |
| `npm run pwb -- --ttl N` | Set the auto-stop to N minutes; `--no-ttl` disables it. |
| `npm run pwb -- status` | Containers, installed versions, and URLs. |
| `npm run pwb -- logs [svc]` | Tail logs: `rserver` (default), `connect`, or a container name. |
| `npm run pwb -- shell [svc]` | Open a shell in a container: `test` (default), `postgres`, or `connect`. |
| `npm run pwb -- --os=<os>` | Host OS for the test container: `ubuntu24` (default), `rocky9` or `opensuse15`. |
| `npm run pwb -- --launcher=k8s` | Start each session as a pod in a local k3d cluster. See [Sessions in Kubernetes pods](#sessions-in-kubernetes-pods). |
| `npm run pwb -- stop` | Pause the stack (containers stopped, volumes kept). |
| `npm run pwb -- down` | Tear the stack down (removes containers and volumes). |

`npm run pwb -- --help` prints the same reference in your terminal.

## Auto-stop

The stack stops itself after 60 minutes so a forgotten one doesn't sit there
burning CPU (you're working in a browser, not the container, so it's easy to
lose track). Each `npm run pwb` resets the timer, and it only stops the instance
it was scheduled for, so a manual restart is never cut short. Change it with
`--ttl N` or turn it off with `--no-ttl` (or set `WB_TTL_MINUTES`).

## Version pickers

- **Positron**: choose Release or Daily, then pick a specific version.
- **Workbench**: Release or Daily (each resolves to the current build, matching
  the workbench-nightly CI), or a custom package URL to pin a specific build.
  The URL is checked for format, arch, and reachability before install -- including
  that the package format matches the OS, so a `.deb` pinned against a `rocky9`
  stack is rejected up front rather than at install time.

## Non-interactive runs

The pickers read from `/dev/tty`, so they can't be answered by an agent, a cron
job, or a piped run. Name the builds up front instead and both pickers are
skipped:

```bash
npm run pwb -- --workbench=daily --positron=release
npm run pwb -- --reinstall --workbench=daily --positron=daily
# pin exact builds
npm run pwb -- --workbench=https://dl.dailies.rstudio.com/.../rstudio-workbench-...deb --positron=2026.08.0-304
```

`release` or `daily` resolves that channel's current build; anything else is used
verbatim (a package URL for `--workbench`, a build tag for `--positron`).
`WB_WORKBENCH` / `WB_POSITRON` in `.env` do the same. Without a TTY and without
these flags the run now stops and tells you what to pass, rather than silently
installing whichever build happened to be listed first.

Note that the e2e suites which exercise newer Positron features (for example
Data Connections) need `--positron=daily`; a release build can be too old and the
test fails on a missing UI element rather than anything real.

## Testing a Positron build

To try a branch in Workbench, swap its build in over the official Positron:

```bash
npm run pwb -- --positron-build=<run ID or run URL>
npm run pwb -- --positron-build=path/to/positron-workbench-linux-x64-branch.tar.gz
```

Workbench runs a separate flavor of Positron, the `vscode-reh-web-pwb-linux-<arch>`
build, which has to be built on Linux. It also needs Workbench's license key
swapped in, or Workbench rejects it and every session exits at startup. CI does
both in `build-workbench.yml` of `posit-dev/positron-builds`. So the easy way to get
a build of a branch is to let CI make it. Either:

- put `@:workbench` in a PR's description, and every push builds it, along with
  running that lane's e2e tests, or
- start the Full Suite in `posit-dev/positron-builds` on your commit with only the Workbench lanes on:

  ```bash
  gh workflow run test-full-suite.yml --repo posit-dev/positron-builds --ref main -f positron_ref=<full SHA> -f run_e2e=false -f run_e2e_web=false -f run_e2e_windows=false -f run_ext_host=false
  ```

Then pass that run's ID or URL once its build job has finished. The Workbench e2e
tests that follow can be cancelled; the build is uploaded already. CI keeps the
artifact for 1 day, so the download is kept in
`docker/environments/wb-local/.builds` (the latest one only) for re-applying after
a `down` or `--reinstall`. A run URL can name any repo, so a positron-builds
release run works too.

The build goes where the installer put Positron, and `status` shows it as
`Positron build`. It stays through `stop` and restarts; `--reinstall` or `down`
puts an official Positron back. Before touching the stack the script checks that
the download is a Workbench build for the container's architecture, and it warns
if the build still has the default license key.

### On Apple Silicon

CI builds the Workbench tarball for linux-x64 only, so it does not run in the
arm64 container an Apple Silicon Mac gets by default. Switch the stack to an
emulated amd64 container by adding this to `.env`:

```bash
WB_CONTAINER_ARCH=amd64
```

That recreates the container, so the next run reinstalls, and everything is
slower under emulation (as with `--os=opensuse15`). Keep it in `.env` rather
than setting it for one run: a run without it recreates the container at arm64
again. A positron-builds release run has an arm64 build and needs none of this.

### Extensions

`--vsix=<file>` installs an extension for `user1` with Positron's own CLI, the
same path as **Extensions: Install from VSIX**. Repeat it to install several.
Reload an open session to pick it up.

After a Positron build changes, its first session reinstalls the extensions it
bundles, and a bundled copy newer than yours replaces it. The script warns when
that would happen; start one session, then run the same `--vsix` again.

## Choosing the OS

The stack runs on Ubuntu 24 by default. Pass `--os=` (or set `WB_OS` in `.env`)
to run the same Workbench + Positron install on one of the other OSes the e2e
lanes cover:

| `--os=` | OS | e2e lane | PR tag |
| --- | --- | --- | --- |
| `ubuntu24` | Ubuntu 24.04 | `workbench` (default) | `@:workbench` |
| `ubuntu24` | Ubuntu 24.04, last stable Workbench | `workbench-stable` | `@:workbench-stable` |
| `rocky9` | Rocky Linux 9 | `workbench-rocky` | `@:workbench-rocky` |
| `opensuse15` | openSUSE Leap 15.6 | `workbench-suse` | `@:workbench-suse` |

`@:workbench-all` is shorthand for the three OS lanes at once (Ubuntu + Rocky +
openSUSE) when a change warrants full platform coverage. It supersedes those
three tags rather than adding to them, so a PR carrying both `@:workbench-all`
and, say, `@:workbench-rocky` reports just `@:workbench-all`. It does **not**
imply `@:workbench-stable`, which varies the Workbench version rather than the
OS.

```bash
npm run pwb -- --os=rocky9     --workbench=daily --positron=daily
npm run pwb -- --os=opensuse15 --workbench=daily --positron=daily
```

The OSes differ in more than the base image, and all of it is handled for you.
Both rpm OSes install a `.rpm` instead of a `.deb` with `apt` -- Rocky from the
feed's `rhel9` entries with `dnf`, openSUSE from its `opensuse15` entries with
`zypper`.

### Workbench runs under supervisord

On every OS the installer runs rserver and the session launcher under
supervisord (from Ubuntu universe, EPEL on Rocky, and the main openSUSE repo),
the same way Posit's own Workbench container images run them. These containers
have no systemd, and the SysV init scripts the packages ship cannot see their
own processes inside a container: `stop` was a silent no-op and `restart`
produced a second rserver wedged on "Address already in use". supervisord
tracks its children by pid, so the usual verbs mean what they say, and a
crashed rserver restarts on its own. The config is at `/etc/supervisord.conf`,
which `supervisorctl` finds without `-c`:

```bash
docker exec test sudo supervisorctl status
docker exec test sudo supervisorctl restart rstudio-server   # what the CI action and the enforced-settings test do
docker exec test sudo supervisorctl start all                # what `npm run pwb` does after a container stop/start
```

Restarting `rstudio-launcher` also ends every running session, so restart
`rstudio-server` alone unless the launcher is what you are testing.

### openSUSE runs emulated on Apple Silicon

Posit publishes the openSUSE 15 Workbench package for **x86_64 only** (both the
daily and stable feeds), unlike `rhel9` and `noble`, which have arm64 builds. So
on an Apple Silicon Mac `--os=opensuse15` forces the `test` container to
`linux/amd64` and runs it under emulation. The run says so up front. It works,
and it is what CI runs natively, but expect the install and the tests to be
noticeably slower than the other two OSes. Asking for an arm64 openSUSE build
fails fast with an explicit message rather than silently downloading the x86 rpm.

### Switching OS reinstalls

`--os` changes the compose `image:`, which makes Compose recreate the `test`
container. That wipes the in-container install, so **switching OS always
reinstalls**; the run tells you when it is about to do that. Only one stack runs
at a time locally either way, because the compose file pins `container_name` and
fixed host ports.

Once a stack exists, a bare `npm run pwb` **stays on whatever OS it already is**,
so resuming a Rocky stack doesn't silently rebuild it as Ubuntu. Pass `--os`
(or set `WB_OS`) to move it deliberately.

## Sessions in Kubernetes pods

By default, Workbench starts each Positron session as a process in the `test` container (the Local launcher). With `--launcher=k8s`, Workbench starts each session as a pod in a single-node Kubernetes cluster (the Kubernetes launcher). Workbench itself stays in the `test` container.

```bash
npm run pwb -- --launcher=k8s --workbench=daily --positron=daily
```

Prerequisite: [k3d](https://k3d.io) on the host (`brew install k3d`). The host does not need `kubectl`: the cluster node has it.

What the flag adds to the stack:

- A k3d cluster named `wb-k8s`, on the Docker network of the compose stack. Its one node is the container `k3d-wb-k8s-server-0`.
- Two Docker volumes that the `test` container and the cluster node both mount: `wb-local-home` at `/home` and `wb-local-rstudio-server` at `/usr/lib/rstudio-server`. Each pod mounts the same two paths. Thus a pod has the same home directories, the same Workbench session components, and the same Positron build as the `test` container. The Positron commit in the pod always matches the commit of the browser client, because both come from the same files.
- A session image, `wb-local/session:<tag>`. It is the image of the `test` container with one change (`chmod 711 /root`), so the session user can use the Python installations under `/root`. The script builds the image and loads it into the cluster. The first load takes about 3 minutes.
- The namespace `positron-sessions`, with a service account for the launcher ([k8s-launcher.yaml](k8s-launcher.yaml)).
- The launcher configuration in `/etc/rstudio` of the `test` container ([configure-k8s-launcher.sh](configure-k8s-launcher.sh)).

To see the session pods:

```bash
docker exec k3d-wb-k8s-server-0 kubectl -n positron-sessions get pods
```

To run the e2e tests that have the `@:workbench-k8s` tag:

```bash
npx playwright test --project e2e-workbench --grep '@:workbench-k8s' --workers 1
```

Limits:

- A pod resolves the names `postgres`, `connect` and `test` to the addresses that these containers had when the script created the cluster. If a container gets a new address later, delete the cluster (`npm run pwb -- down`) and start again.
- A test that changes the machine of the session with `docker exec test` changes the `test` container, not the pod.
- Only `--os=ubuntu24` is tested.
- A change of launcher mode or of the `test` container image (`--os`, or a new default image tag) recreates the `test` container. The script then also deletes the cluster and the two volumes, so Workbench and Positron get reinstalled and the session image is loaded again. When a stack exists, `npm run pwb` without the flag keeps the launcher mode of that stack. `WB_LAUNCHER=k8s` in `.env` has the same effect as the flag.

`npm run pwb -- stop` also stops the cluster, and `npm run pwb -- down` deletes it.

## Managed credentials

To test Positron's managed data-source connections (the credentials Workbench
hands to a session), install with `--credentials=<type>`. One provider per
install; re-run with `--reinstall --credentials=<type>` to switch.

| Type | Configures | Reads from `.env` |
| --- | --- | --- |
| `databricks` | `/etc/rstudio/databricks.conf` + `databricks-enabled` | `DATABRICKS_URL_`, `DATABRICKS_CLIENT_ID_` |
| `snowflake` | `/etc/rstudio/snowflake.conf` + `allow-refresh-snowflake-roles` | `SNOWFLAKE_ACCOUNT_`, `SNOWFLAKE_CLIENT_ID_`, `SNOWFLAKE_CLIENT_SECRET_` |
| `azure` | OpenID auth in `rserver.conf` + `openid-client-secret` + JIT home dirs | `AZURE_SERVICE_PRINCIPAL_CLIENT_SECRET_` |
| `aws` | The same OpenID sign-in as `azure`. See [AWS](#aws). | `AZURE_SERVICE_PRINCIPAL_CLIENT_SECRET_` |

1. Put the values for your provider in `docker/environments/wb-local/.env` (templated in
   `.env.example`). They live in the team 1Password vault. Wrap each value in
   single quotes -- `.env` is sourced by the shell, so a secret containing a `$`,
   space, or `#` is mangled (or errors out) without them. The trailing underscore
   on the names above is optional locally; the bare names (`SNOWFLAKE_ACCOUNT`, as
   stored in 1Password / GitHub secrets) are accepted as aliases.
2. Install with the flag:
   ```bash
   npm run pwb -- --credentials=snowflake
   ```
   The install fails fast if the chosen provider's variables are unset.

### AWS

Workbench gives a session AWS credentials only when the user signs in through OpenID Connect, so `aws` writes the same configuration as `azure`. Sign in as the Entra test account, not as `user1`.

The install does not assign an AWS role, because Workbench registers the test account only at its first sign-in. The e2e fixture assigns the role after that sign-in. To assign the role by hand, sign in one time, then run:

```bash
docker exec test sudo rstudio-server set-aws-role-arns positron.service <role ARN>
```

The Redshift workgroup that the e2e test connects to is private. The machine that runs the container must be on the Tailscale network.

## Access

| Service | URL | Login |
| --- | --- | --- |
| Workbench | http://localhost:8787 | `user1` / `WB_PASSWORD` (from `docker/environments/wb-local/.env`) |
| Connect | http://localhost:3939 | bootstrapped per run |

## Troubleshooting

- **"Forbidden" on first login**: clear the `vscode-tkn` cookie for `localhost`
  and refresh.
- **Every Positron session exits about 35 seconds after it starts**, with a
  "Session Exited" dialog: check the launcher log for
  `checkExited ... [description: End of file]`:

  ```bash
  docker exec test bash -c 'grep checkExited /var/log/rstudio/launcher/rstudio-local-launcher-*.log | tail -3'
  ```

  That is the Workbench launcher giving up on a session that is still running,
  not a Positron failure. It happened with Workbench `2026.10.0-daily+140` and
  was gone in `+190`. A bare `npm run pwb` resumes whatever Workbench was installed
  and never updates it, so reinstall with a current one:
  `npm run pwb -- --reinstall --workbench=daily --positron=daily` (then re-apply
  any `--positron-build`).
- **A custom build's sessions exit right away**, and the session output
  (`/var/lib/rstudio-launcher/Local/output/user1/*.stderr`) says
  `Invalid license key; signature is invalid`: the build still has the default
  license key. See [Testing a Positron build](#testing-a-positron-build).
- **One stack at a time** (`container_name: test`). To compare two Workbench
  versions, `down` one and bring up the other.
- **Apple Silicon**: the Connect service runs emulated (amd64) and is slow to
  start.
- **`dependency failed to start: container connect is unhealthy`**: usually the
  Connect license. Connect starts either way, so check what it thinks it has:

  ```bash
  docker exec connect /opt/rstudio-connect/bin/license-manager status
  ```

  An empty "License file status" with `Has-Key: No` means the file was not parsed
  at all, and every request answers 402. A CRLF license does exactly this (see
  [Windows](#windows)); so does a missing or expired one.
