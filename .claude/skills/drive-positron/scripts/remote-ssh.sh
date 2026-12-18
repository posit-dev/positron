#!/usr/bin/env bash
# Sets up Remote SSH to this same machine, with the checkout's own server on the
# remote side, so a run can test a branch's Remote SSH and remote extension host
# changes. CI only: it changes the machine, so it refuses unless CI=true, which a
# CI job has and a developer's shell does not. Never set CI to get past that on
# someone's own machine. Linux only, and only as root.
#
# It starts an SSH server on 127.0.0.1, adds the host to ~/.ssh/config, and puts
# a server in ~/.positron-server that runs the checkout's compiled out/ (the
# same code the desktop app runs). That server has no web UI, so it needs no
# license. A source build borrows the latest daily's commit to name its server
# folder, so the server goes under that commit and under "undefined", the name
# used when the daily cannot be read.
#
# Usage:
#
#   --repo DIR   the Positron checkout to serve (default: the current folder).
#
# Then run "Remote-SSH: Connect Current Window to Host..." and pick the host it
# prints. The remote is this machine, as root, with the same files. Its shell is
# a login shell, so variables set only in this job's environment are not set
# there. A second call changes nothing that is set up and keeps a running
# server, even if the checkout was compiled again since. To serve a new compile,
# stop that server (pkill -f "$HOME/.positron-server/bin/") and run this again.
#
# The client reads the daily manifest again at each connection. If a new daily
# came out since this ran, or its read here failed, the client asks for a folder
# with no server in it and downloads the daily's server, which then refuses the
# connection with "version mismatch". Run this again and reconnect.
#
# Stdout: one JSON line, e.g. {"ok":true,"host":"remote","port":2222,"installed":true,"commit":"a4fe28...","server":"/root/.positron-server/bin/a4fe28...","node":"/usr/local/bin/node","running":false}
#   installed   true when this call installed openssh-server, false when it was there
#   commit      the daily commit the server was put under, or null when the daily could not be read
#   server      the server folder a connection uses; its bin/positron-server is the wrapper
#   running     true when a server from this checkout was running, so nothing was rebuilt
# Exit code: 0 when the host is ready to connect to, 1 when it is not or this is not CI, 2 on a usage error.
#
# Required tools on PATH: jq, curl, and apt-get when openssh-server is not installed.

set -u
DIR="$(dirname "${BASH_SOURCE[0]}")"
HOST=remote
PORT=2222
STATE=/opt/drive-positron/remote-ssh
MARKER="# Written by drive-positron remote-ssh.sh"

ARGV=("$@")
usage_error() { exec node "$DIR/dp.ts" usage-error "${0##*/}" "$1" ${ARGV[@]+"${ARGV[@]}"}; }
# Each call leaves a line in the action log, so a run's log shows the setup.
fail() {
	local out
	out=$(jq -cn --arg e "$1" '{ok: false, error: $e}')
	echo "$out"
	node "$DIR/dp.ts" fail remote-ssh.sh '' "$out" ${ARGV[@]+"${ARGV[@]}"} >/dev/null 2>&1
	exit 1
}

# make_root REPO ROOT: the checkout's out/ without the web UI page, whose
# presence makes the server ask for a license, and links to the rest.
make_root() {
	rm -rf "$2" && mkdir -p "$2/.build" || return 1
	# Hard links are fast; a copy covers out/ on another file system. A failed
	# cp -al leaves a partial out/ that cp -R would copy into, not over.
	cp -al "$1/out" "$2/out" 2>/dev/null || { rm -rf "$2/out" && cp -R "$1/out" "$2/out"; } || return 1
	rm -f "$2/out/vs/code/browser/workbench/workbench.html"
	local f
	for f in extensions node_modules remote product.json package.json build; do
		ln -s "$1/$f" "$2/$f" || return 1
	done
	# A dev server reads its built-in and bootstrap extensions (Quarto, Jupyter,
	# debugpy...) from .build/ beside out/. Not all of .build: ROOT is inside it.
	for f in builtInExtensions bootstrapExtensions; do
		[[ ! -e "$1/.build/$f" ]] || ln -s "$1/.build/$f" "$2/.build/$f" || return 1
	done
}

