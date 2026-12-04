package controller

import (
	"context"
	"strings"

	aiv1alpha1 "github.com/alex/ai-self-service/api/v1alpha1"
	"github.com/alex/ai-self-service/internal/platform"
	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	apimeta "k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
)

const (
	routingNamespace     = "default"
	routingDefaultModel  = "qwen2.5:0.5b"
	routingHoldFinalizer = "test.ai.platform.io/hold"
)

func failoverBackends() []aiv1alpha1.PublicationBackend {
	return []aiv1alpha1.PublicationBackend{
		{ServiceName: "chat-main", ModelName: "smollm2:360m-instruct-q4_0"},
		{ServiceName: "chat-backup", ModelName: "smollm2:135m-instruct-q4_0"},
	}
}

type deleteRaceClient struct {
	client.Client
	beforeDelete func()
}

func (c *deleteRaceClient) Delete(ctx context.Context, obj client.Object, opts ...client.DeleteOption) error {
	if c.beforeDelete != nil {
		f := c.beforeDelete
		c.beforeDelete = nil
		f()
	}
	return c.Client.Delete(ctx, obj, opts...)
}

var _ = Describe("R-1 routing", func() {
	var p *aiv1alpha1.AIPublication
	var r *AIPublicationReconciler
	var key client.ObjectKey
	BeforeEach(func() {
		p = &aiv1alpha1.AIPublication{ObjectMeta: metav1.ObjectMeta{GenerateName: "routing-", Namespace: routingNamespace}, Spec: aiv1alpha1.PublicationSpec{Backends: failoverBackends()}}
		Expect(k8sClient.Create(ctx, p)).To(Succeed())
		key = client.ObjectKeyFromObject(p)
		r = &AIPublicationReconciler{Client: k8sClient, APIReader: k8sClient, Scheme: k8sClient.Scheme()}
	})
	AfterEach(func() {
		for _, gvk := range []schema.GroupVersionKind{backendGVK, aiBackendGVK, aiRouteGVK, trafficPolicyGVK} {
			for _, name := range []string{p.Name, p.Name + ".backup"} {
				obj := envoyObject(gvk)
				if k8sClient.Get(ctx, client.ObjectKey{Namespace: p.Namespace, Name: name}, obj) == nil {
					obj.SetFinalizers(nil)
					Expect(k8sClient.Update(ctx, obj)).To(Succeed())
					Expect(client.IgnoreNotFound(k8sClient.Delete(ctx, obj))).To(Succeed())
				}
			}
		}
		Expect(client.IgnoreNotFound(k8sClient.Delete(ctx, p))).To(Succeed())
	})
	reconcile := func() {
		_, err := r.Reconcile(ctx, ctrl.Request{NamespacedName: key})
		Expect(err).NotTo(HaveOccurred())
		Expect(k8sClient.Get(ctx, key, p)).To(Succeed())
	}
	It("supports a 63-character publication name including its suffixed backup children", func() {
		Expect(k8sClient.Delete(ctx, p)).To(Succeed())
		p = &aiv1alpha1.AIPublication{
			ObjectMeta: metav1.ObjectMeta{Name: strings.Repeat("r", 63), Namespace: routingNamespace},
			Spec:       aiv1alpha1.PublicationSpec{Backends: failoverBackends()},
		}
		Expect(k8sClient.Create(ctx, p)).To(Succeed())
		key = client.ObjectKeyFromObject(p)
		reconcile()
		for _, gvk := range []schema.GroupVersionKind{backendGVK, aiBackendGVK} {
			Expect(k8sClient.Get(ctx, client.ObjectKey{Namespace: p.Namespace, Name: p.Name + ".backup"}, envoyObject(gvk))).To(Succeed())
		}
	})
	It("creates priorities, DNS, ServicePorts, per-backend models and the specified retry/health policy", func() {
		reconcile()
		for _, res := range publicationResources(p) {
			obj := envoyObject(res.gvk)
			Expect(k8sClient.Get(ctx, client.ObjectKey{Name: res.name, Namespace: p.Namespace}, obj)).To(Succeed())
			Expect(metav1.GetControllerOf(obj).UID).To(Equal(p.UID))
		}
		b := envoyObject(backendGVK)
		Expect(k8sClient.Get(ctx, key, b)).To(Succeed())
		endpoints, _, _ := unstructured.NestedSlice(b.Object, "spec", "endpoints")
		Expect(endpoints[0].(map[string]any)["fqdn"]).To(Equal(map[string]any{"hostname": "chat-main.default.svc.cluster.local", "port": int64(platform.ServicePort(routingNamespace, "chat-main"))}))
		route := envoyObject(aiRouteGVK)
		Expect(k8sClient.Get(ctx, key, route)).To(Succeed())
		rules, _, _ := unstructured.NestedSlice(route.Object, "spec", "rules")
		rule := rules[0].(map[string]any)
		Expect(rule["backendRefs"]).To(Equal([]any{
			map[string]any{publicationNameField: p.Name, "modelNameOverride": p.Spec.Backends[0].ModelName, "weight": int64(1), "priority": int64(0)},
			map[string]any{publicationNameField: p.Name + ".backup", "modelNameOverride": p.Spec.Backends[1].ModelName, "weight": int64(1), "priority": int64(1)},
		}))
		Expect(rule["matches"].([]any)[0].(map[string]any)["headers"].([]any)[0].(map[string]any)["value"]).To(Equal("default/" + p.Name))
		policy := envoyObject(trafficPolicyGVK)
		Expect(k8sClient.Get(ctx, key, policy)).To(Succeed())
		active, _, _ := unstructured.NestedMap(policy.Object, "spec", "healthCheck", "active")
		Expect(active).To(Equal(map[string]any{"type": "HTTP", "interval": "5s", "timeout": "1s", "unhealthyThreshold": int64(2), "healthyThreshold": int64(1), "http": map[string]any{"path": "/api/version", "expectedStatuses": []any{int64(200)}, "protocol": "Auto"}}))
		retry, _, _ := unstructured.NestedMap(policy.Object, "spec", "retry")
		Expect(retry).To(Equal(map[string]any{"numAttemptsPerPriority": int64(1), "numRetries": int64(1), "retryOn": map[string]any{"triggers": []any{"connect-failure", "retriable-status-codes"}, "httpStatusCodes": []any{int64(500), int64(502), int64(503), int64(504)}}}))
		Expect(k8sClient.Get(ctx, key, p)).To(Succeed())
		Expect(apimeta.FindStatusCondition(p.Status.Conditions, "Configured").ObservedGeneration).To(Equal(p.Generation))
		// Read back the real API defaults and ensure a second reconcile makes no writes.
		versions := map[string]string{}
		for _, res := range publicationResources(p) {
			obj := envoyObject(res.gvk)
			Expect(k8sClient.Get(ctx, client.ObjectKey{Namespace: p.Namespace, Name: res.name}, obj)).To(Succeed())
			versions[res.gvk.Kind+res.name] = obj.GetResourceVersion()
		}
		rv := p.ResourceVersion
		reconcile()
		Expect(k8sClient.Get(ctx, key, p)).To(Succeed())
		Expect(p.ResourceVersion).To(Equal(rv))
		for _, res := range publicationResources(p) {
			obj := envoyObject(res.gvk)
			Expect(k8sClient.Get(ctx, client.ObjectKey{Namespace: p.Namespace, Name: res.name}, obj)).To(Succeed())
			Expect(obj.GetResourceVersion()).To(Equal(versions[res.gvk.Kind+res.name]))
		}
	})
	It("updates both ordered backends, removes obsolete owned resources and returns to the legacy single Service", func() {
		reconcile()
		p.Spec.Backends[0], p.Spec.Backends[1] = p.Spec.Backends[1], p.Spec.Backends[0]
		Expect(k8sClient.Update(ctx, p)).To(Succeed())
		reconcile()
		b := envoyObject(backendGVK)
		Expect(k8sClient.Get(ctx, key, b)).To(Succeed())
		endpoints, _, _ := unstructured.NestedSlice(b.Object, "spec", "endpoints")
		Expect(endpoints[0].(map[string]any)["fqdn"].(map[string]any)["hostname"]).To(Equal("chat-backup.default.svc.cluster.local"))
		p.Spec.Backends = p.Spec.Backends[:1]
		Expect(k8sClient.Update(ctx, p)).To(Succeed())
		reconcile()
		for _, gvk := range []schema.GroupVersionKind{backendGVK, aiBackendGVK} {
			Expect(apierrors.IsNotFound(k8sClient.Get(ctx, client.ObjectKey{Name: p.Name + ".backup", Namespace: p.Namespace}, envoyObject(gvk)))).To(BeTrue())
		}
		Expect(apierrors.IsNotFound(k8sClient.Get(ctx, key, envoyObject(trafficPolicyGVK)))).To(BeTrue())
		p.Spec.Backends = nil
		Expect(k8sClient.Update(ctx, p)).To(Succeed())
		reconcile()
		Expect(k8sClient.Get(ctx, key, b)).To(Succeed())
		endpoints, _, _ = unstructured.NestedSlice(b.Object, "spec", "endpoints")
		Expect(endpoints[0].(map[string]any)["fqdn"].(map[string]any)["hostname"]).To(Equal(p.Name + ".default.svc.cluster.local"))
	})
	DescribeTable("refuses policy adoption and reports Configured=False", func(owner string) {
		resources := publicationResources(p)
		res := resources[len(resources)-1]
		obj := envoyObject(trafficPolicyGVK)
		obj.SetName(p.Name)
		obj.SetNamespace(p.Namespace)
		Expect(unstructured.SetNestedMap(obj.Object, res.spec, "spec")).To(Succeed())
		if owner != "none" {
			Expect(controllerutil.SetControllerReference(p, obj, r.Scheme)).To(Succeed())
			refs := obj.GetOwnerReferences()
			refs[0].UID = "old-uid"
			if owner == "foreign" {
				refs[0].Name = "other"
			}
			obj.SetOwnerReferences(refs)
		}
		Expect(k8sClient.Create(ctx, obj)).To(Succeed())
		rv := obj.GetResourceVersion()
		_, err := r.Reconcile(ctx, ctrl.Request{NamespacedName: key})
		Expect(err).To(HaveOccurred())
		Expect(k8sClient.Get(ctx, key, obj)).To(Succeed())
		Expect(obj.GetResourceVersion()).To(Equal(rv))
		Expect(k8sClient.Get(ctx, key, p)).To(Succeed())
		Expect(apimeta.FindStatusCondition(p.Status.Conditions, "Configured").Status).To(Equal(metav1.ConditionFalse))
	}, Entry("unowned", "none"), Entry("foreign owner", "foreign"), Entry("old UID", "old"))
	It("protects obsolete objects replaced between the ownership read and delete", func() {
		reconcile()
		policy := envoyObject(trafficPolicyGVK)
		Expect(k8sClient.Get(ctx, key, policy)).To(Succeed())
		replacement := policy.DeepCopy()
		replacement.SetUID("")
		replacement.SetResourceVersion("")
		replacement.SetOwnerReferences(nil)
		r.Client = &deleteRaceClient{Client: k8sClient, beforeDelete: func() {
			Expect(k8sClient.Delete(ctx, policy)).To(Succeed())
			Expect(k8sClient.Create(ctx, replacement)).To(Succeed())
		}}
		p.Spec.Backends = nil
		Expect(k8sClient.Update(ctx, p)).To(Succeed())
		reconcile()
		Expect(k8sClient.Get(ctx, key, policy)).To(Succeed())
		Expect(policy.GetUID()).To(Equal(replacement.GetUID()))
	})
	It("does not report successful cleanup while an owned policy is terminating", func() {
		reconcile()
		policy := envoyObject(trafficPolicyGVK)
		Expect(k8sClient.Get(ctx, key, policy)).To(Succeed())
		policy.SetFinalizers([]string{routingHoldFinalizer})
		Expect(k8sClient.Update(ctx, policy)).To(Succeed())
		Expect(k8sClient.Delete(ctx, policy)).To(Succeed())
		p.Spec.Backends = nil
		Expect(k8sClient.Update(ctx, p)).To(Succeed())
		_, err := r.Reconcile(ctx, ctrl.Request{NamespacedName: key})
		Expect(err).To(HaveOccurred())
		Expect(k8sClient.Get(ctx, key, p)).To(Succeed())
		Expect(apimeta.FindStatusCondition(p.Status.Conditions, "Configured").Status).To(Equal(metav1.ConditionFalse))
	})
})

