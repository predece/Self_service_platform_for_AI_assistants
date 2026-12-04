package controller

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/util/intstr"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"

	aiv1alpha1 "github.com/alex/ai-self-service/api/v1alpha1"
	"github.com/alex/ai-self-service/internal/platform"
)

const (
	httpPortName        = "http"
	workloadUIDLabel    = "ai.platform.io/workload-uid"
	ollamaContainerName = "ollama"
)

// AIWorkloadReconciler reconciles an AIWorkload and its owned resources.
type AIWorkloadReconciler struct {
	client.Client
	APIReader  client.Reader
	Scheme     *runtime.Scheme
	ModelImage string
}

// +kubebuilder:rbac:groups=ai.platform.io,resources=aiworkloads,verbs=get;list;watch
// +kubebuilder:rbac:groups=ai.platform.io,resources=aiworkloads/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=ai.platform.io,resources=aiworkloads/finalizers,verbs=update
// +kubebuilder:rbac:groups=apps,resources=deployments,verbs=get;list;watch;create;update;patch
// +kubebuilder:rbac:groups="",resources=services,verbs=get;list;watch;create;update;patch

// Reconcile applies resources before computing readiness.
func (r *AIWorkloadReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	w := &aiv1alpha1.AIWorkload{}
	if err := r.APIReader.Get(ctx, req.NamespacedName, w); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}
	if !w.DeletionTimestamp.IsZero() {
		return ctrl.Result{}, nil
	}
	d, applyErr := r.ensureDeployment(ctx, w)
	if applyErr == nil {
		applyErr = r.ensureService(ctx, w)
	}
	condition := workloadReady(w.Spec.Replicas, d, applyErr)
	statusErr := patchWorkloadCondition(ctx, r.Client, r.APIReader, w, condition)
	// Watches handle changes immediately; this also retries after stale status skips.
	return ctrl.Result{RequeueAfter: 10 * time.Second}, errors.Join(applyErr, statusErr)
}

func (r *AIWorkloadReconciler) ensureDeployment(ctx context.Context, w *aiv1alpha1.AIWorkload) (*appsv1.Deployment, error) {
	d := &appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: w.Name, Namespace: w.Namespace}}
	err := reconcileOwned(ctx, r.Client, r.APIReader, r.Scheme, w, d, func() error {
		if r.ModelImage == "" {
			return fmt.Errorf("model image must not be empty")
		}
		labels := map[string]string{workloadUIDLabel: string(w.UID)}
		d.Spec.Selector = &metav1.LabelSelector{MatchLabels: labels}
		if d.Spec.Template.Labels == nil {
			d.Spec.Template.Labels = map[string]string{}
		}
		d.Spec.Template.Labels[workloadUIDLabel] = string(w.UID)
		d.Spec.Replicas = new(w.Spec.Replicas)
		d.Spec.Strategy = appsv1.DeploymentStrategy{Type: appsv1.RecreateDeploymentStrategyType}
		pod := &d.Spec.Template.Spec
		pod.AutomountServiceAccountToken = new(false)
		index := slices.IndexFunc(pod.Containers, func(c corev1.Container) bool { return c.Name == ollamaContainerName })
		if index < 0 {
			pod.Containers = append(pod.Containers, corev1.Container{Name: ollamaContainerName})
			index = len(pod.Containers) - 1
		}
		// Preserve defaulted fields such as terminationMessagePath/Policy.
		c := &pod.Containers[index]
		c.Image = r.ModelImage
		c.ImagePullPolicy = corev1.PullIfNotPresent
		c.Resources = *w.Spec.Resources.DeepCopy()
		c.Ports = []corev1.ContainerPort{{Name: httpPortName, ContainerPort: 11434, Protocol: corev1.ProtocolTCP}}
		c.ReadinessProbe = &corev1.Probe{
			ProbeHandler: corev1.ProbeHandler{Exec: &corev1.ExecAction{Command: []string{
				"env", "OLLAMA_HOST=127.0.0.1:11434", "ollama", "show", w.Spec.ModelName,
			}}},
			TimeoutSeconds: 5, PeriodSeconds: 5, SuccessThreshold: 1, FailureThreshold: 3,
		}
		return nil
	})
	return d, err
}

func (r *AIWorkloadReconciler) ensureService(ctx context.Context, w *aiv1alpha1.AIWorkload) error {
	s := &corev1.Service{ObjectMeta: metav1.ObjectMeta{Name: w.Name, Namespace: w.Namespace}}
	return reconcileOwned(ctx, r.Client, r.APIReader, r.Scheme, w, s, func() error {
		// Preserve allocated ClusterIP(s), IP families, and other API defaults.
		s.Spec.Type = corev1.ServiceTypeClusterIP
		s.Spec.Selector = map[string]string{workloadUIDLabel: string(w.UID)}
		s.Spec.PublishNotReadyAddresses = false
		s.Spec.Ports = []corev1.ServicePort{{
			Name: httpPortName, Port: platform.ServicePort(w.Namespace, w.Name),
			TargetPort: intstr.FromString(httpPortName), Protocol: corev1.ProtocolTCP,
		}}
		return nil
	})
}

func workloadReady(replicas int32, d *appsv1.Deployment, applyErr error) metav1.Condition {
	c := metav1.Condition{Type: "Ready", Status: metav1.ConditionFalse,
		Reason: "Progressing", Message: "Waiting for the current Deployment rollout"}
	if applyErr != nil {
		c.Reason, c.Message = "ReconcileError", applyErr.Error()
		return c
	}
	if replicas == 0 {
		c.Reason, c.Message = "ScaledDown", "Desired replicas is zero"
		return c
	}
	if d == nil || d.Spec.Replicas == nil || *d.Spec.Replicas != replicas || !d.DeletionTimestamp.IsZero() {
		return c
	}
	s := d.Status
	if s.ObservedGeneration == d.Generation && s.Replicas == replicas &&
		s.UpdatedReplicas == replicas && s.AvailableReplicas == replicas {
		c.Status, c.Reason, c.Message = metav1.ConditionTrue, "RolloutComplete", "The current Deployment rollout is complete"
	}
	return c
}

// SetupWithManager watches status changes of owned Deployments as well as Services.
func (r *AIWorkloadReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&aiv1alpha1.AIWorkload{}).
		Owns(&appsv1.Deployment{}).
		Owns(&corev1.Service{}).
		Named("aiworkload").
		Complete(r)
}
