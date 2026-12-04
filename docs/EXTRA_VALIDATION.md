# R-1 / L-1 implementation and validation

Base: `6e8327fbcbde56af3ec4fe9be37de7a14153baea`, fetched from the connected
`ManaeffIvan/platform_for_ai` repository. Work branch: `feat/routing-team-limits`.
The checkout was clean. Requirements come from the supplied `final(2).zip`,
extracted outside the repository. No referenced reference source/templates were
included in that documentation archive.

## Plan and requirement map

| Requirement | Implementation | Verification |
| --- | --- | --- |
| R-1 ordered Service/model pairs, at most two distinct Services in the same namespace | `api/v1alpha1/aipublication_types.go`, generated CRD/DeepCopy | envtest valid/invalid names/models/count/duplicates and DeepCopy |
| R-1 same alias, priorities 0/1, weight 1, `.backup` naming, per-reference model overrides | `internal/controller/aipublication_controller.go` | real API read-back, update/reorder and single-publication regression |
| R-1 health GET `/api/version`, 5s/1s, thresholds 2/1, one retry on next priority for connect failure/500/502/503/504 | owned `BackendTrafficPolicy`, generated RBAC, Owns | official Envoy v1.10.0 schema; restricted manager test; traffic script |
| R-1 cleanup and ownership | `ownership.go`, publication reconciliation | foreign/old UID refusal, delete race, terminating object, idempotency |
| R-1 real model availability and demonstration | `images/ollama/Dockerfile`, `deploy/samples/failover.yaml`, `scripts/smoke-routing.sh` | image build and live HTTP 360M → 135M → 360M required |
| L-1 TotalToken costs | route spec | API schema and read-back |
| L-1 JWT and team membership | Gateway SecurityPolicy and local token issuer | signatures, schema, live 401/403/200 and header spoofing |
| L-1 shared 10/1000-token minute budgets | Gateway BackendTrafficPolicy, Redis, Envoy rate limit service | schema and live 16-token response → 429/429/200, next window |
| Base behavior and UI | existing regression tests, UI ordered backend display | Go/envtest, real React tests, script tests, builds and lint |

## R-1 contract

`spec.backends` is an optional ordered list of zero, one or two entries with
required `serviceName` and `modelName`. No cross-namespace references are allowed.
Empty/omitted means the original same-name Service and `spec.modelName` (Qwen by
default). A non-empty list overrides `spec.modelName`. Service names use the common
63-character contract and models use the existing three-value enum. Two entries
must reference distinct Services. The referenced reference schema was absent;
these constraints follow the prose, including the explicitly specified empty-list
fallback and transition back to one backend.

The first Envoy pair retains the publication name, the second is `<name>.backup`.
The route alias is unchanged. The health policy targets the generated HTTPRoute,
uses `StrategicMerge` to remain compatible with L-1's Gateway budget, and sets the
schema's default HTTP protocol `Auto` explicitly to avoid redundant updates.
After changing the route, reconciliation deletes only obsolete resources owned by
the current publication, using UID/resourceVersion delete preconditions. Conditions
retain the existing UID/generation/conflict safeguards. `Configured=True` means
configuration applied, not successful HTTP traffic.

## Current run

- Before edits: `make test ENVTEST_K8S_VERSION=1.34.1` passed (controller 89.7% coverage),
  `make test-scripts` passed 9 tests, `npm ci --prefix ui` and `npm test --prefix ui`
  passed 9 tests.
- `make setup-test-e2e` attempted a fresh isolated kind cluster, then failed before
  node creation: **running kind with rootless provider requires setting systemd
  property "Delegate=yes"**. Its trap cleaned the private kubeconfig and temporary
  directory. No ambient Kubernetes context was used.
- Go 1.26.0, Node 24.22.3, npm 11.19.1, Docker client/server 29.9.2 (rootless),
  kind 0.30.0, kubectl 1.34.2. The lab remains pinned to Kubernetes 1.34.2;
  available envtest binaries use Kubernetes 1.34.1.

Live model/Gateway acceptance remains **unverified** in this environment. See the
reproduction commands below; final current-run results are appended after L-1.

## R-1 reproduction

First create the dedicated lab and install the pinned components as described in
[FULL_STACK_CHECK.md](FULL_STACK_CHECK.md). Envoy Gateway **v1.10.0** and Agent Router
**v1.3.0** support the policy and route fields used here. Both CRDs/controllers are
needed, including BackendTrafficPolicy even for the controller's single-backend
cleanup/watch path. Do not install only the envtest fixtures in a real stand.

```bash
export LAB_KUBECONFIG="$PWD/.build/kubeconfig"
source scripts/lab-env.sh
# Default MODELS now bakes Qwen and BOTH SmolLM2 variants.
docker build -t ollama-classroom:dev images/ollama
make docker-build IMG=ai-self-service:extras
kind load docker-image ollama-classroom:dev ai-self-service:extras --name ai-workload-lab
make manifests generate install
make deploy IMG=ai-self-service:extras
kubectl -n ai-self-service-system rollout status deployment/ai-self-service-controller-manager --timeout=180s
kubectl create -f deploy/samples/failover.yaml
```

Open the Gateway tunnel from FULL_STACK_CHECK with `route=chat`. Then:

```bash
make smoke-routing
# After L-1 enablement, supply a team-b token to avoid consuming team-a's small budget:
# TEAM_TOKEN="$(make -s team-token TEAM=team-b)" make smoke-routing
kubectl -n team-a delete aipublication/chat aiworkload/chat-main aiworkload/chat-backup
```

The smoke script checks real response `.model` and nonempty text for all three
requests to `team-a/chat`; it restores the primary's one replica on failure. It
requires operator-created fixtures and never deletes an existing lab cluster.