var _ = Describe("Publication API limits", func() {
	DescribeTable("validates name length", func(length int, valid bool) {
		p := &aiv1alpha1.AIPublication{ObjectMeta: metav1.ObjectMeta{Name: strings.Repeat("a", length), Namespace: routingNamespace}}
		err := k8sClient.Create(ctx, p, client.DryRunAll)
		if valid {
			Expect(err).NotTo(HaveOccurred())
		} else {
			Expect(apierrors.IsInvalid(err)).To(BeTrue())
		}
	}, Entry("63 characters", 63, true), Entry("64 characters", 64, false))
	DescribeTable("validates ordered backends without dropping fields", func(backends []aiv1alpha1.PublicationBackend, valid bool) {
		p := &aiv1alpha1.AIPublication{ObjectMeta: metav1.ObjectMeta{Name: "schema-routing", Namespace: routingNamespace}, Spec: aiv1alpha1.PublicationSpec{Backends: backends}}
		err := k8sClient.Create(ctx, p, client.DryRunAll)
		if valid {
			Expect(err).NotTo(HaveOccurred())
			Expect(p.Spec.Backends).To(Equal(backends))
		} else {
			Expect(apierrors.IsInvalid(err)).To(BeTrue())
		}
	}, Entry("legacy", nil, true), Entry("one explicit", failoverBackends()[:1], true), Entry("two", failoverBackends(), true), Entry("three", append(failoverBackends(), aiv1alpha1.PublicationBackend{ServiceName: "third", ModelName: routingDefaultModel}), false), Entry("duplicate", []aiv1alpha1.PublicationBackend{failoverBackends()[0], failoverBackends()[0]}, false), Entry("missing service", []aiv1alpha1.PublicationBackend{{ModelName: routingDefaultModel}}, false), Entry("invalid service", []aiv1alpha1.PublicationBackend{{ServiceName: "Other.ns", ModelName: routingDefaultModel}}, false), Entry("long service", []aiv1alpha1.PublicationBackend{{ServiceName: strings.Repeat("a", 64), ModelName: routingDefaultModel}}, false), Entry("missing model", []aiv1alpha1.PublicationBackend{{ServiceName: "a"}}, false), Entry("unsupported model", []aiv1alpha1.PublicationBackend{{ServiceName: "a", ModelName: "unsupported"}}, false))
	It("deep-copies the backend slice", func() {
		p := &aiv1alpha1.AIPublication{Spec: aiv1alpha1.PublicationSpec{Backends: failoverBackends()}}
		copy := p.DeepCopy()
		copy.Spec.Backends[0].ServiceName = "changed"
		Expect(p.Spec.Backends[0].ServiceName).To(Equal("chat-main"))
	})
})
