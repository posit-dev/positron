# shellcheck shell=bash
# Kubernetes launcher mode for workbench-local.sh (`--launcher=k8s`): a k3d
# cluster on the compose network, where Workbench starts each session as a pod.
# Sourced by workbench-local.sh.

WB_K8S_CLUSTER=wb-k8s
WB_K8S_NODE="k3d-${WB_K8S_CLUSTER}-server-0"
WB_K8S_NAMESPACE=positron-sessions
WB_K8S_OVERLAY="${SCRIPT_DIR}/docker-compose.k8s.yml"
# The k3d node mounts these at the same paths as the test container.
WB_K8S_HOME_VOLUME=wb-local-home
WB_K8S_RSTUDIO_VOLUME=wb-local-rstudio-server
# Written in the test container by configure-k8s-launcher.sh.
WB_LAUNCHER_MARKER=/var/lib/wb-local-launcher

# The node image has kubectl, so the host needs only k3d.
wb_kubectl() { docker exec -i "$WB_K8S_NODE" kubectl "$@"; }

# local or k8s. --launcher and WB_LAUNCHER in .env win; otherwise the mode of the
# test container that exists, so `status`, `stop` and `down` need no flag.
wb_launcher_mode() {
	if [ -n "${WB_LAUNCHER:-}" ]; then printf '%s' "$WB_LAUNCHER"; return 0; fi
	if docker inspect -f '{{range .Mounts}}{{.Name}} {{end}}' test 2>/dev/null | grep -qw "$WB_K8S_HOME_VOLUME"; then
		printf 'k8s'
	else
		printf 'local'
	fi
}

wb_k8s_require_tools() {
	command -v k3d >/dev/null 2>&1 && return 0
	echo "--launcher=k8s needs k3d (https://k3d.io): brew install k3d" >&2
	exit 1
}

wb_k8s_cluster_exists() { k3d cluster list "$WB_K8S_CLUSTER" >/dev/null 2>&1; }

wb_k8s_wait_node() {
	local i
	for i in $(seq 1 90); do
		wb_kubectl get nodes 2>/dev/null | grep -qw Ready && return 0
		sleep 1
	done
	echo "The k3d node did not become Ready." >&2
	return 1
}

wb_k8s_ensure_cluster() {
	local network
	network="$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' test)"
	if wb_k8s_cluster_exists; then
		# A cluster from before `npm run pwb -- down` has volumes that no longer exist.
		if [ "$(docker inspect -f '{{.State.Running}}' "$WB_K8S_NODE" 2>/dev/null)" != true ]; then
			k3d cluster start "$WB_K8S_CLUSTER" >/dev/null
		fi
	else
		echo "Creating the k3d cluster ${WB_K8S_CLUSTER}..."
		# No traefik, metrics-server or load balancer: sessions use NodePort services.
		k3d cluster create "$WB_K8S_CLUSTER" \
			--network "$network" \
			--volume "${WB_K8S_HOME_VOLUME}:/home@server:0" \
			--volume "${WB_K8S_RSTUDIO_VOLUME}:/usr/lib/rstudio-server@server:0" \
			--k3s-arg '--disable=traefik@server:0' \
			--k3s-arg '--disable=metrics-server@server:0' \
			--no-lb --kubeconfig-update-default=false --wait >/dev/null
	fi
	wb_k8s_wait_node
}

# The session image is the image of the test container, so a pod has the same
# interpreters. A pod runs as the session user, which cannot enter /root (mode
# 700), where the image keeps its Python installations.
wb_k8s_session_image() { printf 'wb-local/session:%s' "${WB_TEST_IMAGE##*:}"; }

