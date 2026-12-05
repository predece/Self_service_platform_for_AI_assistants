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

## L-1 contract and infrastructure

Every single and failover AIGatewayRoute now exports `TotalToken` into
`io.envoy.ai_gateway/team_total_tokens`. `deploy/team-limits/team-token-limits.yaml`
targets `platform-system/ai-gateway`. Its two rules use `shared: true`, exact
`x-ai-team` selectors, budgets **10** / **1000** per **Minute**, request cost **0**
and response cost from that metadata. The completed response may overrun the
remaining budget; subsequent requests are denied until the next window.

`make enable-team-limits` is opt-in. It verifies `kind-ai-workload-lab` before any
cluster mutation, retains the existing AI extension configuration through a Helm
values overlay, deploys Redis, enables Envoy Gateway's managed gRPC rate limit
service, installs public JWKS, then applies SecurityPolicy and BackendTrafficPolicy.
It waits for deployment readiness and policy `Accepted`. Repeating it preserves
the signing key. Envoy's chart supplies its own RBAC for ConfigMaps, SecurityPolicy,
rate limit infrastructure and status. The publication manager only needs the
additional generated BackendTrafficPolicy permissions; it never handles JWT keys.
`failClosed: true` prevents traffic bypass if the rate limit service is unavailable
(Envoy then returns 500).

The archive references an absent issuer/infrastructure template and does **not**
specify literal issuer, audience, claim name, signing algorithm or lifetime.
These local lab settings are therefore explicit in `deploy/team-limits/identity.json`
and `team-identity.yaml`: RS256 with a generated RSA-2048 key, issuer
`https://ai-platform.local`, audience `ai-gateway`, string claim `team`, a one-hour
expiry and a key-derived `kid`. There is no external identity provider. `team-token.mjs`
issues locally signed tokens; only public JWKS enters a ConfigMap. The private key
stays under ignored `.build/team-limits/` with mode 0600. The regular token command
rejects any team except `team-a` and `team-b`; diagnostic `test-token` cases are
used only to exercise Gateway rejection.

SecurityPolicy validates the signature/issuer/audience/expiry, extracts only
`Authorization: Bearer ...`, authorizes the verified `team` claim against the two
allowed teams, and copies that claim into `x-ai-team`. Caller headers never grant
membership. Both teams may call both `team-a/*` publications, as required by L-1;
the caller's verified team determines its budget, not the namespace in the alias.

| HTTP case | Required result | Where checked |
| --- | --- | --- |
| Valid team-b token on either publication | 200, total_tokens=16 | `smoke-team-limits.sh` |
| Missing/malformed token, bad signature, expired token, wrong issuer | 401 | same live script |
| Token for a different audience | 403 | same live script |
| Valid signature but missing/unknown team, even with forged x-ai-team | 403 | same live script |
| Unknown alias with valid team-b token | 404 | same live script and updated base instructions |
| First team-a response | 200 with 16 tokens, may exceed budget 10 | same live script |
| Next team-a request to either publication | 429, including forged team-b header | same live script |
| Team-b while team-a is exhausted | 200 | same live script |
| Team-a in the next minute window | 200 | same live script |

