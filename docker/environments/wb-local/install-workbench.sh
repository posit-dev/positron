#!/bin/bash

# Initialize error tracking
ERRORS=()

# Function to log errors
log_error() {
    ERRORS+=("$1")
    echo "❌ ERROR: $1"
}

# Parse command line arguments
CI_MODE=false
CI_STABLE_MODE=false
CREDENTIALS=""
while [ $# -gt 0 ]; do
  case $1 in
    --ci)
      CI_MODE=true
      shift
      ;;
    --ci-stable)
      CI_STABLE_MODE=true
      shift
      ;;
    --credentials=*)
      CREDENTIALS="${1#*=}"
      shift
      ;;
    --credentials)
      CREDENTIALS="$2"
      shift 2
      ;;
    *)
      echo "Unknown option: $1"
      exit 1
      ;;
  esac
done

# Validate credential type if provided
if [ -n "${CREDENTIALS}" ]; then
    case "${CREDENTIALS}" in
        databricks|snowflake|azure|aws) ;;
        *)
            echo "Invalid --credentials value: '${CREDENTIALS}' (expected: databricks, snowflake, azure, or aws)"
            exit 1
            ;;
    esac
fi

# Interactive installation prompt (skip in CI mode)
if [ "$CI_MODE" = true ]; then
    echo ""
    echo "CI Mode: Installing latest versions..."
    echo "======================================"
elif [ "$CI_STABLE_MODE" = true ]; then
    echo ""
    echo "CI Stable Mode: Installing latest Positron + released Workbench..."
    echo "======================================================================"
elif [ -z "${WB_URL}" ] && [ -z "${POSITRON_TAG}" ]; then
    echo ""
    echo "Workbench + Positron Installation"
    echo "---------------------------------"
    if [ "$ALREADY_INSTALLED" = "true" ]; then
        echo "1) Update to latest versions"
        echo "2) Specific versions"
        echo "3) Skip to shell           [recommended - already installed]"
        DEFAULT_CHOICE=3
    else
        echo "1) Latest versions         [recommended]"
        echo "2) Specific versions"
        echo "3) Skip to shell"
        DEFAULT_CHOICE=1
    fi
    echo ""
    read -p "Enter your choice [1-3, default = $DEFAULT_CHOICE]: " choice

    case ${choice:-$DEFAULT_CHOICE} in
        1)
            if [ "$ALREADY_INSTALLED" = "true" ]; then
                echo "Updating to latest versions..."
            else
                echo "Installing latest versions..."
            fi
            ;;
        2)
            echo ""
            echo "Enter specific versions (or press Enter for defaults):"
            read -p "Workbench URL [press Enter for latest]: " user_wb_url
            read -p "Positron tag (e.g., 2025.10.0-88) [press Enter for latest]: " user_positron_tag

            if [ -n "$user_wb_url" ]; then
                export WB_URL="$user_wb_url"
            fi
            if [ -n "$user_positron_tag" ]; then
                export POSITRON_TAG="$user_positron_tag"
            fi
            ;;
        3)
            echo "Skipping installation. Going to shell..."
            exec /bin/bash
            ;;
        *)
            echo "Invalid choice. Using latest versions..."
            ;;
    esac
    echo ""
fi

# ensure_connect_token is defined in ensure-connect-token.sh (copied alongside
# this script into /tmp). Sourcing it here keeps the Workbench flow and the
# standalone connect-local bootstrap using the exact same logic.
source "$(dirname "${BASH_SOURCE[0]}")/ensure-connect-token.sh"
# workbench-local-lib.sh is copied in alongside us too. It owns every per-OS
# fact (package format, feed keys, the arm64 URL rewrites), so the daily/stable
# URL resolution here is the same code the host-side picker runs.
source "$(dirname "${BASH_SOURCE[0]}")/workbench-local-lib.sh"

# Every zypper call goes through this, and the PATH override is the whole point.
#
# The openSUSE image puts /opt/conda/bin first on PATH (its Dockerfile needs
# conda's python on PATH for the interpreter tests). zypper shells out to
# `repo2solv` *by name* to build its metadata cache, and conda ships its own
# libsolv whose repo2solv is compiled without rpm-md support -- so conda's is the
# one zypper finds, and every `zypper refresh` fails with:
#
#   repo2solv ... rpmmd repo type is not supported
#   Skipping repository '...' because of the above error.
#
# which reads like a broken mirror rather than a shadowed binary. zypper then has
# no package names at all, so every install afterwards fails with the equally
# misleading "'jq' not found in package names". Putting the system bin
# directories first is the entire fix; verified against this image.
wb_zypper() {
    sudo env PATH="/usr/sbin:/usr/bin:/sbin:/bin" zypper --non-interactive "$@"
}

