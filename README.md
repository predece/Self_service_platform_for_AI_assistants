# ai-self-service
Kubernetes self-service platform for AI assistants: AIWorkload creates an Ollama Deployment and Service; AIPublication configures Envoy AI Gateway. The React UI manages both APIs in `team-a`.

## Description
The default Deployment runs **both controllers in one manager** (`--controller=all`) under one ServiceAccount and leader-election lease. Individual `--controller=workload` and `--controller=publication` modes remain available; do not run them alongside `all` against the same resources. `Ready` describes the current workload rollout; `Configured` describes applied Envoy configuration, not successful model traffic.

## Getting Started

### Prerequisites

- Go **1.26.0+**, as required by `go.mod`; no module upgrades are needed.
- Node.js 18+ and npm (`ui/package-lock.json`), Bash, Python 3 for script regressions.
- Docker, kind and kubectl for e2e; the lab uses **Kubernetes 1.34.2** (`kindest/node:v1.34.2`). Rootless Docker requires cgroup v2 delegation supported by kind.
- A real model image (`images/ollama`), Envoy Gateway with Backend support, Envoy AI Gateway/Agent Router, and Prometheus for the full acceptance scenario. The external CRDs in `config/crd/external` are retained for envtest; installing their schemas alone does not run those services.

### Paths in the supplied assignment

| Assignment path/command | This source tree |
| --- | --- |
| `internal/controllers/{publication,workload,status}.go` | `internal/controller/{aipublication_controller,aiworkload_controller,status}.go` |
| `deploy/crds.yaml` | `config/crd/bases/` (`make manifests`) |
| `frontend/` | `ui/` |
| Two Deployments in `platform-system` | One `ai-self-service-controller-manager` in `ai-self-service-system` |
| `make up`, `make ui`, `make proxy` | No such targets here; use the commands below and [full stack check](docs/FULL_STACK_CHECK.md) |

Workloads/publications remain in `team-a`; the shared Gateway remains `platform-system/ai-gateway`. Public aliases remain `namespace/name` and `ServicePort(team-a, local-qwen)` remains `22003`.

### Checks

```sh
make manifests generate
make lint-fix
make test ENVTEST_K8S_VERSION=1.34.1
make build
make test-scripts
npm ci --prefix ui
npm test --prefix ui
npm run build --prefix ui
make kustomize
bin/kustomize build config/default > /tmp/ai-self-service.yaml
make test-e2e CERT_MANAGER_INSTALL_SKIP=true
```

Envtest 1.34.1 is the available 1.34 test asset; 1.34.2 is not published in the setup-envtest index used here. The full lab remains pinned to 1.34.2. Without the override, `make test` derives its envtest version from `go.mod`. Envtest validates API/reconciliation, not rollout, garbage collection, Gateway traffic or token metrics.

`make test-scripts` uses temporary kubeconfigs and command doubles; it needs no
running cluster or existing lab kubeconfig. Exported `LAB_KUBECONFIG` and
`KUBECONFIG` values from your terminal do not select a cluster for these tests.
CI runs the suite with nonexistent caller kubeconfig paths to check this isolation.
The live `lab-env.sh` guard still requires the expected lab context.

`make test-e2e` creates a fresh cluster and a private kubeconfig under `.build/e2e.*`, exports it to every test subprocess, and removes that cluster and directory on success or failure. A pre-existing `KIND_CLUSTER` is preserved: the runner chooses a unique suffixed name instead. The ambient kubeconfig/context is never used. `KIND_IMAGE` and `KIND_CLUSTER` can be overridden. Test failure remains nonzero after cleanup. Direct `go test -tags=e2e` is rejected unless launched by the isolation wrapper. `make setup-test-e2e` checks creation/context/cleanup without running Go tests; `cleanup-test-e2e` no longer deletes an arbitrary named cluster.

### Lab kubeconfig and UI

```bash
# Run once in a newly created, dedicated lab (see FULL_STACK_CHECK.md).
export LAB_KUBECONFIG="$PWD/.build/kubeconfig"
source scripts/lab-env.sh
npm ci --prefix ui
npm run build --prefix ui
kubectl proxy --address=127.0.0.1 --port=8001 --www="$PWD/ui/dist" --www-prefix=/ui/
# Open http://127.0.0.1:8001/ui/
```

