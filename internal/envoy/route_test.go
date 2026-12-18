package envoy

import (
	"testing"

	api "github.com/alex/ai-self-service/api/v1alpha1"
)

const testAlias = "chat"

func TestSingleModel(t *testing.T) {
	cfg := DefaultConfig()
	var p api.AIPublication
	p.Name, p.Namespace = testAlias, "team-a"
	p.Spec.ModelName = "smollm2:135m-instruct-q4_0"
	targets := Targets(&p)
	if len(targets) != 1 || targets[0].ServiceName != p.Name || targets[0].ModelName != p.Spec.ModelName {
		t.Fatalf("unexpected single target: %+v", targets)
	}
	ref := AIBackend(p.Name).BackendRef
	if ref.Name != testAlias || ref.Kind == nil || *ref.Kind != "Backend" {
		t.Fatalf("invalid backend reference: %+v", ref)
	}
	route := cfg.Route(p.Namespace, p.Name, targets)
	if route.Rules[0].BackendRefs[0].ModelNameOverride != p.Spec.ModelName {
		t.Fatal("route ignored spec.modelName")
	}
}

func TestExplicitBackendsAndCustomGateway(t *testing.T) {
	cfg := Config{GatewayName: "edge", GatewayNamespace: "infra", ClusterDomain: "example.org"}
	var p api.AIPublication
	p.Name, p.Namespace = testAlias, "team-a"
	p.Spec.ModelName = "qwen2.5:0.5b"
	p.Spec.Backends = []api.PublicationBackend{
		{ServiceName: "primary", ModelName: "smollm2:360m-instruct-q4_0"},
		{ServiceName: "secondary", ModelName: "smollm2:135m-instruct-q4_0"},
	}
	targets := Targets(&p)
	backend := cfg.Backend(p.Namespace, targets[1].ServiceName)
	if got := backend.Endpoints[0].FQDN.Hostname; got != "secondary.team-a.svc.example.org" {
		t.Fatalf("unexpected DNS name %s", got)
	}
	route := cfg.Route(p.Namespace, p.Name, targets)
	parent := route.ParentRefs[0]
	if parent.Name != "edge" || parent.Namespace == nil || *parent.Namespace != "infra" {
		t.Fatalf("unexpected gateway: %+v", parent)
	}
	refs := route.Rules[0].BackendRefs
	if len(refs) != 2 || refs[1].Name != "chat.backup" {
		t.Fatalf("unexpected backends: %+v", refs)
	}
	for i, ref := range refs {
		if ref.ModelNameOverride != p.Spec.Backends[i].ModelName || ref.Priority == nil || *ref.Priority != uint32(i) {
			t.Fatalf("wrong model or priority at index %d", i)
		}
	}
	policy := FailoverPolicy(p.Name)
	if policy.TargetRefs[0].Name != testAlias || policy.MergeType == nil || *policy.MergeType != "StrategicMerge" {
		t.Fatal("failover policy must merge with the shared policy")
	}
}