# --- Service management: supervisord ------------------------------------------
#
# rserver and the session launcher run under supervisord, the way Posit's own
# Workbench container images run them: both rstudio/rstudio-docker-products and
# its successor posit-dev/images-workbench run `rserver --server-daemonize 0`
# and the launcher binary as supervisord programs. It replaced the packaged
# init scripts, which do not work in a container without systemd. EL9's status
# check uses `pidof -c` and SUSE's uses `checkproc`, and neither can see rserver
# here, so `stop` was a silent no-op and `restart` started a SECOND rserver that
# wedged on nginx "Address already in use"; EL9's launcher script never started
# anything at all. supervisord tracks its children by pid, so start, stop and
# status mean what they say on every OS, and a crashed rserver comes back on
# its own instead of failing every test after it.
#
# One complete config at /etc/supervisord.conf on every OS, rather than a
# drop-in under each distro's include dir (Ubuntu /etc/supervisor/conf.d,
# Rocky /etc/supervisord.d/*.ini, openSUSE /etc/supervisord.d/*.conf). That
# path is first in supervisorctl's default search order on all three, so a bare
# `sudo supervisorctl <verb>` works from the CI action, the tests and a shell
# without anyone having to know where the config lives. The socket and pidfile
# names are ours rather than the defaults so the Ubuntu package's own instance
# (its postinst starts one on the distro config) can never be mistaken for, or
# stop, this one.
SUPERVISOR_CONF=/etc/supervisord.conf
SUPERVISOR_SOCKET=/var/run/supervisor-workbench.sock
LAUNCHER_SOCKET=/var/run/rstudio-server/rserver-launcher.socket
RSERVER_WRAPPER=/usr/local/bin/rserver-foreground

# True if our supervisord is up and answering on its socket. Judged by the
# output (a pid) rather than the exit status: older supervisorctl builds exit 0
# on a refused connection.
supervisor_running() {
    sudo supervisorctl -c "${SUPERVISOR_CONF}" pid 2>/dev/null | grep -qE '^[0-9]+$'
}

# Signal a process, poll for it to exit, escalate to KILL. The arguments are
# the pgrep/pkill selector. A settled rserver exits on TERM in about a second,
# but one left wedged by a bad restart has been observed surviving 30s of TERM.
stop_process() {
    local label="$1"; shift
    local i
    pgrep "$@" >/dev/null 2>&1 || return 0
    echo "Stopping ${label}..."
    sudo pkill "$@" 2>/dev/null || true
    for i in $(seq 1 15); do
        pgrep "$@" >/dev/null 2>&1 || return 0
        sleep 1
    done
    echo "${label} did not exit on TERM - sending KILL..."
    sudo pkill -KILL "$@" 2>/dev/null || true
    for i in $(seq 1 5); do
        pgrep "$@" >/dev/null 2>&1 || return 0
        sleep 1
    done
    log_error "${label} still running after KILL"
    return 1
}

# Stop every Workbench process, however it was started, and verify it exited.
# Three sources to cover: our supervisord (a --reinstall over a running stack),
# the daemons the Ubuntu .deb's postinst starts through its init scripts, and
# anything either left orphaned. The init scripts' exit status is worthless
# here (see above), so after asking them, verify by signal.
#
# Both selectors match on the full binary path with `-f`, which for rserver
# also catches its rserver-http (nginx front end) and rserver-monitor children
# -- an orphaned rserver-http keeps :8787 and answers 502 while the next rserver
# fails to bind, forever. (`-x rserver` would miss them, and `-x` cannot match
# the launcher at all: comm truncates it to "rstudio-launche".) The leading [/]
# keeps the pattern from matching a shell whose own command line quotes it.
stop_workbench() {
    if supervisor_running; then
        sudo supervisorctl -c "${SUPERVISOR_CONF}" stop all >/dev/null 2>&1 || true
    fi
    if [ -x /etc/init.d/rstudio-server ]; then
        sudo /etc/init.d/rstudio-server stop >/dev/null 2>&1 || true
    fi
    if [ -x /etc/init.d/rstudio-launcher ]; then
        sudo /etc/init.d/rstudio-launcher stop >/dev/null 2>&1 || true
    fi
    stop_process rserver -f '[/]usr/lib/rstudio-server/bin/rserver'
    stop_process rstudio-launcher -f '[/]usr/lib/rstudio-server/bin/rstudio-launcher'
}