# plant_server SERVER_DIR NODE ROOT NAME: the folder the install script looks
# in, with the wrapper at bin/NAME.
# The wrapper runs node as a child, not with exec: the install script finds a
# running server by its wrapper path in `ps`.
plant_server() {
	rm -rf "$1" && mkdir -p "$1/bin" || return 1
	ln -s "$3/product.json" "$1/product.json" || return 1
	{
		echo '#!/usr/bin/env bash'
		echo "$MARKER"
		echo 'export VSCODE_DEV=1 NODE_ENV=development'
		printf '%q %q "$@" --disable-extension=vscode.vscode-api-tests &\n' "$2" "$3/out/server-main.js"
		echo 'child=$!'
		echo "trap 'kill \$child 2>/dev/null' TERM INT HUP EXIT"
		echo 'wait $child'
	} > "$1/bin/$4" && chmod +x "$1/bin/$4"
}

# add_host CONFIG KEY: the Host block, first in CONFIG. ssh takes the first
# value it finds for each option, so an earlier Host * would win over this
# block's Port, User or IdentityFile. CONFIG need not exist yet.
add_host() {
	{
		printf '%s\nHost %s\n  HostName 127.0.0.1\n  Port %s\n  User root\n  IdentityFile %s\n  IdentitiesOnly yes\n  StrictHostKeyChecking no\n  UserKnownHostsFile /dev/null\n\n' "$MARKER" "$HOST" "$PORT" "$2"
		[[ ! -f "$1" ]] || cat "$1"
	} > "$1.new" && mv "$1.new" "$1" && chmod 600 "$1"
}

