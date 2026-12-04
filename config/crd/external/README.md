# External schema fixtures

The three existing Backend/AIServiceBackend/AIGatewayRoute schema snapshots are retained.
`backendtrafficpolicies.gateway.envoyproxy.io.yaml` is the unmodified generated CRD from
Envoy Gateway **v1.10.0**, `charts/gateway-helm/charts/crds/crds/generated/`.
These are envtest fixtures; install the actual pinned controllers for traffic tests.

`securitypolicies.gateway.envoyproxy.io.yaml` is also copied unmodified from
Envoy Gateway v1.10.0 at the same upstream path. Its inclusion validates the JWT
and authorization manifest against the actual API schema, not a permissive stub.
