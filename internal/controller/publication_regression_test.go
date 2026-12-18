package controller

import (
	"context"
	"fmt"

	aiv1alpha1 "github.com/alex/ai-self-service/api/v1alpha1"
	"github.com/alex/ai-self-service/internal/envoy"
	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
	apimeta "k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
)

const alternatePublicationModel = "smollm2:135m-instruct-q4_0"

// Hooks interleave genuine API writes at the race boundary, without simulating conflicts.
type publicationRaceClient struct {
	client.Client
	afterCreate  func()
	beforePatch  func()
	beforeUpdate func()
	patches      int
	conflicts    int
}

func (c *publicationRaceClient) Create(ctx context.Context, obj client.Object, opts ...client.CreateOption) error {
	err := c.Client.Create(ctx, obj, opts...)
	if err == nil && c.afterCreate != nil {
		hook := c.afterCreate
		c.afterCreate = nil
		hook()
	}
	return err
}
func (c *publicationRaceClient) Update(ctx context.Context, obj client.Object, opts ...client.UpdateOption) error {
	if c.beforeUpdate != nil {
		hook := c.beforeUpdate
		c.beforeUpdate = nil
		hook()
	}
	return c.Client.Update(ctx, obj, opts...)
}
func (c *publicationRaceClient) Status() client.SubResourceWriter {
	return &publicationRaceWriter{SubResourceWriter: c.Client.Status(), parent: c}
}

type publicationRaceWriter struct {
	client.SubResourceWriter
	parent *publicationRaceClient
}

func (w *publicationRaceWriter) Patch(ctx context.Context, obj client.Object, patch client.Patch, opts ...client.SubResourcePatchOption) error {
	w.parent.patches++
	if w.parent.beforePatch != nil {
		hook := w.parent.beforePatch
		w.parent.beforePatch = nil
		hook()
	}
	err := w.SubResourceWriter.Patch(ctx, obj, patch, opts...)
	if err != nil {
		w.parent.conflicts++
	}
	return err
}