REPO="$PWD"
while [[ $# -gt 0 ]]; do
	case "$1" in
		-h|--help) exec node "$DIR/dp.ts" help "$0" ;;
		--repo=*) set -- "${1%%=*}" "${1#*=}" "${@:2}" ;;  # --flag=value is --flag value, as in the dp.ts helpers
		--repo) [[ $# -ge 2 ]] || usage_error "--repo needs a value"; REPO="$2"; shift 2 ;;
		*) usage_error "unknown argument $1" ;;
	esac
done

[[ "${CI:-}" == true ]] || fail "CI only: this installs a system package, starts an SSH server that takes root logins, and writes under /opt and ~/.ssh, so it does not run on a developer's machine"
[[ "$(uname -s)" == Linux ]] || fail "Linux only: the CI container is Linux"
[[ "$(id -u)" == 0 ]] || fail "it needs root: the remote user is root"
REPO="$(cd "$REPO" 2>/dev/null && pwd)" || fail "no folder $REPO"
[[ -f "$REPO/out/server-main.js" ]] || fail "no out/server-main.js in $REPO: compile the checkout first, or pass --repo"
[[ -d "$REPO/remote/node_modules" ]] || fail "no remote/node_modules in $REPO: run pnpm install in the checkout"

# The node the server runs on must match the one remote/node_modules was built for.
NODE=$(cd "$REPO" && NODE_OPTIONS=--experimental-strip-types node build/lib/node.ts 2>/dev/null)
if [[ ! -x "$NODE" ]]; then
	WANT=$(sed -n 's/^target="\([0-9]*\)\..*/\1/p' "$REPO/remote/.npmrc")
	NODE=$(command -v node)
	[[ -n "$WANT" && "$(node -p 'process.versions.node.split(".")[0]')" == "$WANT" ]] \
		|| fail "no node $WANT for the server: run pnpm run gulp node in $REPO"
fi

DATA_DIR="$HOME/$(jq -r .serverDataFolderName "$REPO/product.json")"
SCRIPT_NAME=$(jq -r .serverApplicationName "$REPO/product.json")
# Beside out/, so hard links work.
ROOT="$REPO/.build/remote-ssh-server"

INSTALLED=false
MISSING=()
[[ -x /usr/sbin/sshd ]] || MISSING+=(openssh-server)
command -v ps >/dev/null || MISSING+=(procps)
if [[ ${#MISSING[@]} -gt 0 ]]; then
	command -v apt-get >/dev/null || fail "${MISSING[*]} is not installed and this machine has no apt-get to install it with"
	LOG=$(mktemp)
	trap 'rm -f "$LOG"' EXIT
	{ apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${MISSING[@]}"; } > "$LOG" 2>&1 \
		|| fail "apt-get could not install ${MISSING[*]}: $(tail -n 3 "$LOG" | tr '\n' ' ')"
	[[ " ${MISSING[*]} " == *" openssh-server "* ]] && INSTALLED=true
fi

# An SSH server of its own: key login only, on 127.0.0.1, beside any other one.
mkdir -p "$STATE" /run/sshd && chmod 700 "$STATE" || fail "could not make $STATE"
for key in host_ed25519 id_ed25519; do
	[[ -f "$STATE/$key" ]] || ssh-keygen -q -t ed25519 -N '' -f "$STATE/$key" || fail "could not make the key $STATE/$key"
done
cp "$STATE/id_ed25519.pub" "$STATE/authorized_keys"
cat > "$STATE/sshd_config" <<EOF
ListenAddress 127.0.0.1
Port $PORT
HostKey $STATE/host_ed25519
PidFile $STATE/sshd.pid
AuthorizedKeysFile $STATE/authorized_keys
PermitRootLogin prohibit-password
PasswordAuthentication no
ChallengeResponseAuthentication no
UsePAM no
EOF
if ! { [[ -f "$STATE/sshd.pid" ]] && kill -0 "$(cat "$STATE/sshd.pid")" 2>/dev/null; }; then
	/usr/sbin/sshd -f "$STATE/sshd_config" -E "$STATE/sshd.log" || fail "sshd did not start: $(tail -n 3 "$STATE/sshd.log" 2>/dev/null | tr '\n' ' ')"
fi

mkdir -p "$HOME/.ssh" && chmod 700 "$HOME/.ssh" || fail "could not make $HOME/.ssh"
if ! grep -qxF "$MARKER" "$HOME/.ssh/config" 2>/dev/null; then
	grep -qiE "^[[:space:]]*Host([[:space:]]+[^[:space:]]+)*[[:space:]]+$HOST([[:space:]]|$)" "$HOME/.ssh/config" 2>/dev/null \
		&& fail "$HOME/.ssh/config already has a Host $HOST that this did not write"
	add_host "$HOME/.ssh/config" "$STATE/id_ed25519" || fail "could not write $HOME/.ssh/config"
fi
ssh -F "$HOME/.ssh/config" -o BatchMode=yes -o ConnectTimeout=10 "$HOST" true 2>/dev/null || fail "ssh $HOST could not log in: see $STATE/sshd.log"

# The same manifest the client reads, so the folder names match.
URL=$(sed -n "s/^const DAILY_RELEASES_URL = '\(https:[^']*\)';$/\1/p" "$REPO/extensions/open-remote-ssh/src/serverConfig.ts")
[[ -n "$URL" ]] || fail "no DAILY_RELEASES_URL in extensions/open-remote-ssh/src/serverConfig.ts: the client may name its server folder another way now"
# Retried: a miss here, when the client's own read works, leaves the client
# asking for a folder with no server in it.
COMMIT=
for _ in 1 2 3; do
	COMMIT=$(curl -fsS --max-time 10 "$URL" 2>/dev/null | jq -r '.commit // empty' 2>/dev/null)
	[[ -n "$COMMIT" ]] && break
	sleep 2
done

RUNNING=false
WRAPPER="$DATA_DIR/bin/${COMMIT:-undefined}/bin/$SCRIPT_NAME"
grep -qxF "$MARKER" "$WRAPPER" 2>/dev/null && pgrep -f "$WRAPPER" >/dev/null && RUNNING=true
if [[ "$RUNNING" == false ]]; then
	# Another running server (a daily from an earlier connection) would be used in
	# place of this one. Match commands that start with a server script or its node.
	pkill -f "^([^ ]*/)?(ba|da)?sh $DATA_DIR/bin/|^$DATA_DIR/bin/" 2>/dev/null
	make_root "$REPO" "$ROOT" || fail "could not make the server root $ROOT"
	for name in ${COMMIT:+"$COMMIT"} undefined; do
		plant_server "$DATA_DIR/bin/$name" "$NODE" "$ROOT" "$SCRIPT_NAME" || fail "could not write the server in $DATA_DIR/bin/$name"
	done
fi

node "$DIR/dp.ts" log remote-ssh.sh '' "host $HOST ready -> server ${COMMIT:-undefined}, $([[ $RUNNING == true ]] && echo 'kept the running one' || echo 'planted')" >/dev/null 2>&1
jq -cn --arg h "$HOST" --argjson p "$PORT" --argjson i "$INSTALLED" --arg c "$COMMIT" --arg s "$DATA_DIR/bin/${COMMIT:-undefined}" --arg n "$NODE" --argjson r "$RUNNING" \
	'{ok: true, host: $h, port: $p, installed: $i, commit: (if $c == "" then null else $c end), server: $s, node: $n, running: $r}'
