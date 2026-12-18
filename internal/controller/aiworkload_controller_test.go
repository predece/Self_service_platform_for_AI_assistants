package controller

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"

	aiv1alpha1 "github.com/alex/ai-self-service/api/v1alpha1"
	"github.com/alex/ai-self-service/internal/platform"
)

const (
	fieldMetadata  = "metadata"
	fieldName      = "name"
	fieldResources = "resources"
	fieldRequests  = "requests"
	fieldReplicas  = "replicas"
	fieldSpec      = "spec"
	fieldCPU       = "cpu"
	fieldMemory    = "memory"
)

func testWorkload(namespace string) *aiv1alpha1.AIWorkload {
	return &aiv1alpha1.AIWorkload{
		APIVersion: aiv1alpha1.GroupVersion.String(), Kind: "AIWorkload",
		Name: "local-qwen", Namespace: namespace,
		Spec: aiv1alpha1.AIWorkloadSpec{
			ModelName: "qwen2.5:0.5b", Replicas: 1,
			Resources: corev1.ResourceRequirements{
				Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("250m"), corev1.ResourceMemory: resource.MustParse("512Mi")},
				Limits:   corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("2"), corev1.ResourceMemory: resource.MustParse("1536Mi")},
			},
		},
	}
}

// This wrapper forces one genuine resourceVersion conflict against envtest.
type conflictStatusClient struct {
	client.Client
	injected bool
}

type conflictStatusWriter struct {
	client.SubResourceWriter
	parent *conflictStatusClient
}

func (c *conflictStatusClient) Status() client.SubResourceWriter {
	return &conflictStatusWriter{SubResourceWriter: c.Client.Status(), parent: c}
}

func (w *conflictStatusWriter) Patch(ctx context.Context, obj client.Object, patch client.Patch, opts ...client.SubResourcePatchOption) error {
	if !w.parent.injected {
		w.parent.injected = true
		current := &aiv1alpha1.AIWorkload{}
		if err := w.parent.Get(ctx, client.ObjectKeyFromObject(obj), current); err != nil {
			return err
		}
		meta.SetStatusCondition(&current.Status.Conditions, metav1.Condition{
			Type: "Other", Status: metav1.ConditionTrue, Reason: "ConcurrentWriter", Message: "A concurrent status update",
		})
		if err := w.parent.Client.Status().Update(ctx, current); err != nil {
			return err
		}
	}
	return w.SubResourceWriter.Patch(ctx, obj, patch, opts...)
}

