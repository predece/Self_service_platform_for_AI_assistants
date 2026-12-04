package controller

import (
	"context"
	"os"
	"time"

	aiv1alpha1 "github.com/alex/ai-self-service/api/v1alpha1"
	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apimeta "k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/envtest"
	metricsserver "sigs.k8s.io/controller-runtime/pkg/metrics/server"
	"sigs.k8s.io/yaml"
)

const managerTestUser = "manager-regression"

var _ = Describe("Manager permissions and watches", func() {
	It("runs both controllers with generated RBAC and restores a deleted route via Owns", func() {
		// Use the same permissions as the Deployment's ServiceAccount, not envtest admin.
		role := &rbacv1.ClusterRole{}
		data, err := os.ReadFile("../../config/rbac/role.yaml")
		Expect(err).NotTo(HaveOccurred())
		Expect(yaml.Unmarshal(data, role)).To(Succeed())
		role.Name = managerTestUser
		Expect(k8sClient.Create(ctx, role)).To(Succeed())
		DeferCleanup(func() { Expect(k8sClient.Delete(ctx, role)).To(Succeed()) })
		user, err := testEnv.AddUser(envtest.User{Name: managerTestUser}, cfg)
		Expect(err).NotTo(HaveOccurred())
		binding := &rbacv1.ClusterRoleBinding{
			ObjectMeta: metav1.ObjectMeta{Name: role.Name},
			RoleRef:    rbacv1.RoleRef{APIGroup: rbacv1.GroupName, Kind: "ClusterRole", Name: role.Name},
			Subjects:   []rbacv1.Subject{{Kind: "User", Name: managerTestUser}},
		}
		Expect(k8sClient.Create(ctx, binding)).To(Succeed())
		DeferCleanup(func() { Expect(k8sClient.Delete(ctx, binding)).To(Succeed()) })
		ns := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{GenerateName: "manager-watch-"}}
		Expect(k8sClient.Create(ctx, ns)).To(Succeed())
		DeferCleanup(func() { Expect(k8sClient.Delete(ctx, ns)).To(Succeed()) })
		manager, err := ctrl.NewManager(user.Config(), ctrl.Options{
			Scheme: k8sClient.Scheme(), Metrics: metricsserver.Options{BindAddress: "0"}, HealthProbeBindAddress: "0",
		})
		Expect(err).NotTo(HaveOccurred())
		Expect((&AIWorkloadReconciler{Client: manager.GetClient(), APIReader: manager.GetAPIReader(), Scheme: manager.GetScheme(), ModelImage: "ollama-classroom:dev"}).SetupWithManager(manager)).To(Succeed())
		Expect((&AIPublicationReconciler{Client: manager.GetClient(), APIReader: manager.GetAPIReader(), Scheme: manager.GetScheme()}).SetupWithManager(manager)).To(Succeed())
		managerCtx, stop := context.WithCancel(ctx)
		stopped := make(chan error, 1)
		go func() { defer GinkgoRecover(); stopped <- manager.Start(managerCtx) }()
		DeferCleanup(func() { stop(); Eventually(stopped, 15*time.Second).Should(Receive(BeNil())) })
		w := testWorkload(ns.Name)
		Expect(k8sClient.Create(ctx, w)).To(Succeed())
		key := client.ObjectKeyFromObject(w)
		Eventually(func(g Gomega) {
			g.Expect(k8sClient.Get(ctx, key, &appsv1.Deployment{})).To(Succeed())
			g.Expect(k8sClient.Get(ctx, key, &corev1.Service{})).To(Succeed())
			g.Expect(k8sClient.Get(ctx, key, w)).To(Succeed())
			g.Expect(apimeta.FindStatusCondition(w.Status.Conditions, "Ready")).NotTo(BeNil())
		}, 20*time.Second).Should(Succeed())
		publication := &aiv1alpha1.AIPublication{ObjectMeta: metav1.ObjectMeta{Name: w.Name, Namespace: w.Namespace}}
		Expect(k8sClient.Create(ctx, publication)).To(Succeed())
		route := envoyObject(aiRouteGVK)
		Eventually(func(g Gomega) {
			g.Expect(k8sClient.Get(ctx, key, publication)).To(Succeed())
			condition := apimeta.FindStatusCondition(publication.Status.Conditions, "Configured")
			g.Expect(condition).NotTo(BeNil())
			g.Expect(condition.Status).To(Equal(metav1.ConditionTrue))
			g.Expect(condition.ObservedGeneration).To(Equal(publication.Generation))
			g.Expect(k8sClient.Get(ctx, key, route)).To(Succeed())
		}, 20*time.Second).Should(Succeed())
		oldUID := route.GetUID()
		Expect(k8sClient.Delete(ctx, route)).To(Succeed())
		// Less than the 10-second periodic retry: exercise the Owns event path.
		Eventually(func(g Gomega) {
			g.Expect(k8sClient.Get(ctx, key, route)).To(Succeed())
			g.Expect(route.GetUID()).NotTo(Equal(oldUID))
		}, 8*time.Second, 50*time.Millisecond).Should(Succeed())
		publication.Spec.Backends = failoverBackends()
		Expect(k8sClient.Update(ctx, publication)).To(Succeed())
		policy := envoyObject(trafficPolicyGVK)
		Eventually(func(g Gomega) {
			g.Expect(k8sClient.Get(ctx, key, policy)).To(Succeed())
		}, 8*time.Second, 50*time.Millisecond).Should(Succeed())
		oldPolicyUID := policy.GetUID()
		Expect(k8sClient.Delete(ctx, policy)).To(Succeed())
		Eventually(func(g Gomega) {
			g.Expect(k8sClient.Get(ctx, key, policy)).To(Succeed())
			g.Expect(policy.GetUID()).NotTo(Equal(oldPolicyUID))
		}, 8*time.Second, 50*time.Millisecond).Should(Succeed())
		Expect(k8sClient.Delete(ctx, publication)).To(Succeed())
		Expect(k8sClient.Get(ctx, key, w)).To(Succeed())
	})
})