# Create the runtime directory the launcher binds its socket in, owned by the
# user the launcher runs as.
#
# rserver creates /var/run/rstudio-server itself at startup and gives it to the
# server-user -- but the LAUNCHER starts first, because rserver shuts itself
# down if the launcher socket is missing. The launcher drops privileges to that
# same server-user before binding, so on a fresh container it finds a
# root-owned (or absent) directory and dies immediately:
#
#   ERROR system error 13 (Permission denied)
#     [stream: /var/run/rstudio-server/rserver-launcher.socket]
#
# and then rserver has no socket to connect to, so :8787 never comes up at all.
# Nothing else creates this directory in a container: the packages ship no
# tmpfiles.d config, and neither the systemd units nor the SysV scripts make it.
#
# Mode 1777 and the ownership are what a successful rserver start produces, so
# this is not a loosening; it is doing early what rserver would have done later.
# Reads server-user from launcher.conf rather than assuming, since it has to
# match what rserver uses.
prepare_runtime_dir() {
    local server_user
    server_user="$(awk -F= '/^server-user=/{print $2}' /etc/rstudio/launcher.conf 2>/dev/null | tr -d '[:space:]')"
    server_user="${server_user:-rstudio-server}"
    if ! sudo install -d -m 1777 -o "${server_user}" -g "${server_user}" /var/run/rstudio-server; then
        log_error "Failed to prepare /var/run/rstudio-server for ${server_user}"
    fi
}

# Write the supervisord config and the rserver wrapper it runs. Idempotent, so
# a --reinstall simply rewrites them.
write_supervisor_config() {
    local launcher_home
    # Without a HOME the launcher warns that it is unset and that plugins may
    # inherit an incorrect one. Use the rstudio-server account's own home,
    # creating it if the package did not.
    launcher_home="$(getent passwd rstudio-server | cut -d: -f6)"
    launcher_home="${launcher_home:-/home/rstudio-server}"
    sudo mkdir -p "${launcher_home}" /var/log/supervisor
    sudo chown rstudio-server:rstudio-server "${launcher_home}"

    # rserver's LauncherClient::initialize() fails with ENOENT and rserver shuts
    # itself down if the launcher socket does not exist yet, and supervisord
    # starts programs in priority order without waiting for them to be ready.
    # So rserver runs through this wrapper, which waits for the socket first.
    # If the launcher never comes up the wrapper falls through, rserver exits,
    # and supervisord's autorestart keeps retrying -- visible as BACKOFF in
    # `supervisorctl status` rather than as a silent absence.
    sudo tee "${RSERVER_WRAPPER}" >/dev/null <<EOF
#!/bin/bash
# Written by install-workbench.sh. Waits for the session launcher's socket,
# then runs rserver in the foreground for supervisord.
for _ in \$(seq 1 90); do
    [ -S ${LAUNCHER_SOCKET} ] && break
    sleep 1
done
exec /usr/lib/rstudio-server/bin/rserver --server-daemonize 0
EOF
    sudo chmod 755 "${RSERVER_WRAPPER}"

    # autorestart=true on both, unlike Posit's images, which use false plus an
    # event listener that takes the whole container down when a program exits.
    # That is right under Kubernetes and wrong here, where a test run should
    # survive an rserver crash.
    #
    # stopasgroup/killasgroup on rstudio-server so rserver-http and
    # rserver-monitor go with rserver (see stop_workbench for why an orphaned
    # rserver-http matters). Not on the launcher: sessions are its children,
    # and a launcher restart should not also be a session kill. stopwaitsecs=30
    # because a wedged rserver has survived 30s of TERM before; supervisord
    # escalates to KILL for us after that.
    sudo tee "${SUPERVISOR_CONF}" >/dev/null <<EOF
; Written by install-workbench.sh -- runs Posit Workbench for the e2e stack.
[unix_http_server]
file=${SUPERVISOR_SOCKET}
chmod=0700

[supervisord]
user=root
logfile=/var/log/supervisor/supervisord.log
pidfile=/var/run/supervisor-workbench.pid
childlogdir=/var/log/supervisor

[rpcinterface:supervisor]
supervisor.rpcinterface_factory = supervisor.rpcinterface:make_main_rpcinterface

[supervisorctl]
serverurl=unix://${SUPERVISOR_SOCKET}

; The launcher does not daemonize, so it runs as-is. It drops privileges to
; server-user itself (launcher.local.conf sets unprivileged=1).
[program:rstudio-launcher]
command=/usr/lib/rstudio-server/bin/rstudio-launcher
priority=10
autorestart=true
startsecs=3
stopwaitsecs=30
environment=HOME="${launcher_home}"
redirect_stderr=true
stdout_logfile=/var/log/supervisor/rstudio-launcher.log
stdout_logfile_maxbytes=20MB
stdout_logfile_backups=2

[program:rstudio-server]
command=${RSERVER_WRAPPER}
priority=20
autorestart=true
startsecs=5
startretries=20
stopasgroup=true
killasgroup=true
stopwaitsecs=30
redirect_stderr=true
stdout_logfile=/var/log/supervisor/rstudio-server.log
stdout_logfile_maxbytes=20MB
stdout_logfile_backups=2
EOF
}

