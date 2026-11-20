# P-2 — P-5: Kubebuilder implementation bundle

These files are intended as a starting point for the existing `ai-self-service` repo.

1. **Back up** the existing `internal/controller/aipublication_controller.go` before replacing it.
2. Check your `go.mod` module path. The example imports `github.com/alex/ai-self-service`; change both module imports in the controller if needed.
3. Copy `internal/platform/serviceport.go` and `internal/controller/aipublication_controller.go` into your project.
4. Ensure `api/v1alpha1/aipublication_types.go` uses `Status.Conditions []metav1.Condition` and `Spec.ModelName string`, and its `AIPublication` root is registered in the Scheme.
5. Ensure `cmd/main.go` registers this reconciler with `SetupWithManager(mgr)`, and remove obsolete unused imports.
6. Add RBAC markers (see below), then `go fmt ./... && make generate && make manifests && go build ./...`.
7. Install *official* compatible Envoy Gateway and Envoy AI Gateway/Agent Router CRDs in your kind cluster before running the controller.

RBAC markers to place above the reconciler type:

```go
// +kubebuilder:rbac:groups=ai.platform.io,resources=aipublications,verbs=get;list;watch
// +kubebuilder:rbac:groups=ai.platform.io,resources=aipublications/status,verbs=get;patch;update
// +kubebuilder:rbac:groups=gateway.envoyproxy.io,resources=backends,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=aigateway.envoyproxy.io,resources=aiservicebackends;aigatewayroutes,verbs=get;list;watch;create;update;patch;delete
```

**Note**: This reproduces P-2 to P-5 core resource reconciliation, but it is not a complete Envoy installation. It is untested against your local Kubebuilder version and runtime, since your local `ai-self-service` source was not included in the supplied archives. The mentor provides the specification and `deploy` manifests, not the full executable reference source or the `make up` build scripts.

`ServicePort(namespace,name) = 20000 + CRC32(namespace+"/"+name) % 10000`, inferred and independently cross-checked against all three port examples in the supplied mentor materials. Your teammate should use *the same implementation* for W-3.
