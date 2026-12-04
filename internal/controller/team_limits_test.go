package controller

import (
	"os"

	aiv1alpha1 "github.com/alex/ai-self-service/api/v1alpha1"
	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/yaml"
)

var _ = Describe("L-1 token budgets", func() {
	It("persists TotalToken metadata on single and failover routes", func() {
		for _, backends := range [][]aiv1alpha1.PublicationBackend{nil, failoverBackends()} {
			p := &aiv1alpha1.AIPublication{ObjectMeta: metav1.ObjectMeta{Name: "cost-route", Namespace: routingNamespace}, Spec: aiv1alpha1.PublicationSpec{Backends: backends}}
			for _, res := range publicationResources(p) {
				if res.gvk != aiRouteGVK {
					continue
				}
				obj := envoyObject(res.gvk)
				obj.SetName(p.Name)
				obj.SetNamespace(p.Namespace)
				Expect(unstructured.SetNestedMap(obj.Object, res.spec, "spec")).To(Succeed())
				Expect(k8sClient.Create(ctx, obj, client.DryRunAll)).To(Succeed())
				costs, found, err := unstructured.NestedSlice(obj.Object, "spec", "llmRequestCosts")
				Expect(err).NotTo(HaveOccurred())
				Expect(found).To(BeTrue())
				Expect(costs).To(Equal([]any{map[string]any{"metadataKey": "team_total_tokens", envoyTypeField: "TotalToken"}}))
			}
		}
	})
	loadPolicy := func(name string) *unstructured.Unstructured {
		data, err := os.ReadFile("../../deploy/team-limits/" + name + ".yaml")
		Expect(err).NotTo(HaveOccurred())
		obj := &unstructured.Unstructured{}
		Expect(yaml.Unmarshal(data, obj)).To(Succeed())
		Expect(obj.GetNamespace()).To(Equal("platform-system"))
		targets, _, _ := unstructured.NestedSlice(obj.Object, "spec", "targetRefs")
		Expect(targets).To(Equal([]any{map[string]any{envoyGroupField: "gateway.networking.k8s.io", envoyKindField: "Gateway", publicationNameField: "ai-gateway"}}))
		obj.SetNamespace(routingNamespace) // API schema dry-run; does not claim policy acceptance by Envoy.
		return obj
	}
	It("accepts the real Gateway budget schema and shares each team's response cost across routes", func() {
		obj := loadPolicy("team-token-limits")
		Expect(k8sClient.Create(ctx, obj, client.DryRunAll)).To(Succeed())
		rules, _, _ := unstructured.NestedSlice(obj.Object, "spec", "rateLimit", "global", "rules")
		Expect(rules).To(HaveLen(2))
		for i, team := range []string{"team-a", "team-b"} {
			rule := rules[i].(map[string]any)
			Expect(rule["shared"]).To(BeTrue())
			Expect(rule["limit"]).To(Equal(map[string]any{"requests": []int64{10, 1000}[i], "unit": "Minute"}))
			selector := rule["clientSelectors"].([]any)[0].(map[string]any)
			header := selector["headers"].([]any)[0].(map[string]any)
			Expect(header[publicationNameField]).To(Equal("x-ai-team"))
			Expect(header["value"]).To(Equal(team))
			Expect(header[envoyTypeField]).To(Equal("Exact"))
			Expect(rule["cost"]).To(Equal(map[string]any{
				"request":  map[string]any{"from": "Number", "number": int64(0)},
				"response": map[string]any{"from": "Metadata", "metadata": map[string]any{"namespace": "io.envoy.ai_gateway", "key": "team_total_tokens"}},
			}))
		}
		rules[0].(map[string]any)["cost"].(map[string]any)["response"].(map[string]any)["from"] = "Unrecognized"
		Expect(unstructured.SetNestedSlice(obj.Object, rules, "spec", "rateLimit", "global", "rules")).To(Succeed())
		Expect(apierrors.IsInvalid(k8sClient.Create(ctx, obj, client.DryRunAll))).To(BeTrue())
	})
	It("requires a verified JWT and explicit known-team membership before deriving the trusted header", func() {
		obj := loadPolicy("team-identity")
		Expect(k8sClient.Create(ctx, obj, client.DryRunAll)).To(Succeed())
		providers, _, _ := unstructured.NestedSlice(obj.Object, "spec", "jwt", "providers")
		Expect(providers).To(HaveLen(1))
		provider := providers[0].(map[string]any)
		identityData, err := os.ReadFile("../../deploy/team-limits/identity.json")
		Expect(err).NotTo(HaveOccurred())
		var identity map[string]any
		Expect(yaml.Unmarshal(identityData, &identity)).To(Succeed())
		Expect(provider["issuer"]).To(Equal(identity["issuer"]))
		Expect(provider["audiences"]).To(Equal([]any{identity["audience"]}))
		Expect(provider["claimToHeaders"]).To(Equal([]any{map[string]any{"claim": "team", "header": "x-ai-team"}}))
		Expect(provider["extractFrom"]).To(Equal(map[string]any{"headers": []any{map[string]any{publicationNameField: "Authorization", "valuePrefix": "Bearer "}}}))
		action, _, _ := unstructured.NestedString(obj.Object, "spec", "authorization", "defaultAction")
		Expect(action).To(Equal("Deny"))
		rules, _, _ := unstructured.NestedSlice(obj.Object, "spec", "authorization", "rules")
		jwt := rules[0].(map[string]any)["principal"].(map[string]any)["jwt"].(map[string]any)
		Expect(jwt["provider"]).To(Equal(provider[publicationNameField]))
		Expect(jwt["claims"]).To(Equal([]any{map[string]any{publicationNameField: "team", "valueType": "String", "values": []any{"team-a", "team-b"}}}))
		optional, _, _ := unstructured.NestedBool(obj.Object, "spec", "jwt", "optional")
		Expect(optional).To(BeFalse())
		failOpen, _, _ := unstructured.NestedBool(obj.Object, "spec", "jwt", "failOpen")
		Expect(failOpen).To(BeFalse())
	})
})
