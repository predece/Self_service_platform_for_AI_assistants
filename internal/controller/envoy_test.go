package controller

import (
	ai "github.com/envoyproxy/ai-gateway/api/v1beta1"
	eg "github.com/envoyproxy/gateway/api/v1alpha1"
	. "github.com/onsi/gomega"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"sigs.k8s.io/controller-runtime/pkg/client"

	api "github.com/alex/ai-self-service/api/v1alpha1"
	"github.com/alex/ai-self-service/internal/envoy"
)

var (
	backendGVK       = eg.GroupVersion.WithKind("Backend")
	aiBackendGVK     = ai.SchemeGroupVersion.WithKind("AIServiceBackend")
	aiRouteGVK       = ai.SchemeGroupVersion.WithKind("AIGatewayRoute")
	trafficPolicyGVK = eg.GroupVersion.WithKind("BackendTrafficPolicy")
)

func envoyObject(gvk schema.GroupVersionKind) *unstructured.Unstructured {
	obj := &unstructured.Unstructured{}
	obj.SetGroupVersionKind(gvk)
	return obj
}

// Use the wire format to check what the API server actually stores.
func publicationFixtures(p *api.AIPublication) []*unstructured.Unstructured {
	cfg := envoy.DefaultConfig()
	targets := envoy.Targets(p)
	var objects []*unstructured.Unstructured
	add := func(gvk schema.GroupVersionKind, name string, src client.Object) {
		data, err := runtime.DefaultUnstructuredConverter.ToUnstructured(src)
		Expect(err).NotTo(HaveOccurred())
		obj := envoyObject(gvk)
		obj.SetName(name)
		obj.SetNamespace(p.Namespace)
		obj.Object["spec"] = data["spec"]
		objects = append(objects, obj)
	}
	for _, t := range targets {
		add(backendGVK, t.Name, &eg.Backend{Spec: cfg.Backend(p.Namespace, t.ServiceName)})
		add(aiBackendGVK, t.Name, &ai.AIServiceBackend{Spec: envoy.AIBackend(t.Name)})
	}
	add(aiRouteGVK, p.Name, &ai.AIGatewayRoute{Spec: cfg.Route(p.Namespace, p.Name, targets)})
	if len(targets) == 2 {
		add(trafficPolicyGVK, p.Name, &eg.BackendTrafficPolicy{Spec: envoy.FailoverPolicy(p.Name)})
	}
	return objects
}