wb_k8s_ensure_session_image() {
	local image; image="$(wb_k8s_session_image)"
	if docker exec "$WB_K8S_NODE" crictl images 2>/dev/null | grep -q "wb-local/session[[:space:]]*${image##*:}"; then
		return 0
	fi
	echo "Building the session image ${image} and loading it into the cluster (a few minutes)..."
	printf 'FROM %s\nRUN chmod 711 /root\n' "$WB_TEST_IMAGE" \
		| docker build -q ${WB_TEST_PLATFORM:+--platform "$WB_TEST_PLATFORM"} -t "$image" - >/dev/null
	k3d image import "$image" -c "$WB_K8S_CLUSTER" >/dev/null
}

# The address of the test container can change when it restarts.
wb_k8s_publish_workbench() {
	local ip
	ip="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' test)"
	wb_kubectl apply -f - >/dev/null <<EOF
apiVersion: discovery.k8s.io/v1
kind: EndpointSlice
metadata:
  name: workbench
  namespace: ${WB_K8S_NAMESPACE}
  labels:
    kubernetes.io/service-name: workbench
addressType: IPv4
ports:
  - port: 8787
endpoints:
  - addresses: ["${ip}"]
EOF
}

wb_k8s_configure_launcher() {
	local token ca i
	for i in $(seq 1 30); do
		token="$(wb_kubectl -n "$WB_K8S_NAMESPACE" get secret job-launcher-token -o 'jsonpath={.data.token}' 2>/dev/null | base64 -d 2>/dev/null || true)"
		[ -n "$token" ] && break
		sleep 1
	done
	[ -n "$token" ] || { echo "The cluster did not issue a token for the launcher." >&2; return 1; }
	ca="$(wb_kubectl -n "$WB_K8S_NAMESPACE" get secret job-launcher-token -o 'jsonpath={.data.ca\.crt}')"
	docker cp "${SCRIPT_DIR}/configure-k8s-launcher.sh" test:/tmp/configure-k8s-launcher.sh >/dev/null
	MSYS_NO_PATHCONV=1 docker exec \
		-e K8S_API_URL="https://${WB_K8S_NODE}:6443" \
		-e K8S_AUTH_TOKEN="$token" \
		-e K8S_CA_CERT="$ca" \
		-e K8S_NAMESPACE="$WB_K8S_NAMESPACE" \
		-e K8S_SESSION_IMAGE="$(wb_k8s_session_image)" \
		-e K8S_CALLBACK_ADDRESS="http://workbench.${WB_K8S_NAMESPACE}.svc.cluster.local:8787" \
		test bash /tmp/configure-k8s-launcher.sh
}

# Runs after Workbench is installed and serving.
wb_k8s_up() {
	wb_k8s_require_tools
	wb_k8s_ensure_cluster
	wb_kubectl apply -f - < "${SCRIPT_DIR}/k8s-launcher.yaml" >/dev/null
	wb_k8s_publish_workbench
	wb_k8s_ensure_session_image
	wb_k8s_configure_launcher
}

wb_k8s_stop() {
	wb_k8s_cluster_exists || return 0
	k3d cluster stop "$WB_K8S_CLUSTER" >/dev/null 2>&1 || true
}

wb_k8s_down() {
	command -v k3d >/dev/null 2>&1 || return 0
	wb_k8s_cluster_exists || return 0
	k3d cluster delete "$WB_K8S_CLUSTER" >/dev/null 2>&1 || true
}

wb_k8s_reset() {
	docker rm -f test >/dev/null 2>&1 || true
	wb_k8s_down
	docker volume rm -f "$WB_K8S_HOME_VOLUME" "$WB_K8S_RSTUDIO_VOLUME" >/dev/null
}

wb_k8s_print_status() {
	[ "$(wb_launcher_mode)" = k8s ] || return 0
	printf 'Launcher:            Kubernetes (k3d cluster %s, namespace %s)\n' "$WB_K8S_CLUSTER" "$WB_K8S_NAMESPACE"
	printf 'Session pods:        docker exec %s kubectl -n %s get pods\n' "$WB_K8S_NODE" "$WB_K8S_NAMESPACE"
}