var _ = Describe("Publication regression", func() {
	var p *aiv1alpha1.AIPublication
	var r *AIPublicationReconciler
	var c *publicationRaceClient
	var key client.ObjectKey
	BeforeEach(func() {
		p = &aiv1alpha1.AIPublication{Name: "publication-regression", Namespace: "default"}
		Expect(k8sClient.Create(ctx, p)).To(Succeed())
		key = client.ObjectKeyFromObject(p)
		c = &publicationRaceClient{Client: k8sClient}
		r = &AIPublicationReconciler{Gateway: envoy.DefaultConfig(), Client: c, APIReader: k8sClient, Scheme: k8sClient.Scheme()}
	})
	AfterEach(func() {
		for _, gvk := range []schema.GroupVersionKind{backendGVK, aiBackendGVK, aiRouteGVK} {
			obj := envoyObject(gvk)
			if err := k8sClient.Get(ctx, key, obj); err == nil {
				obj.SetFinalizers(nil)
				Expect(k8sClient.Update(ctx, obj)).To(Succeed())
				Expect(client.IgnoreNotFound(k8sClient.Delete(ctx, obj))).To(Succeed())
			}
		}
		current := &aiv1alpha1.AIPublication{}
		if err := k8sClient.Get(ctx, key, current); err == nil {
			current.Finalizers = nil
			Expect(k8sClient.Update(ctx, current)).To(Succeed())
			Expect(client.IgnoreNotFound(k8sClient.Delete(ctx, current))).To(Succeed())
		}
	})
	reconcile := func(r *AIPublicationReconciler, key client.ObjectKey) ctrl.Result {
		result, err := r.Reconcile(ctx, ctrl.Request{NamespacedName: key})
		Expect(err).NotTo(HaveOccurred())
		return result
	}
	DescribeTable("does not confirm a different publication after applying children", func(change string) {
		c.afterCreate = func() {
			latest := &aiv1alpha1.AIPublication{}
			Expect(k8sClient.Get(ctx, key, latest)).To(Succeed())
			switch change {
			case "generation":
				latest.Spec.ModelName = alternatePublicationModel
				Expect(k8sClient.Update(ctx, latest)).To(Succeed())
			case "uid":
				Expect(k8sClient.Delete(ctx, latest)).To(Succeed())
				replacement := &aiv1alpha1.AIPublication{Name: key.Name, Namespace: key.Namespace}
				Expect(k8sClient.Create(ctx, replacement)).To(Succeed())
				Expect(replacement.UID).NotTo(Equal(p.UID))
			case "deletion":
				latest.Finalizers = []string{"test.ai.platform.io/hold"}
				Expect(k8sClient.Update(ctx, latest)).To(Succeed())
				Expect(k8sClient.Delete(ctx, latest)).To(Succeed())
			}
		}
		result := reconcile(r, key)
		current := &aiv1alpha1.AIPublication{}
		Expect(k8sClient.Get(ctx, key, current)).To(Succeed())
		Expect(apimeta.FindStatusCondition(current.Status.Conditions, "Configured")).To(BeNil())
		Expect(c.patches).To(BeZero())
		Expect(result.RequeueAfter).To(BeNumerically(">", 0))
		if change == "generation" {
			reconcile(r, key)
			Expect(k8sClient.Get(ctx, key, current)).To(Succeed())
			Expect(apimeta.FindStatusCondition(current.Status.Conditions, "Configured").ObservedGeneration).To(Equal(current.Generation))
		}
	}, Entry("new generation", "generation"), Entry("replacement UID", "uid"), Entry("deletion timestamp", "deletion"))

	It("retains the publication schema, backend references and model alias contract", func() {
		invalid := &aiv1alpha1.AIPublication{Name: "invalid.name", Namespace: p.Namespace}
		Expect(k8sClient.Create(ctx, invalid, client.DryRunAll)).NotTo(Succeed())
		reconcile(r, key)
		aiBackend := envoyObject(aiBackendGVK)
		Expect(k8sClient.Get(ctx, key, aiBackend)).To(Succeed())
		schemaName, _, err := unstructured.NestedString(aiBackend.Object, "spec", "schema", fieldName)
		Expect(err).NotTo(HaveOccurred())
		Expect(schemaName).To(Equal("OpenAI"))
		ref, _, err := unstructured.NestedMap(aiBackend.Object, "spec", "backendRef")
		Expect(err).NotTo(HaveOccurred())
		Expect(ref).To(Equal(map[string]any{fieldName: p.Name, "kind": "Backend", "group": backendGVK.Group}))
		route := envoyObject(aiRouteGVK)
		Expect(k8sClient.Get(ctx, key, route)).To(Succeed())
		rules, _, err := unstructured.NestedSlice(route.Object, "spec", "rules")
		Expect(err).NotTo(HaveOccurred())
		rule := rules[0].(map[string]any)
		backend := rule["backendRefs"].([]any)[0].(map[string]any)
		Expect(backend["modelNameOverride"]).To(Equal("qwen2.5:0.5b"))
		match := rule["matches"].([]any)[0].(map[string]any)
		header := match["headers"].([]any)[0].(map[string]any)
		Expect(header["value"]).To(Equal(p.Namespace + "/" + p.Name))
		Expect(k8sClient.Get(ctx, key, p)).To(Succeed())
		p.Spec.ModelName = alternatePublicationModel
		Expect(k8sClient.Update(ctx, p)).To(Succeed())
		reconcile(r, key)
		Expect(k8sClient.Get(ctx, key, route)).To(Succeed())
		rules, _, err = unstructured.NestedSlice(route.Object, "spec", "rules")
		Expect(err).NotTo(HaveOccurred())
		rule = rules[0].(map[string]any)
		backend = rule["backendRefs"].([]any)[0].(map[string]any)
		Expect(backend["modelNameOverride"]).To(Equal(p.Spec.ModelName))
	})

	It("retries a status conflict, preserves another condition and avoids redundant writes", func() {
		c.beforePatch = func() {
			current := &aiv1alpha1.AIPublication{}
			Expect(k8sClient.Get(ctx, key, current)).To(Succeed())
			apimeta.SetStatusCondition(&current.Status.Conditions, metav1.Condition{Type: "Other", Status: metav1.ConditionTrue, Reason: "ConcurrentWriter", Message: "Preserve me"})
			Expect(k8sClient.Status().Update(ctx, current)).To(Succeed())
		}
		reconcile(r, key)
		Expect(c.conflicts).To(Equal(1))
		Expect(c.patches).To(Equal(2))
		current := &aiv1alpha1.AIPublication{}
		Expect(k8sClient.Get(ctx, key, current)).To(Succeed())
		Expect(apimeta.FindStatusCondition(current.Status.Conditions, "Other")).NotTo(BeNil())
		version := current.ResourceVersion
		Expect(reconcile(r, key)).To(BeZero())
		Expect(k8sClient.Get(ctx, key, current)).To(Succeed())
		Expect(current.ResourceVersion).To(Equal(version))
		Expect(c.patches).To(Equal(2))
	})

	It("skips a new generation introduced between reading and patching status", func() {
		c.beforePatch = func() {
			current := &aiv1alpha1.AIPublication{}
			Expect(k8sClient.Get(ctx, key, current)).To(Succeed())
			current.Spec.ModelName = alternatePublicationModel
			Expect(k8sClient.Update(ctx, current)).To(Succeed())
		}
		reconcile(r, key)
		Expect(c.conflicts).To(Equal(1))
		current := &aiv1alpha1.AIPublication{}
		Expect(k8sClient.Get(ctx, key, current)).To(Succeed())
		Expect(apimeta.FindStatusCondition(current.Status.Conditions, "Configured")).To(BeNil())
		reconcile(r, key)
		Expect(k8sClient.Get(ctx, key, current)).To(Succeed())
		Expect(apimeta.FindStatusCondition(current.Status.Conditions, "Configured").ObservedGeneration).To(Equal(current.Generation))
	})

	It("defaults the model when spec is omitted", func() {
		obj := envoyObject(aiv1alpha1.GroupVersion.WithKind("AIPublication"))
		obj.SetName("missing-spec")
		obj.SetNamespace("default")
		Expect(k8sClient.Create(ctx, obj, client.DryRunAll)).To(Succeed())
		model, found, err := unstructured.NestedString(obj.Object, "spec", "modelName")
		Expect(err).NotTo(HaveOccurred())
		Expect(found).To(BeTrue())
		Expect(model).To(Equal(routingDefaultModel))
	})
	for _, gvk := range []schema.GroupVersionKind{backendGVK, aiBackendGVK, aiRouteGVK} {
		DescribeTable(fmt.Sprintf("refuses to adopt %s", gvk.Kind), func(owner string) {
			var obj *unstructured.Unstructured
			for _, res := range publicationFixtures(p) {
				if res.GroupVersionKind() == gvk {
					obj = res
					break
				}
			}
			Expect(obj).NotTo(BeNil())
			if owner != "none" {
				Expect(controllerutil.SetControllerReference(p, obj, r.Scheme)).To(Succeed())
				refs := obj.GetOwnerReferences()
				switch owner {
				case "other":
					refs[0].Name = "foreign"
					refs[0].UID = "foreign-uid"
				case "old":
					refs[0].UID = "previous-uid"
				case "wrong-kind":
					refs[0].Kind = "AIWorkload"
				case "deleting":
					obj.SetFinalizers([]string{"test.ai.platform.io/hold"})
				}
				obj.SetOwnerReferences(refs)
			}
			Expect(k8sClient.Create(ctx, obj)).To(Succeed())
			if owner == "deleting" {
				Expect(k8sClient.Delete(ctx, obj)).To(Succeed())
			}
			Expect(k8sClient.Get(ctx, key, obj)).To(Succeed())
			before := obj.DeepCopy()
			_, err := r.Reconcile(ctx, ctrl.Request{NamespacedName: key})
			Expect(err).To(HaveOccurred())
			Expect(k8sClient.Get(ctx, key, obj)).To(Succeed())
			Expect(obj.Object).To(Equal(before.Object))
			current := &aiv1alpha1.AIPublication{}
			Expect(k8sClient.Get(ctx, key, current)).To(Succeed())
			condition := apimeta.FindStatusCondition(current.Status.Conditions, "Configured")
			Expect(condition.Status).To(Equal(metav1.ConditionFalse))
			Expect(condition.Reason).To(Equal("ReconcileError"))
		}, Entry("unowned", "none"), Entry("foreign owner", "other"), Entry("previous UID", "old"), Entry("wrong kind", "wrong-kind"), Entry("deleting object", "deleting"))
	}

	It("updates its Backend in place, retries conflicts and keeps API defaults and metadata", func() {
		reconcile(r, key)
		backend := envoyObject(backendGVK)
		Expect(k8sClient.Get(ctx, key, backend)).To(Succeed())
		uid := backend.GetUID()
		Expect(unstructured.SetNestedSlice(backend.Object, []any{map[string]any{"fqdn": map[string]any{"hostname": "changed.example", "port": int64(80)}}}, "spec", "endpoints")).To(Succeed())
		Expect(k8sClient.Update(ctx, backend)).To(Succeed())
		c.beforeUpdate = func() {
			current := envoyObject(backendGVK)
			Expect(k8sClient.Get(ctx, key, current)).To(Succeed())
			current.SetAnnotations(map[string]string{"concurrent": "keep"})
			Expect(k8sClient.Update(ctx, current)).To(Succeed())
		}
		reconcile(r, key)
		Expect(k8sClient.Get(ctx, key, backend)).To(Succeed())
		Expect(backend.GetUID()).To(Equal(uid))
		Expect(backend.GetAnnotations()).To(HaveKeyWithValue("concurrent", "keep"))
		version := backend.GetResourceVersion()
		reconcile(r, key)
		Expect(k8sClient.Get(ctx, key, backend)).To(Succeed())
		Expect(backend.GetResourceVersion()).To(Equal(version))
	})
})
