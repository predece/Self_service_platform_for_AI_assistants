package envoy

import (
	ai "github.com/envoyproxy/ai-gateway/api/v1beta1"
	gw "sigs.k8s.io/gateway-api/apis/v1"
)

// Route builds one public alias for all targets in priority order.
func (cfg Config) Route(namespace, name string, targets []Target) ai.AIGatewayRouteSpec {
	refs := make([]ai.AIGatewayRouteRuleBackendRef, len(targets))
	for i, b := range targets {
		refs[i] = ai.AIGatewayRouteRuleBackendRef{
			Name: b.Name, ModelNameOverride: b.ModelName,
			Weight: new(int32(1)), Priority: new(uint32(i)),
		}
	}
	parent := gw.ParentReference{
		Group: new(gw.Group(gw.GroupName)), Kind: new(gw.Kind("Gateway")),
		Name: gw.ObjectName(cfg.GatewayName), Namespace: new(gw.Namespace(cfg.GatewayNamespace)),
		SectionName: new(gw.SectionName("http")),
	}
	match := gw.HTTPHeaderMatch{
		Type: new(gw.HeaderMatchExact), Name: "x-ai-eg-model", Value: namespace + "/" + name,
	}
	return ai.AIGatewayRouteSpec{
		ParentRefs: []gw.ParentReference{parent},
		LLMRequestCosts: []ai.LLMRequestCost{{
			MetadataKey: "team_total_tokens", Type: ai.LLMRequestCostTypeTotalToken,
		}},
		Rules: []ai.AIGatewayRouteRule{{
			ModelsOwnedBy: new("Envoy AI Gateway"),
			Matches:       []ai.AIGatewayRouteRuleMatch{{Headers: []gw.HTTPHeaderMatch{match}}},
			BackendRefs:   refs,
		}},
	}
}
