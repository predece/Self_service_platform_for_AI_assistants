# External schema fixtures

The three existing Backend/AIServiceBackend/AIGatewayRoute schema snapshots are retained.
`backendtrafficpolicies.gateway.envoyproxy.io.yaml` is the unmodified generated CRD from
Envoy Gateway **v1.10.0**, `charts/gateway-helm/charts/crds/crds/generated/`.
These are envtest fixtures; install the actual pinned controllers for traffic tests.

`securitypolicies.gateway.envoyproxy.io.yaml` is also copied unmodified from
Envoy Gateway v1.10.0 at the same upstream path. Its inclusion validates the JWT
and authorization manifest against the actual API schema, not a permissive stub.

When installing this directory in the isolated e2e cluster, use
`kubectl apply --server-side -f config/crd/external`. The official SecurityPolicy
schema is larger than Kubernetes' 256 KiB annotation limit; client-side apply
cannot store it in `kubectl.kubernetes.io/last-applied-configuration`. The envtest
suite verifies that rejection and successful server-side application using the
full schema.
