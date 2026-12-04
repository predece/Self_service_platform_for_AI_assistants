# Full stack acceptance (requires a working kind host)

These commands adapt P-1–P-5/W-1–W-4/UI-1–UI-3 to this tree. They were **not executed successfully in the repair environment**: kind stopped before creating its node because rootless Docker lacks cgroup delegation (`Delegate=yes`). Do not interpret envtest or the manager metrics e2e suite as a model/Gateway acceptance pass.

## Dedicated lab

Use Bash from the project root, Docker with working kind support, kubectl, Helm 3, jq and curl. Allow several GB of RAM/disk for the node, Gateway and Qwen image. `kind create` must succeed before running subsequent steps. Do not reuse a shared cluster.

```bash
mkdir -p .build
export LAB_KUBECONFIG="$PWD/.build/kubeconfig"
export KUBECONFIG="$LAB_KUBECONFIG"
kind create cluster --name ai-workload-lab --image kindest/node:v1.34.2 \
  --config deploy/kind/kind-config.yaml --kubeconfig "$KUBECONFIG"
source scripts/lab-env.sh
kubectl version
```

The reference documentation uses `ai-platform`; this project's existing guard requires `ai-workload-lab`. Workload namespace, Gateway namespace, names and aliases are unchanged.

## Dependencies and both controllers

The published Agent Router v1.3.0 release specifies Envoy Gateway v1.10.0. The following is a reproducible candidate installation, **not a tested stack version claim**. The project includes configuration and schema snapshots, but originally had no pinned Helm installation target.

```bash
helm upgrade --install eg oci://docker.io/envoyproxy/gateway-helm \
  --version v1.10.0 --namespace envoy-gateway-system --create-namespace \
  -f deploy/envoy-gateway-values.yaml --wait --timeout 5m
helm upgrade --install aieg-crd oci://docker.io/envoyproxy/ai-gateway-crds-helm \
  --version v1.3.0 --namespace envoy-ai-gateway-system --create-namespace
helm upgrade --install aieg oci://docker.io/envoyproxy/ai-gateway-helm \
  --version v1.3.0 --namespace envoy-ai-gateway-system --wait --timeout 5m
kubectl apply -f deploy/gateway.yaml -f deploy/monitoring/monitoring.yaml
kubectl -n monitoring rollout status deployment/prometheus --timeout=180s

docker build -t ollama-classroom:dev images/ollama
make docker-build IMG=ai-self-service:regression
kind load docker-image ollama-classroom:dev ai-self-service:regression --name ai-workload-lab
make manifests generate install
make deploy IMG=ai-self-service:regression
kubectl -n ai-self-service-system rollout status deployment/ai-self-service-controller-manager --timeout=180s
```

`config/default` deploys a single manager using `--controller=all`, its ServiceAccount, the generated combined ClusterRole, leader-election Role and bindings. The publication and workload `/finalizers` permissions allow `blockOwnerDeletion` owner references. No CR owner points from an AIWorkload to an AIPublication. The manager also watches BackendTrafficPolicy for R-1; the full Envoy CRD installation is required.

## Qwen, Gateway and current-generation conditions

```bash
kubectl create -f deploy/samples/p5-workload.yaml
bash scripts/wait-workload.sh p5-qwen True RolloutComplete 600
kubectl create -f deploy/samples/p5-publication.yaml
kubectl -n team-a wait aipublication/p5-qwen --for=condition=Configured --timeout=90s
kubectl -n team-a get aipublication/p5-qwen -o json \
  | jq -e '.metadata.generation as $g | any(.status.conditions[]?; .type == "Configured" and .status == "True" and .observedGeneration == $g)'
kubectl -n team-a wait --for=create httproute/p5-qwen --timeout=90s
kubectl -n team-a wait httproute/p5-qwen --timeout=90s \
  --for='jsonpath={.status.parents[0].conditions[?(@.type=="Accepted")].status}=True'
```

In another terminal export the same absolute kubeconfig and forward the ready Envoy pod. If the first AI route replaces the Envoy pod, wait for the new pod and recreate the tunnel.

```bash
selector='gateway.envoyproxy.io/owning-gateway-namespace=platform-system,gateway.envoyproxy.io/owning-gateway-name=ai-gateway'
envoy_pod=$(kubectl -n envoy-gateway-system get pods -l "$selector" -o json | jq -r \
  '[.items[] | select(.metadata.deletionTimestamp == null) | select(any(.status.initContainerStatuses[]?; .name == "ai-gateway-extproc" and .ready))] | sort_by(.metadata.creationTimestamp) | last | .metadata.name // empty')
test -n "$envoy_pod"
envoy_port=$(kubectl -n envoy-gateway-system get svc -l "$selector" -o jsonpath='{.items[0].spec.ports[0].targetPort}')
kubectl -n envoy-gateway-system port-forward "pod/$envoy_pod" "18081:$envoy_port"
```