Envoy Gateway 1.10.0 defaults to Envoy Proxy 1.40.2. Its
[JWT filter](https://github.com/envoyproxy/envoy/blob/v1.40.2/source/extensions/filters/http/jwt_authn/filter.cc)
explicitly maps `JwtAudienceNotAllowed` to 403, while other JWT verification
failures return 401. The smoke script checks that exact distinction; it does not
accept either code interchangeably. Each status assertion names its scenario.

These are **live acceptance expectations, not measured HTTP results in Cloud**.
The script waits for a new minute before the small-budget sequence and before
renewal; it does not disguise wrong request-count limits by spending extra requests.
The Node fixture in `deploy/team-limits/stub.yaml` is the specified P-4/L-1 OpenAI
fixture returning 12+4=16 tokens. It only returns 200/400/404; it has no JWT or budget
logic. Authentication and 429 must come from the real Envoy/Redis infrastructure.

## L-1 reproduction, base behavior and cleanup

Use the same dedicated lab and absolute kubeconfig as R-1. Install Node and Helm
on the host, keep the Gateway tunnel open, and ensure the fixture names are free.

```bash
export LAB_KUBECONFIG="$PWD/.build/kubeconfig"
source scripts/lab-env.sh
make enable-team-limits
kubectl create -f deploy/team-limits/stub.yaml
kubectl -n team-a rollout status deployment/qwen-stub --timeout=180s
kubectl -n team-a wait aipublication/qwen-stub aipublication/limit-qwen \
  --for=condition=Configured --timeout=90s
for name in qwen-stub limit-qwen; do
  kubectl -n team-a get aipublication "$name" -o json | jq -e \
    '.metadata.generation as $g | any(.status.conditions[]?; .type == "Configured" and .status == "True" and .observedGeneration == $g)'
done
# Open/reopen the tunnel described in FULL_STACK_CHECK.md, route=limit-qwen.
make smoke-team-limits
```

Envoy may replace its Pod after enabling JWT or the first AI route. Reopen the
port forward to the ready AI extproc Pod if necessary. Token generation prints
only the token on stdout:

```bash
export TEAM_TOKEN="$(make -s team-token TEAM=team-b)"
source scripts/ask-gateway.sh
ask_gateway team-a/p5-qwen -f | jq '.model,.usage'
ask_gateway team-a/unknown-alias -o /dev/null -w '%{http_code}\n' # must be 404, not 401
# With failover fixtures still present/recreated:
make smoke-routing
```

Before `enable-team-limits`, the original Qwen scenario works without a token.
Afterward it uses team-b's token; publishing, status, UI Kubernetes CRUD and
publication-only deletion are unchanged. The existing Playground has an optional
password field for JWT kept only in React memory. It sends Authorization only to
`/gateway`, not to Kubernetes. Use the existing Vite dev proxy for Playground:
`npm run dev --prefix ui` with the Kubernetes proxy and Gateway tunnel running.

Clean up the explicit demo fixtures and stop the port forwards:

```bash
kubectl delete -f deploy/team-limits/stub.yaml
kubectl delete -f deploy/samples/failover.yaml --ignore-not-found
# Limits stay enabled on the shared lab Gateway until the lab is deleted.
# Only if this lab was created by you for these instructions:
kind delete cluster --name ai-workload-lab
rm -f -- "$LAB_KUBECONFIG"
rm -rf -- .build/team-limits
```

Do not delete an existing shared cluster. `make test-e2e` independently creates and
cleans a unique test cluster using its existing ownership/context guards.

## Changed files

- API, generated CRD/DeepCopy, publication controller and ownership helper: ordered
  routing, health policy, pruning, TotalToken cost and 63-character validation.
- Generated RBAC and official external policy schemas: policy ownership/watch and
  strict schema validation. Existing external Backend/AIServiceBackend/AIGatewayRoute
  fixtures are retained. `test-integration` fetches the actual pinned chart CRDs
  into a disposable directory and runs the same controller tests against them.
- `images/ollama`, failover sample: all three allowed models baked by default.
- `deploy/team-limits`, token/enable/smoke scripts and Make targets: optional real
  JWT/global-budget infrastructure and reproducible acceptance requests.
- React App and component tests: ordered backend display and in-memory Gateway
  token; all original Kubernetes CRUD/version/conflict behavior remains covered.
- Go/envtest and Python tests: schemas, ownership/cleanup/races/no-op reconciliation,
  restricted manager Owns, RSA signatures, script failure propagation/isolation.
- README/FULL_STACK_CHECK and CI: authenticated requests after enablement, commands,
  pinned test tools and automatic UI/script regression checks.

No Go module or npm lockfile changes were necessary. External policy CRDs are
upstream generated files, not hand-written relaxed schemas; project CRD/RBAC and
DeepCopy were regenerated with the standard Make targets.

## Final results of this task's run (5 December 2026, Asia/Yekaterinburg)

These are new executions for this branch. `docs/VALIDATION.md` describes the earlier
repair and is historical; its full-stack limitations remain relevant but its test
results are not substituted for this run.

| Command / check | Actual result |
| --- | --- |
| Baseline `make test ENVTEST_K8S_VERSION=1.34.1`, UI and script tests | Passed before changes: original 9 UI and 9 script cases |
| `make manifests generate` | Passed; project CRD, RBAC and DeepCopy regenerated; PROJECT unchanged |
| `make test ENVTEST_K8S_VERSION=1.34.1` | Passed all Go/envtest packages; controller coverage **90.7%**, platform **100%** |
| `make test-integration ENVTEST_K8S_VERSION=1.34.1` | Passed the controller suite against CRDs rendered from the actual pinned Helm charts, including the 63-character failover name case; controller coverage **90.7%** |
| `make test-scripts` | **16 passed**: original 9 plus local RSA/OpenSSL verification, guarded kubeconfig/relocation, enable failure handling, immutable signing key on repeated enable, Gateway helper auth, failover failure restoration, schema-runner cleanup |
| `npm ci --prefix ui` | Passed using the existing lockfile; no dependency changes |
| `npm test --prefix ui` | **11 passed**: original 9 plus ordered failover display and Gateway-only JWT/auth-error behavior |
| `make lint-fix` | Passed, **0 issues**, custom golangci-lint with logcheck; the final rerun reused the installed tool with `make -o golangci-lint lint-fix` |
| `bin/golangci-lint run --build-tags=e2e` | Passed, **0 issues** |
| `make build` | Passed after regeneration, go fmt and go vet |
| `npm run build --prefix ui` | Passed Vite production build |
| `go test -tags=e2e ./test/e2e -run '^$'` | Compiled successfully; **no e2e scenarios executed** |
| `bin/kustomize build config/default` | Passed: 19 objects, `--controller=all`, generated policy RBAC |
| Helm template Envoy Gateway 1.10.0 + L-1 overlay; Agent Router/CRD charts 1.3.0 | Passed; AI extension hooks retained, Redis global rate limit config and managed service image present |
| Official external schema comparison | New policy fixtures exactly match selected chart versions. Original three fixtures differ from these chart snapshots, so both fixture-based and chart-based envtest suites were run successfully |
| `bash -n` for project shell scripts; `node --check scripts/team-token.mjs` | Passed |
| `git diff --check`; source/artifact scan | Passed; no private keys, kubeconfig, node_modules or build binaries in changes |
| `make setup-test-e2e` | **Blocked** before node creation: rootless kind requires systemd `Delegate=yes`; temporary cluster directory/kubeconfig cleaned |
| `docker build -t ollama-classroom:extras-check images/ollama` | **Not completed**: base image download filled the 7.9 GiB workspace disk (a layer alone was 3.23 GB). This task's build was stopped; generated files/builds were subsequently regenerated and rechecked after freeing disposable caches |
| Live R-1, L-1 and base Gateway acceptance | **Not run**: no working kind stand; not counted as passed |

Tests preserve the previous protections: original resourceVersion on edit and 409
handling, empty/error UI state, status optimistic locking/UID/generation/deletion
guards, workload container-by-name updates and server defaults, strict resource
ownership, combined manager RBAC and isolated kubeconfig/cluster cleanup. Existing
assertions were not weakened. R-1 adds a real-API delete/recreate race test, stale
owner rejection, termination handling and no-op resourceVersion checks.

| Assignment | Implemented | Verified here | Still unverified |
| --- | --- | --- | --- |
| R-1 | Ordered backends, alias/model overrides, exact retry/health policy, ownership/pruning/watch, sample, all-model image recipe | API schemas including invalid inputs and 63/64 boundary, reconciliation, cleanup/race, restricted-manager watch, UI display, builds/lint | Ollama image completion; real 360M → 135M → 360M response on one alias; live policy acceptance/GC |
| L-1 | TotalToken metadata, optional JWT/known teams, shared 10/1000 minute budgets, Redis/managed RLS, local issuer, scripts and UI auth | Official schemas, policy field values, RSA signatures independently verified by OpenSSL, safe command execution, chart rendering, UI headers/errors | Real 401/403/404/200/429 responses, header spoof resistance at the proxy, shared cross-route debit, independent teams, new minute window, merging with failover policy |
| Base | Existing API/namespaces/ServicePort/manager/CRUD/status behavior retained | Original Go and UI regressions, script tests, new published-schema run | Real rollout 1→0→1, Qwen/Gateway traffic, Prometheus input/output token growth, route recovery traffic and publication GC retaining workload |

### Versions and reproducibility

Executed tools: Go **1.26.0**, Node **24.22.3**, npm **11.19.1**, Python **3.12.14**,
OpenSSL **3.5.7**, Docker client/server **29.9.2** (rootless, vfs), kind **0.30.0**,
kubectl **1.34.2**, Kustomize **5.8.1**, controller-gen **0.22.0**, custom golangci-lint
**2.13.1**, envtest kube-apiserver **1.34.1** / etcd **3.6.4**, Helm built from source
tag **v3.19.0** (`helm version` reports v3.19). Helm's binary download host was
unavailable, so the same version was built from source; this did not change project
dependencies. Vitest **2.1.9**, jsdom **25.0.1**, Testing Library React **16.1.0**
come from the unchanged UI lockfile.

Pinned stand configuration (rendered/schema-tested, **not installed and exercised**):
Kubernetes **1.34.2**, Envoy Gateway **1.10.0**, Agent Router **1.3.0**, its managed
`envoyproxy/ratelimit:5ae0682e`, Redis **8.6.7**, Ollama **0.33.0**, and the prescribed
OpenAI fixture on `node:22.16.0-alpine3.22`. The Envoy Gateway chart digest is
`sha256:dcb82a14c04b426615a71d97222c7edf9f5ff58b800d241e71ac5784ae6dc7b7`;
Agent Router chart is
`sha256:a78d01521215b0a3fe9fe2ab3eaa35991e6b571fe00969765a0abce3ca3b9dde`;
its CRD chart is
`sha256:03a81d91fc93a2b47b03779f71b7e2b2180dccfdf6561d2fbccafc598125aa80`.

Use a host with working kind/Docker (or properly delegated rootless cgroups) and
sufficient disk for the node, model layers, model files and builds; allow at least
20 GiB free for this lab. Do not retry against an ambient production context.
Follow FULL_STACK_CHECK, then the R-1 and L-1 reproduction sections above. The smoke
scripts are acceptance tools; their presence is not proof that their live checks
passed. Repeat the local checks with:

```bash
make manifests generate
make lint-fix
make test ENVTEST_K8S_VERSION=1.34.1
make test-integration ENVTEST_K8S_VERSION=1.34.1
make test-scripts
make build
npm ci --prefix ui
npm test --prefix ui
npm run build --prefix ui
make kustomize
bin/kustomize build config/default >/tmp/ai-self-service.yaml
git diff --check
```

### Final e2e installation correction

Reviewing the e2e installation path exposed a new compatibility issue: the official
SecurityPolicy CRD serializes to 305,352 JSON bytes, exceeding the 262,144-byte
Kubernetes annotations limit used by client-side apply. The isolated e2e runner
now uses `kubectl apply --server-side` for external CRDs. An additional envtest case
reproduces rejection of the oversized last-applied annotation and verifies a
successful server-side dry-run with the full schema. The subsequent Go suite,
ordinary/e2e lint and e2e compilation passed. No schema fields were removed to
bypass the limit.

### Follow-up: wrong-audience JWT response

The user's Windows 11 / WSL 2 run installed Redis/RLS and accepted both policies.
Both fixture routes returned the expected 16-token body after an initial retry.
The smoke check then stopped at wrong-audience: Envoy returned 403 while the
script incorrectly expected 401. The supplied assignment does not prescribe 401
for audience mismatch; the pinned Envoy JWT filter explicitly returns 403.

The script now requires exactly 403 for wrong-audience and prints the scenario
name for each status check. Existing 401, team-membership 403, unknown-alias 404
and budget 429 checks remain strict. A command-runner regression reproduced the
original failure before the fix. After the fix, all **18 script tests** passed,
including rejection of 200, 401 and 500 for wrong-audience; Bash syntax and
`git diff --check` passed too. These new tests use an explicit HTTP transcript,
not a running Gateway, and do not establish live JWT or budget enforcement.

That user run stopped before budget checks, so the complete live L-1 result is
still pending. Update the checkout and rerun `make smoke-team-limits` against
the existing stand. No image build, key rotation, policy reinstallation or
fixture recreation is needed for this script-only correction.