var _ = Describe("AIWorkload with a real API server", func() {
	var w *aiv1alpha1.AIWorkload
	var r *AIWorkloadReconciler
	var key types.NamespacedName
	var request ctrl.Request
	var testCtx context.Context

	BeforeEach(func() {
		testCtx = context.Background()
		ns := &corev1.Namespace{GenerateName: "workload-test-"}
		Expect(k8sClient.Create(testCtx, ns)).To(Succeed())
		w = testWorkload(ns.Name)
		key = client.ObjectKeyFromObject(w)
		request = ctrl.Request{NamespacedName: key}
		r = &AIWorkloadReconciler{Client: k8sClient, APIReader: k8sClient, Scheme: k8sClient.Scheme(), ModelImage: "ollama-classroom:dev"}
	})

	It("validates names, replicas, model choices and Kubernetes resource units", func() {
		valid := []struct{ cpu, memory string }{
			{"250m", "512Mi"}, {"0.5", "0.5Gi"}, {"1", "500M"}, {"1000m", "500000000"}, {"1", "5e8"},
		}
		for i, quantities := range valid {
			candidate := testWorkload(w.Namespace)
			candidate.Name = fmt.Sprintf("valid-%d", i)
			candidate.Spec.Resources.Requests[corev1.ResourceCPU] = resource.MustParse(quantities.cpu)
			candidate.Spec.Resources.Requests[corev1.ResourceMemory] = resource.MustParse(quantities.memory)
			Expect(k8sClient.Create(testCtx, candidate, client.DryRunAll)).To(Succeed())
		}
		cases := []struct {
			path  []string
			value any
		}{
			{[]string{fieldMetadata, fieldName}, "bad.name"},
			{[]string{fieldMetadata, fieldName}, "1bad"},
			{[]string{fieldMetadata, fieldName}, strings.Repeat("a", 64)},
			{[]string{fieldSpec, fieldReplicas}, int64(-1)},
			{[]string{fieldSpec, fieldReplicas}, 1.5},
			{[]string{fieldSpec, "modelName"}, "unknown"},
			{[]string{fieldSpec, fieldResources, fieldRequests, fieldCPU}, "0"},
			{[]string{fieldSpec, fieldResources, fieldRequests, fieldCPU}, "0.0001"},
			{[]string{fieldSpec, fieldResources, fieldRequests, fieldCPU}, "3"},
			{[]string{fieldSpec, fieldResources, fieldRequests, fieldMemory}, "-1Gi"},
			{[]string{fieldSpec, fieldResources, fieldRequests, fieldMemory}, "512MB"},
			{[]string{fieldSpec, fieldResources, fieldRequests, fieldMemory}, "0.1"},
		}
		for _, tc := range cases {
			data, err := json.Marshal(w)
			Expect(err).NotTo(HaveOccurred())
			obj := &unstructured.Unstructured{}
			Expect(json.Unmarshal(data, &obj.Object)).To(Succeed())
			Expect(unstructured.SetNestedField(obj.Object, tc.value, tc.path...)).To(Succeed())
			Expect(apierrors.IsInvalid(k8sClient.Create(testCtx, obj, client.DryRunAll))).To(BeTrue(), "case %v", tc)
		}
		w.Spec.Replicas = 0
		Expect(k8sClient.Create(testCtx, w, client.DryRunAll)).To(Succeed())
		w.Spec.Resources.Requests = nil
		Expect(apierrors.IsInvalid(k8sClient.Create(testCtx, w, client.DryRunAll))).To(BeTrue())
	})

	It("creates owned resources, preserves server defaults, updates in place and restores Service", func() {
		Expect(k8sClient.Create(testCtx, w)).To(Succeed())
		_, err := r.Reconcile(testCtx, request)
		Expect(err).NotTo(HaveOccurred())
		d := &appsv1.Deployment{}
		s := &corev1.Service{}
		Expect(k8sClient.Get(testCtx, key, d)).To(Succeed())
		Expect(k8sClient.Get(testCtx, key, s)).To(Succeed())
		Expect(metav1.GetControllerOf(d).UID).To(Equal(w.UID))
		Expect(metav1.GetControllerOf(s).UID).To(Equal(w.UID))
		Expect(d.Spec.Selector.MatchLabels[workloadUIDLabel]).To(Equal(string(w.UID)))
		Expect(s.Spec.Selector).To(Equal(d.Spec.Selector.MatchLabels))
		Expect(s.Spec.Ports[0].Port).To(Equal(platform.ServicePort(w.Namespace, w.Name)))
		Expect(s.Spec.Ports[0].TargetPort.StrVal).To(Equal("http"))
		Expect(d.Spec.Template.Spec.Containers[0].Ports[0].ContainerPort).To(Equal(int32(11434)))
		Expect(d.Spec.Template.Spec.Containers[0].ReadinessProbe.Exec.Command).To(ContainElement(w.Spec.ModelName))
		Expect(d.Spec.Template.Spec.Containers[0].Resources).To(Equal(w.Spec.Resources))
		dUID, dRV, sRV := d.UID, d.ResourceVersion, s.ResourceVersion
		Expect(k8sClient.Get(testCtx, key, w)).To(Succeed())
		wRV := w.ResourceVersion
		for range 3 {
			_, err = r.Reconcile(testCtx, request)
			Expect(err).NotTo(HaveOccurred())
		}
		Expect(k8sClient.Get(testCtx, key, d)).To(Succeed())
		Expect(k8sClient.Get(testCtx, key, s)).To(Succeed())
		Expect(k8sClient.Get(testCtx, key, w)).To(Succeed())
		Expect(d.ResourceVersion).To(Equal(dRV))
		Expect(s.ResourceVersion).To(Equal(sRV))
		Expect(w.ResourceVersion).To(Equal(wRV))
		w.Spec.Resources.Limits[corev1.ResourceMemory] = resource.MustParse("2Gi")
		Expect(k8sClient.Update(testCtx, w)).To(Succeed())
		_, err = r.Reconcile(testCtx, request)
		Expect(err).NotTo(HaveOccurred())
		Expect(k8sClient.Get(testCtx, key, d)).To(Succeed())
		Expect(d.UID).To(Equal(dUID))
		Expect(d.Spec.Template.Spec.Containers[0].Resources.Limits.Memory().String()).To(Equal("2Gi"))
		oldServiceUID := s.UID
		Expect(k8sClient.Delete(testCtx, s)).To(Succeed())
		_, err = r.Reconcile(testCtx, request)
		Expect(err).NotTo(HaveOccurred())
		Expect(k8sClient.Get(testCtx, key, s)).To(Succeed())
		Expect(s.UID).NotTo(Equal(oldServiceUID))
		Expect(s.Spec.Ports[0].Port).To(Equal(platform.ServicePort(w.Namespace, w.Name)))
	})

	It("refuses to adopt an unmanaged Deployment or Service", func() {
		Expect(k8sClient.Create(testCtx, w)).To(Succeed())
		d, err := r.ensureDeployment(testCtx, w)
		Expect(err).NotTo(HaveOccurred())
		d.OwnerReferences = nil
		Expect(k8sClient.Update(testCtx, d)).To(Succeed())
		before := d.DeepCopy()
		_, err = r.Reconcile(testCtx, request)
		Expect(err).To(HaveOccurred())
		Expect(k8sClient.Get(testCtx, key, d)).To(Succeed())
		Expect(d).To(Equal(before))
		Expect(k8sClient.Get(testCtx, key, w)).To(Succeed())
		Expect(meta.FindStatusCondition(w.Status.Conditions, "Ready").Reason).To(Equal("ReconcileError"))
		Expect(k8sClient.Delete(testCtx, d)).To(Succeed())
		s := &corev1.Service{Name: w.Name, Namespace: w.Namespace,
			Spec: corev1.ServiceSpec{Ports: []corev1.ServicePort{{Port: 80}}}}
		Expect(k8sClient.Create(testCtx, s)).To(Succeed())
		beforeService := s.DeepCopy()
		_, err = r.Reconcile(testCtx, request)
		Expect(err).To(HaveOccurred())
		Expect(k8sClient.Get(testCtx, key, s)).To(Succeed())
		Expect(s).To(Equal(beforeService))
	})

	It("only reports the current completed rollout and supports scale down and up", func() {
		Expect(k8sClient.Create(testCtx, w)).To(Succeed())
		reconcile := func() *metav1.Condition {
			_, err := r.Reconcile(testCtx, request)
			Expect(err).NotTo(HaveOccurred())
			Expect(k8sClient.Get(testCtx, key, w)).To(Succeed())
			c := meta.FindStatusCondition(w.Status.Conditions, "Ready")
			Expect(c).NotTo(BeNil())
			Expect(c.ObservedGeneration).To(Equal(w.Generation))
			return c
		}
		Expect(reconcile().Reason).To(Equal("Progressing"))
		d := &appsv1.Deployment{}
		Expect(k8sClient.Get(testCtx, key, d)).To(Succeed())
		// envtest has no Deployment controller. Explicitly simulate its status only.
		d.Status = appsv1.DeploymentStatus{ObservedGeneration: d.Generation, Replicas: 1, UpdatedReplicas: 1, ReadyReplicas: 1, AvailableReplicas: 1}
		Expect(k8sClient.Status().Update(testCtx, d)).To(Succeed())
		Expect(reconcile().Reason).To(Equal("RolloutComplete"))
		w.Spec.Resources.Limits[corev1.ResourceMemory] = resource.MustParse("2Gi")
		Expect(k8sClient.Update(testCtx, w)).To(Succeed())
		Expect(reconcile().Reason).To(Equal("Progressing"))
		w.Spec.Replicas = 0
		Expect(k8sClient.Update(testCtx, w)).To(Succeed())
		Expect(reconcile().Reason).To(Equal("ScaledDown"))
		w.Spec.Replicas = 1
		Expect(k8sClient.Update(testCtx, w)).To(Succeed())
		Expect(reconcile().Status).To(Equal(metav1.ConditionFalse))
		Expect(k8sClient.Get(testCtx, key, d)).To(Succeed())
		d.Status = appsv1.DeploymentStatus{ObservedGeneration: d.Generation, Replicas: 2, UpdatedReplicas: 1, ReadyReplicas: 1, AvailableReplicas: 1}
		Expect(k8sClient.Status().Update(testCtx, d)).To(Succeed())
		Expect(reconcile().Status).To(Equal(metav1.ConditionFalse))
		Expect(k8sClient.Get(testCtx, key, d)).To(Succeed())
		d.Status.Replicas = 1
		Expect(k8sClient.Status().Update(testCtx, d)).To(Succeed())
		Expect(reconcile().Status).To(Equal(metav1.ConditionTrue))
	})

	It("skips stale generations and retries conflicting status patches without losing other conditions", func() {
		Expect(k8sClient.Create(testCtx, w)).To(Succeed())
		old := w.DeepCopy()
		w.Spec.Replicas = 0
		Expect(k8sClient.Update(testCtx, w)).To(Succeed())
		condition := metav1.Condition{Type: "Ready", Status: metav1.ConditionTrue, Reason: "RolloutComplete", Message: "Complete"}
		result, err := patchCondition(testCtx, k8sClient, k8sClient, old, condition)
		Expect(err).NotTo(HaveOccurred())
		Expect(result.RequeueAfter).To(BeNumerically(">", 0))
		Expect(k8sClient.Get(testCtx, key, w)).To(Succeed())
		Expect(meta.FindStatusCondition(w.Status.Conditions, "Ready")).To(BeNil())
		conflictClient := &conflictStatusClient{Client: k8sClient}
		condition = workloadReady(0, nil, nil)
		result, err = patchCondition(testCtx, conflictClient, k8sClient, w, condition)
		Expect(err).NotTo(HaveOccurred())
		Expect(result).To(BeZero())
		Expect(conflictClient.injected).To(BeTrue())
		Expect(k8sClient.Get(testCtx, key, w)).To(Succeed())
		Expect(meta.FindStatusCondition(w.Status.Conditions, "Other")).NotTo(BeNil())
		actual := meta.FindStatusCondition(w.Status.Conditions, "Ready")
		Expect(actual.Reason).To(Equal("ScaledDown"))
		Expect(actual.ObservedGeneration).To(Equal(w.Generation))
	})
})