# Everything worth knowing when :8787 does not answer. The HTTP code is the
# discriminator worth having: 502 means an orphaned rserver-http is still
# holding the port with no rserver behind it, 000 means nothing is listening at
# all, and those point at different bugs.
dump_workbench_state() {
    echo "--- supervisorctl status ---"
    sudo supervisorctl -c "${SUPERVISOR_CONF}" status 2>&1 || true
    echo "--- curl (code 000 = nothing listening) ---"
    curl -s -o /dev/null -w "http_code=%{http_code}\n" --max-time 5 http://localhost:8787 || true
    echo "--- launcher socket ---"
    ls -la "${LAUNCHER_SOCKET}" 2>&1 || true
    # Match on args, not comm: openSUSE's supervisord runs as a plain python3
    # script, so its comm is "python3" and a comm match would hide it.
    echo "--- processes ---"
    ps -eo pid,ppid,etime,args | grep -E "rserver|rstudio|supervisord" | grep -v grep || echo "(none)"
    echo "--- supervisor logs (tail) ---"
    sudo tail -n 40 /var/log/supervisor/*.log 2>/dev/null || echo "(absent)"
    echo "--- rserver.log (tail) ---"
    sudo tail -n 40 /var/log/rstudio/rstudio-server/rserver.log 2>/dev/null || echo "(absent)"
    echo "--- launcher logs (tail) ---"
    sudo tail -n 30 /var/log/rstudio/launcher/* 2>/dev/null || echo "(absent)"
}

# Bring Workbench up under supervisord and wait for :8787 to answer.
#
# Fatal on failure, not accumulated: everything after this point is guaranteed
# to fail, and a bare ":8787 never answered" from a later step, once the
# container is gone, is close to undiagnosable. Dump what we know first.
start_workbench() {
    local i
    prepare_runtime_dir
    write_supervisor_config
    if supervisor_running; then
        # Already up from an earlier install on this container (--reinstall):
        # pick up the rewritten config and start the programs under it.
        sudo supervisorctl -c "${SUPERVISOR_CONF}" reread >/dev/null 2>&1 || true
        sudo supervisorctl -c "${SUPERVISOR_CONF}" update >/dev/null 2>&1 || true
        sudo supervisorctl -c "${SUPERVISOR_CONF}" start all || true
    else
        # A stale socket or pidfile left by a stopped container is fine: a
        # fresh supervisord unlinks and rewrites both.
        if ! sudo supervisord -c "${SUPERVISOR_CONF}"; then
            log_error "supervisord failed to start"
        fi
    fi
    # Generous cap because this returns as soon as :8787 answers: several
    # seconds natively, longer in an emulated container (openSUSE on Apple
    # Silicon, which has no arm64 Workbench package).
    for i in $(seq 1 120); do
        curl -s -o /dev/null http://localhost:8787 && return 0
        sleep 1
    done
    log_error "Workbench is not serving on :8787"
    dump_workbench_state
    echo ""
    echo "Aborting: Workbench did not come up under supervisord."
    exit 1
}

# Initial parameter setup - auto-detect architecture if not set
if [ -z "${ARCH_SUFFIX:-}" ]; then
  case "$(uname -m)" in
    aarch64|arm64) ARCH_SUFFIX="arm64" ;;
    x86_64|amd64)  ARCH_SUFFIX="amd64" ;;
    *)             ARCH_SUFFIX="arm64" ;;
  esac
fi
POSITRON_TAG=${POSITRON_TAG:-""}  # Empty default will get the latest release
GITHUB_TOKEN=${GITHUB_TOKEN:-"myToken"}
# Host OS of this container: ubuntu24 (apt/.deb), rocky9 (dnf/.rpm) or
# opensuse15 (zypper/.rpm). Same vocabulary the --os flag and the compose image
# use -- see workbench-local-lib.sh.
WB_OS=${WB_OS:-"ubuntu24"}
if ! wb_os_valid "${WB_OS}"; then
    exit 1
fi
WB_PKG_EXT="$(wb_os_pkg_ext "${WB_OS}")"
# The OS-specific steps below branch on the *family* (debian|redhat|suse), not
# the OS. Both rpm families need the same handling in most places and differ in
# only a few, so a family branch keeps each step to the distinctions that are
# real.
WB_FAMILY="$(wb_os_family "${WB_OS}")"

# User configuration with defaults that can be overridden by environment variables
Q_USER=${Q_USER:-"user1"}
Q_UID=${Q_UID:-1100}
Q_GID=${Q_GID:-1100}
Q_GROUP=${Q_GROUP:-"user1g"}
WB_PASSWORD=${WB_PASSWORD:-"testpassword"}

# Install required packages early so we have jq for URL fetching. supervisor
# runs Workbench (see start_workbench); it is installed here, in the flow, rather
# than baked into the images, because those images also serve the desktop e2e
# lanes, which have no use for it.
echo "Installing required packages (${WB_OS})..."
case "${WB_FAMILY}" in
    redhat)
        # supervisor comes from EPEL, which the rocky_9 image already enables.
        if ! sudo dnf install -y acl jq curl supervisor; then
            log_error "Failed to install required packages (acl, jq, curl, supervisor)"
        fi
        ;;
    suse)
        # The image ships neither acl (setfacl, needed below) nor jq (needed by
        # the URL resolution above), so these are real installs here rather than
        # the no-op reinstalls the other two OSes get. supervisor is in the main
        # Leap repository.
        if ! wb_zypper --gpg-auto-import-keys refresh; then
            log_error "Failed to refresh zypper repositories"
        fi
        if ! wb_zypper install acl jq curl supervisor; then
            log_error "Failed to install required packages (acl, jq, curl, supervisor)"
        fi
        ;;
    *)
        if ! sudo apt-get update; then
            log_error "Failed to update package lists"
        fi
        if ! sudo add-apt-repository -y universe; then
            log_error "Failed to add universe repository"
        fi
        if ! sudo apt-get update; then
            log_error "Failed to update package lists after adding universe"
        fi
        if ! sudo apt-get install -y acl jq curl supervisor; then
            log_error "Failed to install required packages (acl, jq, curl, supervisor)"
        fi
        # The .deb's postinst starts a supervisord on the distro config
        # (/etc/supervisor/supervisord.conf, nothing in its conf.d). We run our
        # own from /etc/supervisord.conf instead (see start_workbench), so stop
        # that instance rather than leave two supervisords in the container. Its
        # init script stops by its own pidfile, so this cannot touch ours on a
        # --reinstall.
        sudo service supervisor stop >/dev/null 2>&1 || true
        ;;
esac

# Now we can fetch the WB_URL if it wasn't provided
if [ -z "${WB_URL}" ]; then
    if [ "$CI_STABLE_MODE" = true ]; then
        echo "CI Stable Mode: Fetching latest released Workbench URL for ${WB_OS}/${ARCH_SUFFIX}..."
        # Get the directory where this script is located
        SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
        WB_URL=$("${SCRIPT_DIR}/get-latest-wb-url.sh" "${WB_OS}" "${ARCH_SUFFIX}")
        if [ $? -ne 0 ] || [ -z "${WB_URL}" ]; then
            log_error "Failed to fetch released Workbench URL from get-latest-wb-url.sh"
        fi
        echo "Using released Workbench URL: ${WB_URL}"
    else
        echo "No WB_URL provided, fetching latest daily Workbench URL for ${WB_OS}/${ARCH_SUFFIX}..."
        WB_URL=$(wb_resolve_daily_url "${WB_OS}" "${ARCH_SUFFIX}")
        if [ $? -ne 0 ] || [ -z "${WB_URL}" ]; then
            log_error "Failed to resolve the latest daily Workbench URL for ${WB_OS}/${ARCH_SUFFIX}"
        fi
        echo "Using Workbench URL: ${WB_URL}"
    fi
else
    echo "Using provided Workbench URL: ${WB_URL}"
fi

# Log the configuration being used (but don't show the password)
echo "Using configuration:"
echo "  WB_URL: ${WB_URL}"
if [ -n "${POSITRON_TAG}" ]; then
    echo "  POSITRON_TAG: ${POSITRON_TAG}"
else
    echo "  POSITRON_TAG: [LATEST]"
fi
echo "  ARCH_SUFFIX: ${ARCH_SUFFIX}"
echo "  WB_OS: ${WB_OS}"
echo "  Q_USER: ${Q_USER}"
echo "  Q_UID: ${Q_UID}"
echo "  Q_GID: ${Q_GID}"
echo "  Q_GROUP: ${Q_GROUP}"
echo "  WB_PASSWORD: [HIDDEN]"
if [ -n "${CREDENTIALS}" ]; then
    echo "  CREDENTIALS: ${CREDENTIALS}"
else
    echo "  CREDENTIALS: [none]"
fi

# Create the user (skip if already exists)
echo "Creating user ${Q_USER}..."
if ! getent group ${Q_GROUP} > /dev/null 2>&1; then
    sudo groupadd -g ${Q_GID} ${Q_GROUP}
else
    echo "  Group ${Q_GROUP} already exists, skipping..."
fi
if ! id -u ${Q_USER} > /dev/null 2>&1; then
    sudo useradd --create-home --shell /bin/bash --home-dir /home/${Q_USER} -u ${Q_UID} -g ${Q_GROUP} ${Q_USER}
else
    echo "  User ${Q_USER} already exists, skipping..."
fi
echo "${Q_USER}":"${WB_PASSWORD}" | sudo chpasswd

echo "Configuring ~/.Renviron for ${Q_USER}..."
sudo mkdir -p "/home/${Q_USER}"
sudo tee "/home/${Q_USER}/.Renviron" >/dev/null <<EOF
R_LIBS_SITE=/usr/local/lib/R/site-library
R_LIBS_USER=/usr/local/lib/R/site-library
EOF
sudo chown "${Q_USER}:${Q_GROUP}" "/home/${Q_USER}/.Renviron"

# Configure RStudio
echo "Configuring RStudio..."
sudo mkdir -p /etc/rstudio
echo "unprivileged=1" | sudo tee /etc/rstudio/launcher.local.conf > /dev/null

# Download Workbench
echo "Downloading Workbench..."
if ! curl -fL ${WB_URL} --output "workbench.${WB_PKG_EXT}"; then
    log_error "Failed to download Workbench from ${WB_URL}"
fi

# Install Workbench. Stop anything already running first: on a --reinstall the
# package's prerm/postinst would otherwise run its init scripts against the
# supervised processes, which those scripts cannot see, and start a duplicate.
echo "Installing Workbench..."
stop_workbench
# A custom build swap moves the bundled Positron aside. Put it back first, so the
# package manager finds its own files where it installed them. Same path as the
# CI action and workbench-local.sh.
SWAPPED_OUT=/usr/lib/rstudio-server/bin/positron-server-bundled.swapped-out
if [ -d "$SWAPPED_OUT" ] && [ ! -d /usr/lib/rstudio-server/bin/positron-server/bundled ]; then
    sudo mv "$SWAPPED_OUT" /usr/lib/rstudio-server/bin/positron-server/bundled
fi
sudo rm -rf "$SWAPPED_OUT"
case "${WB_FAMILY}" in
    redhat)
        if ! sudo dnf install -y "./workbench.${WB_PKG_EXT}"; then
            log_error "Failed to install Workbench package"
        fi
        ;;
    suse)
        # --allow-unsigned-rpm because the downloaded package carries no key this
        # container trusts, and --no-gpg-checks so resolving its dependencies out
        # of the image's repos does not stop on the same question. `zypper
        # install <path>`, not `rpm -i`, so those dependencies get pulled rather
        # than reported as unmet.
        if ! wb_zypper --no-gpg-checks install --allow-unsigned-rpm "./workbench.${WB_PKG_EXT}"; then
            log_error "Failed to install Workbench package"
        fi
        ;;
    *)
        if ! sudo apt install -y "./workbench.${WB_PKG_EXT}"; then
            log_error "Failed to install Workbench package"
        fi
        ;;
esac

if [ "${WB_FAMILY}" != "debian" ]; then
    # Give PAM sessions a PATH that includes /usr/local/bin.
    #
    # rserver launches sessions through PAM, which builds a fresh environment
    # rather than inheriting the container's -- so the image's `ENV PATH` never
    # reaches a session, and putting a directory on PATH in the Dockerfile does
    # not help. `pam_env` (/etc/pam.d/system-auth on EL9, /etc/pam.d/common-session
    # on openSUSE) reads /etc/environment for that PATH; Debian/Ubuntu ship a
    # populated one and neither rpm distro does. The result on Rocky was a
    # session PATH without
    # /usr/local/bin, which is where the image installs quarto -- so Posit
    # Publisher's `quarto inspect` (spawned by name) failed, it fell back to a
    # hardcoded version with no engines, and Connect then declined to provision R
    # for the render and died with "Failed to spawn 'Rscript'".
    #
    # Only written when PATH is absent, so a future image that sets its own is
    # left alone.
    if ! sudo grep -q '^PATH=' /etc/environment 2>/dev/null; then
        printf 'PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"\n' \
            | sudo tee -a /etc/environment > /dev/null
        sudo chmod 644 /etc/environment
    fi
fi

# Copy and configure Workbench license if present
if [ -f "/tmp/workbench.lic" ]; then
    echo "Configuring Workbench license..."
    sudo mkdir -p /var/lib/rstudio-server
    sudo cp /tmp/workbench.lic /var/lib/rstudio-server/workbench.lic
    # By name, not 999:999 -- that uid is Ubuntu's; the rpm picks a different one
    # (995 on Rocky 9), so the numeric form silently mis-owned the license there.
    sudo chown rstudio-server:rstudio-server /var/lib/rstudio-server/workbench.lic
    sudo chmod 0600 /var/lib/rstudio-server/workbench.lic
    echo "Workbench license configured"
else
    echo "No Workbench license file found at /tmp/workbench.lic - skipping license configuration"
fi

# Set access permissions
echo "Setting access permissions..."
sudo setfacl -m u:${Q_USER}:x /root
sudo setfacl -R -m u:${Q_USER}:rx /root/.venv /root/.pyenv
sudo setfacl -R -m d:u:${Q_USER}:rx /root/.venv /root/.pyenv

# Update positron-server. The Ubuntu .deb's postinst has just started rserver
# and the launcher through its init scripts; stop them (and verify) before
# touching the install they are serving. supervisord takes over in
# start_workbench below.
echo "Updating positron-server..."
stop_workbench

cd /usr/lib/rstudio-server/bin/

# Check if positron-server/bundled exists
if [ -d "positron-server/bundled" ]; then
    echo "Found positron-server/bundled directory - extracting to positron-server/new..."

    # Remove existing new directory if it exists
    if [ -d "positron-server/new" ]; then
        echo "Removing existing positron-server/new directory..."
        sudo rm -rf positron-server/new
    fi

    # Create the new directory
    if ! sudo mkdir -p positron-server/new; then
        log_error "Failed to create positron-server/new directory"
    fi

    cd positron-server/new
else
    echo "No bundled directory found - using legacy extraction method..."

    # Clean up any existing backup and move current version
    if [ -d "positron-server-old" ]; then
        echo "Removing existing positron-server-old backup..."
        sudo rm -rf positron-server-old
    fi

    if [ -d "positron-server" ]; then
        if ! sudo mv positron-server positron-server-old; then
            log_error "Failed to backup existing positron-server"
        fi
    fi

    if ! sudo mkdir -p positron-server; then
        log_error "Failed to create new positron-server directory"
    fi

    cd positron-server
fi

# Run download script
if [ -n "${POSITRON_TAG}" ]; then
    echo "Running download script with TAG=${POSITRON_TAG}, ARCH_SUFFIX=${ARCH_SUFFIX}, GITHUB_TOKEN=***..."
else
    echo "Running download script with latest Positron release, ARCH_SUFFIX=${ARCH_SUFFIX}, GITHUB_TOKEN=***..."
fi
if ! TAG=${POSITRON_TAG} ARCH_SUFFIX=${ARCH_SUFFIX} GITHUB_TOKEN=${GITHUB_TOKEN} /tmp/positronDownload.sh; then
    log_error "Failed to download/install Positron"
fi

# Configure data sources (one credential type: databricks, snowflake, azure, or aws)
CREDENTIALS_OK=false
if [ -n "${CREDENTIALS}" ]; then
    echo "Configuring data source: ${CREDENTIALS}..."
    # Clear any marker from a previous run before attempting this one, so a
    # failed attempt here can never leave behind a stale success marker.
    rm -f /var/lib/wb-local-credentials 2>/dev/null || true
    if [ -f "/tmp/configure-datasources.sh" ]; then
        if /tmp/configure-datasources.sh "${CREDENTIALS}"; then
            CREDENTIALS_OK=true
            # Record success so a later 'npm run pwb -- status' can show it too.
            printf '%s\n' "${CREDENTIALS}" > /var/lib/wb-local-credentials 2>/dev/null || true
        else
            log_error "Failed to configure data source: ${CREDENTIALS}"
        fi
    else
        echo "Skipping data source configuration (configure-datasources.sh not found)"
    fi
else
    echo "No --credentials specified - skipping data source configuration"
fi

# Start the launcher and rserver under supervisord
echo "Starting Workbench..."
start_workbench

# Ensure (fetch once) + export CONNECT_TOKEN for subsequent steps/tests
ensure_connect_token || true

# Setup environment modules. The Ubuntu and Rocky images bake the package in, so
# there this is a no-op reinstall (and a safety net for an image that predates
# it). The openSUSE image does not ship it, so there it is a real install --
# worth adding to that image's package list eventually, but it costs seconds and
# keeping it here means the lane does not wait on an image rebuild.
echo "Setting up environment modules..."
case "${WB_FAMILY}" in
    redhat)
        if ! sudo dnf install -y environment-modules; then
            log_error "Failed to install environment-modules"
        fi
        ;;
    suse)
        # openSUSE names the same project's package "Modules", not
        # "environment-modules". It drops the same /etc/profile.d/modules.sh the
        # other two do, which is what the profile.d snippet below sources.
        if ! wb_zypper install Modules; then
            log_error "Failed to install Modules (environment-modules)"
        fi
        ;;
    *)
        if ! sudo apt install -y environment-modules; then
            log_error "Failed to install environment-modules"
        fi
        ;;
esac
# The session user (not root) resolves these modulefiles, so the tree has to be
# world-readable. State the modes rather than inheriting the ambient umask: a
# sourced helper leaking `umask 077` once made these 0700/0600, which hid both
# module environments from the session and failed the @:environment-modules
# tests while the install still reported success.
if ! sudo install -d -m 755 /opt/modules/modulefiles/R; then
    log_error "Failed to create /opt/modules/modulefiles/R directory"
fi
printf '#%%Module1.0\nset root /root/scratch/R-4.4.1\nprepend-path PATH $root/bin\nprepend-path MANPATH $root/share/man\nsetenv R_HOME $root/lib/R\n' | sudo tee /opt/modules/modulefiles/R/4.4.1 > /dev/null
sudo chmod 644 /opt/modules/modulefiles/R/4.4.1
if ! sudo install -d -m 755 /opt/modules/modulefiles/python; then
    log_error "Failed to create /opt/modules/modulefiles/python directory"
fi
printf '#%%Module1.0\nset root /root/scratch/python-env\nprepend-path PATH $root/bin\n' | sudo tee /opt/modules/modulefiles/python/3.12.10 > /dev/null
sudo chmod 644 /opt/modules/modulefiles/python/3.12.10
# Put the module setup on /etc/profile.d rather than in a user dotfile. This
# used to append to ~/.profile, which is a Debian-ism: bash reads ~/.profile only
# when ~/.bash_profile and ~/.bash_login are both absent, and EL9's /etc/skel
# ships a ~/.bash_profile. So on Rocky the appends were never read, MODULEPATH
# never gained /opt/modules/modulefiles, and both @:environment-modules tests
# failed with an empty module picker. A profile.d drop-in is read by login shells
# on both OSes and needs no per-user ownership fixing.
printf 'source /etc/profile.d/modules.sh\nmodule use /opt/modules/modulefiles\n' \
    | sudo tee /etc/profile.d/positron-modules.sh > /dev/null
sudo chmod 644 /etc/profile.d/positron-modules.sh

# Also cover interactive non-login shells, which read ~/.bashrc and not
# profile.d. Idempotent: --reinstall re-runs this, and the @:environment-modules
# test appends the same two lines itself if they are missing.
if ! sudo grep -q 'module use /opt/modules/modulefiles' /home/${Q_USER}/.bashrc 2>/dev/null; then
    printf 'source /etc/profile.d/modules.sh\nmodule use /opt/modules/modulefiles\n' \
        | sudo tee -a /home/${Q_USER}/.bashrc > /dev/null
fi
sudo chown ${Q_USER}:${Q_GROUP} /home/${Q_USER}/.bashrc
sudo chmod 644 /home/${Q_USER}/.bashrc

# Log completion and versions
echo ""
echo "Installation complete 🎉"

# Extract Workbench version - just get the first word from "2025.11.0-daily+151.pro2 Workbench..."
WB_VERSION=$(sudo rstudio-server version 2>/dev/null | head -1 | awk '{print $1}')

# Extract Positron version and build number, combine them
# Check if we extracted to the 'new' directory (when bundled exists) or directly to positron-server
if [ -d "/usr/lib/rstudio-server/bin/positron-server/new" ]; then
    POSITRON_DIR="/usr/lib/rstudio-server/bin/positron-server/new"
else
    POSITRON_DIR="/usr/lib/rstudio-server/bin/positron-server"
fi

POSITRON_VERSION=$(cd "${POSITRON_DIR}" && grep '"positronVersion"' product.json 2>/dev/null | sed 's/.*"positronVersion": *"\([^"]*\)".*/\1/' || echo "Unknown")
POSITRON_BUILD=$(cd "${POSITRON_DIR}" && grep '"positronBuildNumber"' product.json 2>/dev/null | sed 's/.*"positronBuildNumber": *"\([^"]*\)".*/\1/' || echo "")
POSITRON_FULL_VERSION="${POSITRON_VERSION}-${POSITRON_BUILD}"

echo "Positron version:    ${POSITRON_FULL_VERSION}"
echo "Workbench version:   ${WB_VERSION}"
if [ "${CREDENTIALS_OK}" = true ]; then
    echo "Credentials:         ${CREDENTIALS}"
fi
echo "Workbench URL:       http://localhost:8787"

# Report any errors that occurred
if [ ${#ERRORS[@]} -gt 0 ]; then
    echo ""
    echo "⚠️  WARNING: ${#ERRORS[@]} error(s) occurred during installation:"
    for error in "${ERRORS[@]}"; do
        echo "   • $error"
    done
    echo ""
    echo "Installation may not be fully functional. Check logs above for details."
fi
echo ""
