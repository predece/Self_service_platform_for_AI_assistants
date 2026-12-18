package controller

import (
	"context"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"

	aiv1alpha1 "github.com/alex/ai-self-service/api/v1alpha1"
	"github.com/alex/ai-self-service/internal/envoy"
	"github.com/alex/ai-self-service/internal/platform"

	apimeta "k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"

	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/reconcile"
)

var _ = Describe("AIPublication Controller", func() {
	const (
		resourceName      = "test-publication"
		resourceNamespace = "default"
		modelName         = "qwen2.5:0.5b"
	)

	ctx := context.Background()

	key := types.NamespacedName{
		Name:      resourceName,
		Namespace: resourceNamespace,
	}

	var controllerReconciler *AIPublicationReconciler
	var publication *aiv1alpha1.AIPublication

	BeforeEach(func() {
		publication = &aiv1alpha1.AIPublication{
			Name:      resourceName,
			Namespace: resourceNamespace,
		}

		publication.Spec.ModelName = modelName
		Expect(
			k8sClient.Create(ctx, publication),
		).To(Succeed())

		controllerReconciler = &AIPublicationReconciler{
			Gateway:   envoy.DefaultConfig(),
			Client:    k8sClient,
			APIReader: k8sClient,
			Scheme:    k8sClient.Scheme(),
		}
	})

	AfterEach(func() {
		for _, obj := range publicationFixtures(publication) {
			Expect(client.IgnoreNotFound(k8sClient.Delete(ctx, obj))).To(Succeed())
		}

		Expect(
			client.IgnoreNotFound(
				k8sClient.Delete(ctx, publication),
			),
		).To(Succeed())
	})

	It("creates Backend, AIServiceBackend and AIGatewayRoute", func() {
		_, err := controllerReconciler.Reconcile(
			ctx,
			reconcile.Request{
				NamespacedName: key,
			},
		)

		Expect(err).NotTo(HaveOccurred())

		backend := envoyObject(backendGVK)
		aiBackend := envoyObject(aiBackendGVK)
		route := envoyObject(aiRouteGVK)

		Expect(
			k8sClient.Get(ctx, key, backend),
		).To(Succeed())

		Expect(
			k8sClient.Get(ctx, key, aiBackend),
		).To(Succeed())

		Expect(
			k8sClient.Get(ctx, key, route),
		).To(Succeed())

		for _, obj := range []*unstructured.Unstructured{
			backend,
			aiBackend,
			route,
		} {
			owner := metav1.GetControllerOf(obj)

			Expect(owner).NotTo(BeNil())
			Expect(owner.Kind).To(Equal("AIPublication"))
			Expect(owner.Name).To(Equal(resourceName))
			Expect(owner.UID).To(Equal(publication.UID))
		}
	})

	It("configures the correct backend hostname and port", func() {
		_, err := controllerReconciler.Reconcile(
			ctx,
			reconcile.Request{
				NamespacedName: key,
			},
		)

		Expect(err).NotTo(HaveOccurred())

		backend := envoyObject(backendGVK)

		Expect(
			k8sClient.Get(ctx, key, backend),
		).To(Succeed())

		endpoints, found, err := unstructured.NestedSlice(
			backend.Object,
			"spec",
			"endpoints",
		)

		Expect(err).NotTo(HaveOccurred())
		Expect(found).To(BeTrue())
		Expect(endpoints).To(HaveLen(1))

		endpoint := endpoints[0].(map[string]any)
		fqdn := endpoint["fqdn"].(map[string]any)

		Expect(fqdn["hostname"]).To(Equal(
			resourceName + "." +
				resourceNamespace +
				".svc.cluster.local",
		))

		Expect(fqdn["port"]).To(Equal(
			int64(platform.ServicePort(
				resourceNamespace,
				resourceName,
			)),
		))
	})

	It("sets Configured=True for the current generation", func() {
		_, err := controllerReconciler.Reconcile(
			ctx,
			reconcile.Request{
				NamespacedName: key,
			},
		)

		Expect(err).NotTo(HaveOccurred())

		current := &aiv1alpha1.AIPublication{}

		Expect(
			k8sClient.Get(ctx, key, current),
		).To(Succeed())

		condition := apimeta.FindStatusCondition(
			current.Status.Conditions,
			"Configured",
		)

		Expect(condition).NotTo(BeNil())

		Expect(condition.Status).To(Equal(
			metav1.ConditionTrue,
		))

		Expect(condition.ObservedGeneration).To(Equal(
			current.Generation,
		))
	})

	It("recreates a deleted AIGatewayRoute", func() {
		_, err := controllerReconciler.Reconcile(
			ctx,
			reconcile.Request{
				NamespacedName: key,
			},
		)

		Expect(err).NotTo(HaveOccurred())

		route := envoyObject(aiRouteGVK)

		Expect(
			k8sClient.Get(ctx, key, route),
		).To(Succeed())

		oldUID := route.GetUID()

		Expect(
			k8sClient.Delete(ctx, route),
		).To(Succeed())

		_, err = controllerReconciler.Reconcile(
			ctx,
			reconcile.Request{
				NamespacedName: key,
			},
		)

		Expect(err).NotTo(HaveOccurred())

		restoredRoute := envoyObject(aiRouteGVK)

		Expect(
			k8sClient.Get(ctx, key, restoredRoute),
		).To(Succeed())

		Expect(restoredRoute.GetUID()).NotTo(Equal(oldUID))

		owner := metav1.GetControllerOf(restoredRoute)

		Expect(owner).NotTo(BeNil())
		Expect(owner.UID).To(Equal(publication.UID))
	})
})