```bash
source scripts/ask-gateway.sh
# After enabling L-1, all Gateway checks need a valid token. Use the larger budget:
# export TEAM_TOKEN="$(make -s team-token TEAM=team-b)"
ask_gateway team-a/p5-qwen | jq -e '.choices[0].message.content | select(length > 0)'
```

For P-4, an unknown alias must return 404:

```bash
code=$(ask_gateway team-a/unknown-alias -o /dev/null -w '%{http_code}')
test "$code" = 404
```

## Token metrics and route recovery

Forward Prometheus in another terminal with the same kubeconfig:

```bash
kubectl -n monitoring port-forward svc/prometheus 19090:9090
```

```bash
tokens() {
  curl -fsSG http://127.0.0.1:19090/api/v1/query --data-urlencode \
    'query=sum(gen_ai_client_token_usage_sum{gen_ai_backend="team-a/p5-qwen",gen_ai_token_type=~"input|output"}) by (gen_ai_token_type)' \
    | jq -e '.data.result | map({key:.metric.gen_ai_token_type,value:(.value[1]|tonumber)}) | from_entries | select(has("input") and has("output"))'
}
# Wait for the first scrape if no series exists yet.
before=$(tokens)
ask_gateway team-a/p5-qwen | jq '.usage'
ask_gateway team-a/p5-qwen | jq '.usage'
# Run after the next Prometheus scrape (configured every 3 seconds).
after=$(tokens)
jq -en --argjson before "$before" --argjson after "$after" \
  '$after.input > $before.input and $after.output > $before.output'

old_uid=$(kubectl -n team-a get aigatewayroute/p5-qwen -o jsonpath='{.metadata.uid}')
kubectl -n team-a delete aigatewayroute/p5-qwen
kubectl -n team-a wait --for=create aigatewayroute/p5-qwen --timeout=90s
kubectl -n team-a wait aigatewayroute/p5-qwen --for=condition=Accepted --timeout=90s
test "$old_uid" != "$(kubectl -n team-a get aigatewayroute/p5-qwen -o jsonpath='{.metadata.uid}')"
# Reopen the Envoy tunnel if its pod was replaced, then:
ask_gateway team-a/p5-qwen | jq -e '.choices[0].message.content | select(length > 0)'
```

## Scale down/up and publication-only deletion

```bash
kubectl -n team-a patch aiworkload/p5-qwen --type=merge -p '{"spec":{"replicas":0}}'
bash scripts/wait-workload.sh p5-qwen False ScaledDown 120
kubectl -n team-a get endpointslice -l kubernetes.io/service-name=p5-qwen -o json \
  | jq '[.items[].endpoints[]? | select(.conditions.ready) | .addresses[]]'
# Wait for [] before asserting Gateway unavailability.
kubectl -n team-a patch aiworkload/p5-qwen --type=merge -p '{"spec":{"replicas":1}}'
bash scripts/wait-workload.sh p5-qwen True RolloutComplete 600
ask_gateway team-a/p5-qwen | jq -e '.choices[0].message.content | select(length > 0)'
kubectl -n team-a delete aipublication/p5-qwen
kubectl -n team-a wait --for=delete aigatewayroute/p5-qwen --timeout=90s
bash scripts/wait-workload.sh p5-qwen True RolloutComplete 120
```

For UI acceptance, use README's build/proxy commands, repeat creation/edit/publication/deletion through the actual page, and compare the lists to `kubectl -n team-a get aiworkloads,aipublications`. An old-generation Ready condition must not make a workload selectable. Pause/restart the proxy to check visible errors and recovery. Confirm Kubernetes `already exists` on duplicate creation and a visible 409 when a form was opened before an external edit.

Stop port forwards/proxy, then delete **only the lab created above**:

```bash
kind delete cluster --name ai-workload-lab
rm -f -- "$KUBECONFIG"
```

## Extra assignments and JWT mode

Continue with [EXTRA_VALIDATION.md](EXTRA_VALIDATION.md) for R-1 followed by L-1.
The default lab remains usable without JWT until `make enable-team-limits` runs.
After enabling it, use `TEAM_TOKEN` for **every** Gateway traffic check above,
including unknown aliases, route recreation and fallback. Use `team-b` for base
and R-1 checks so team-a's intentional 10-token budget does not obscure routing.
The UI's existing Playground accepts a token in memory; use Vite's `/gateway`
proxy (`npm run dev --prefix ui`) alongside the Kubernetes proxy and Gateway tunnel.
The static `kubectl proxy --www` route serves Kubernetes CRUD but does not proxy
`/gateway` to Envoy.