`lab-env.sh` works when sourced from any directory. It chooses `LAB_KUBECONFIG`, then an explicit `KUBECONFIG`, then `.build/kubeconfig` relative to the project. Overrides identify a single file; relative paths resolve against the caller's directory. It requires context **kind-ai-workload-lab**, retaining this project's guard (the assignment's reference tree uses `kind-ai-platform`). `.build/` is ignored by Git and must be excluded from archives.

The UI starts with empty real lists and an explicit loading/error state. Previously loaded real lists are marked stale after a failed refresh. Demo data and form selections are cleared on return to live mode. Editing captures the opened resourceVersion; a 409 reloads the object for review and requires another Save. Missing versions never produce an unconditional PATCH.

### To Deploy on the cluster
**Build and push your image to the location specified by `IMG`:**

```sh
make docker-build docker-push IMG=<some-registry>/ai-self-service:tag
```

**NOTE:** This image ought to be published in the personal registry you specified.
And it is required to have access to pull the image from the working environment.
Make sure you have the proper permission to the registry if the above commands don’t work.

**Install compatible external Gateway controllers/CRDs first**, then install this project’s CRDs into the explicitly selected kubeconfig. See [full stack check](docs/FULL_STACK_CHECK.md) for a dedicated lab. `install` and `uninstall` stop on Kustomize or kubectl errors; failed builds are never piped into kubectl.

**Install the project CRDs:**

```sh
make install
```

**Deploy the Manager to the cluster with the image specified by `IMG`:**

```sh
make deploy IMG=<some-registry>/ai-self-service:tag
```

> **NOTE**: If you encounter RBAC errors, you may need to grant yourself cluster-admin
privileges or be logged in as admin.

**Create instances of your solution**
You can apply the samples (examples) from the config/sample:

```sh
kubectl apply -k config/samples/
```

>**NOTE**: Ensure that the samples has default values to test it out.

### To Uninstall
**Delete the instances (CRs) from the cluster:**

```sh
kubectl delete -k config/samples/
```

**Delete the APIs(CRDs) from the cluster:**

```sh
make uninstall
```

**UnDeploy the controller from the cluster:**

```sh
make undeploy
```

## Project Distribution

Following the options to release and provide this solution to the users.

### By providing a bundle with all YAML files

1. Build the installer for the image built and published in the registry:

```sh
make build-installer IMG=<some-registry>/ai-self-service:tag
```

**NOTE:** The makefile target mentioned above generates an 'install.yaml'
file in the dist directory. This file contains all the resources built
with Kustomize, which are necessary to install this project without its
dependencies.

2. Using the installer

Users can just run 'kubectl apply -f <URL for YAML BUNDLE>' to install
the project, i.e.:

```sh
kubectl apply -f https://raw.githubusercontent.com/<org>/ai-self-service/<tag or branch>/dist/install.yaml
```

### By providing a Helm Chart

1. Build the chart using the optional helm plugin

```sh
kubebuilder edit --plugins=helm/v2-alpha
```

2. See that a chart was generated under 'dist/chart', and users
can obtain this solution from there.

**NOTE:** If you change the project, you need to update the Helm Chart
using the same command above to sync the latest changes. Furthermore,
if you create webhooks, you need to use the above command with
the '--force' flag and manually ensure that any custom configuration
previously added to 'dist/chart/values.yaml' or 'dist/chart/manager/manager.yaml'
is manually re-applied afterwards.

## Contributing
// TODO(user): Add detailed information on how you would like others to contribute to this project

**NOTE:** Run `make help` for more information on all potential `make` targets

More information can be found via the [Kubebuilder Documentation](https://book.kubebuilder.io/introduction.html)

## License

Copyright 2026.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.


## R-1: reserve model

`AIPublication.spec.backends` accepts up to two distinct Service/model pairs in
priority order; omission keeps the original single-Service publication. The
controller owns both Envoy pairs and a health/retry policy, and removes obsolete
backup resources when returning to one backend. The image now includes both
SmolLM2 models as well as Qwen. The UI displays primary and backup in order.

See [extra requirements and validation](docs/EXTRA_VALIDATION.md) for image build,
load, deployment, `make smoke-routing`, and cleanup. The same public alias must
produce 360M → 135M → 360M responses. Envtest alone does not establish failover.

## L-1: team token budgets (opt-in)

After the base scenario and R-1, run `make enable-team-limits` in the dedicated lab.
This installs Redis, enables Envoy's rate limit service, and requires a signed JWT
on the **whole Gateway**. Team budgets are shared across publications: `team-a`
gets 10 total tokens/minute, `team-b` gets 1000. A completed response may exceed the
remaining budget; the next request receives 429 until the next minute.

```bash
export LAB_KUBECONFIG="$PWD/.build/kubeconfig"
source scripts/lab-env.sh
make enable-team-limits
kubectl create -f deploy/team-limits/stub.yaml
# Open the Gateway tunnel as described in docs/FULL_STACK_CHECK.md.
make smoke-team-limits
export TEAM_TOKEN="$(make -s team-token TEAM=team-b)"
source scripts/ask-gateway.sh
ask_gateway team-a/p5-qwen -f
```

Use a valid team-b token for base routing, failover and unknown-alias checks after
enablement. `make smoke-team-limits` verifies authorization, team membership,
16-token responses followed by 429 on both routes, team-b independence and minute
renewal. The Playground can send a JWT kept only in memory through Vite's existing
`/gateway` proxy. Kubernetes CRUD does not require this Gateway token.

See [EXTRA_VALIDATION.md](docs/EXTRA_VALIDATION.md) for all requirements, current
results, version pins, issuer settings, fixture preparation and cleanup. Live
acceptance remains unverified where kind cannot start; successful envtest/status
checks do not demonstrate model traffic. `make test-integration ENVTEST_K8S_VERSION=1.34.1`
adds schema/reconcile checks using the pinned published Envoy Helm CRDs (requires
Helm 3), without contacting an ambient Kubernetes cluster.
