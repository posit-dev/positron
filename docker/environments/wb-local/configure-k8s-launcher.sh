#!/bin/bash
# Runs in the test container. Points Workbench at a Kubernetes cluster, so each
# session starts as a pod. Idempotent. Option names are from the Workbench admin
# guide (Job Launcher, Kubernetes plugin).
#
# Required environment:
#   K8S_API_URL          API server URL that this container can reach
#   K8S_AUTH_TOKEN       token of the launcher service account
#   K8S_CA_CERT          CA certificate of the cluster, Base64-encoded PEM
#   K8S_NAMESPACE        namespace for the session pods
#   K8S_SESSION_IMAGE    image of the session pods
#   K8S_CALLBACK_ADDRESS URL of Workbench that a pod can reach
set -euo pipefail

for v in K8S_API_URL K8S_AUTH_TOKEN K8S_CA_CERT K8S_NAMESPACE K8S_SESSION_IMAGE K8S_CALLBACK_ADDRESS; do
    [ -n "${!v:-}" ] || { echo "configure-k8s-launcher.sh: ${v} is not set" >&2; exit 1; }
done

CONF=/etc/rstudio

# rserver stops on a duplicate option, so replace the line when it exists.
set_option() {
    local file="$1" key="$2" value="$3"
    if grep -qE "^${key}=" "$file" 2>/dev/null; then
        sudo sed -i "s|^${key}=.*|${key}=${value}|" "$file"
    else
        printf '%s=%s\n' "$key" "$value" | sudo tee -a "$file" >/dev/null
    fi
}

conf_state() { { sudo cat "${CONF}"/launcher*.conf "${CONF}/launcher-mounts" "${CONF}/rserver.conf" "${CONF}/positron.conf" 2>/dev/null || true; } | cksum; }
before="$(conf_state)"

if ! grep -q '^name=Kubernetes$' "${CONF}/launcher.conf"; then
    printf '\n[cluster]\nname=Kubernetes\ntype=Kubernetes\n' | sudo tee -a "${CONF}/launcher.conf" >/dev/null
fi
# The launcher cannot set up cgroups in a container without systemd.
sudo sed -i 's|^enable-cgroups=.*|enable-cgroups=0|' "${CONF}/launcher.conf"

sudo tee "${CONF}/launcher.kubernetes.conf" >/dev/null <<EOF
api-url=${K8S_API_URL}
auth-token=${K8S_AUTH_TOKEN}
certificate-authority=${K8S_CA_CERT}
kubernetes-namespace=${K8S_NAMESPACE}
EOF
sudo chown root:rstudio-server "${CONF}/launcher.kubernetes.conf"
sudo chmod 640 "${CONF}/launcher.kubernetes.conf"

# Positron needs more than 2.5 GB for each session.
sudo tee "${CONF}/launcher.kubernetes.profiles.conf" >/dev/null <<EOF
[*]
default-container-image=${K8S_SESSION_IMAGE}
container-images=${K8S_SESSION_IMAGE}
allow-unknown-images=1
default-cpus=2
default-cpus-request=0.25
default-mem-mb=4096
default-mem-mb-request=512
max-cpus=4
max-mem-mb=8192
EOF

# The cluster node has the same two volumes as this container at the same paths.
sudo tee "${CONF}/launcher-mounts" >/dev/null <<EOF
Cluster: Kubernetes
MountType: Host
Path: /home
MountPath: /home
ReadOnly: false

Cluster: Kubernetes
MountType: Host
Path: /usr/lib/rstudio-server
MountPath: /usr/lib/rstudio-server
ReadOnly: true
EOF

set_option "${CONF}/rserver.conf" launcher-default-cluster Kubernetes
set_option "${CONF}/rserver.conf" launcher-sessions-callback-address "${K8S_CALLBACK_ADDRESS}"
set_option "${CONF}/rserver.conf" launcher-sessions-container-image "${K8S_SESSION_IMAGE}"
# The pod gets the session components from the mount above, not from an init
# container: no init image is published for some Workbench daily builds.
set_option "${CONF}/rserver.conf" launcher-sessions-auto-update 0
set_option "${CONF}/rserver.conf" launcher-positron-init-container-enabled 0
set_option "${CONF}/rserver.conf" session-use-file-storage 0

set_option "${CONF}/positron.conf" default-session-cluster Kubernetes
set_option "${CONF}/positron.conf" default-session-container-image "${K8S_SESSION_IMAGE}"

printf 'k8s\n' | sudo tee /var/lib/wb-local-launcher >/dev/null

# A restart of the launcher ends no session pod, but do it only for a change.
[ "$(conf_state)" = "$before" ] && exit 0

sudo supervisorctl restart rstudio-launcher rstudio-server >/dev/null
for _ in $(seq 1 60); do
    if curl -s -o /dev/null http://localhost:8787; then
        echo "Workbench uses the Kubernetes launcher (namespace ${K8S_NAMESPACE})."
        exit 0
    fi
    sleep 1
done
echo "Workbench did not come back after the launcher change." >&2
sudo tail -n 30 /var/log/supervisor/rstudio-launcher.log /var/log/rstudio/launcher/*.log 2>/dev/null >&2 || true
exit 1
