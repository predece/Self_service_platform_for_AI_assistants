package controller

import (
	"context"
	"errors"
	"fmt"

	ai "github.com/envoyproxy/ai-gateway/api/v1beta1"
	eg "github.com/envoyproxy/gateway/api/v1alpha1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"

	api "github.com/alex/ai-self-service/api/v1alpha1"
	"github.com/alex/ai-self-service/internal/envoy"
)

// AIPublicationReconciler owns the Envoy resources for a publication.
type AIPublicationReconciler struct {
	client.Client
	Scheme    *runtime.Scheme
	APIReader client.Reader
	Gateway   envoy.Config
}

// +kubebuilder:rbac:groups=ai.platform.io,resources=aipublications,verbs=get;list;watch
// +kubebuilder:rbac:groups=ai.platform.io,resources=aipublications/finalizers,verbs=update
// +kubebuilder:rbac:groups=ai.platform.io,resources=aipublications/status,verbs=get;patch;update
// +kubebuilder:rbac:groups=gateway.envoyproxy.io,resources=backends;backendtrafficpolicies,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=aigateway.envoyproxy.io,resources=aiservicebackends,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=aigateway.envoyproxy.io,resources=aigatewayroutes,verbs=get;list;watch;create;update;patch;delete

// Reconcile reports whether the requested configuration was applied.
func (r *AIPublicationReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	var p api.AIPublication
	if err := r.Get(ctx, req.NamespacedName, &p); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}
	if !p.DeletionTimestamp.IsZero() {
		return ctrl.Result{}, nil
	}

	applyErr := r.reconcileChildren(ctx, &p)
	condition := metav1.Condition{
		Type: "Configured", Status: metav1.ConditionTrue, Reason: "ResourcesApplied", Message: "The Envoy resources are applied",
	}
	if applyErr != nil {
		condition.Status, condition.Reason, condition.Message = metav1.ConditionFalse, "ReconcileError", applyErr.Error()
	}
	result, statusErr := patchCondition(ctx, r.Client, r.APIReader, &p, condition)
	return result, errors.Join(applyErr, statusErr)
}

func (r *AIPublicationReconciler) reconcileChildren(ctx context.Context, p *api.AIPublication) error {
	targets := envoy.Targets(p)
	for _, t := range targets {
		if err := r.ensureBackend(ctx, p, t); err != nil {
			return fmt.Errorf("apply Backend %s: %w", t.Name, err)
		}
		if err := r.ensureAIBackend(ctx, p, t); err != nil {
			return fmt.Errorf("apply AIServiceBackend %s: %w", t.Name, err)
		}
	}
	if err := r.ensureRoute(ctx, p, targets); err != nil {
		return fmt.Errorf("apply AIGatewayRoute %s: %w", p.Name, err)
	}
	if len(targets) == 2 {
		return r.ensurePolicy(ctx, p)
	}
	// Remove the old fallback only after the route has stopped using it.
	return r.cleanupFailover(ctx, p)
}

func (r *AIPublicationReconciler) ensureBackend(ctx context.Context, p *api.AIPublication, t envoy.Target) error {
	obj := &eg.Backend{Name: t.Name, Namespace: p.Namespace}
	return reconcileOwned(ctx, r.Client, r.APIReader, r.Scheme, p, obj, func() error {
		obj.Spec = r.Gateway.Backend(p.Namespace, t.ServiceName)
		return nil
	})
}

func (r *AIPublicationReconciler) ensureAIBackend(ctx context.Context, p *api.AIPublication, t envoy.Target) error {
	obj := &ai.AIServiceBackend{Name: t.Name, Namespace: p.Namespace}
	return reconcileOwned(ctx, r.Client, r.APIReader, r.Scheme, p, obj, func() error {
		obj.Spec = envoy.AIBackend(t.Name)
		return nil
	})
}

func (r *AIPublicationReconciler) ensureRoute(ctx context.Context, p *api.AIPublication, targets []envoy.Target) error {
	obj := &ai.AIGatewayRoute{Name: p.Name, Namespace: p.Namespace}
	return reconcileOwned(ctx, r.Client, r.APIReader, r.Scheme, p, obj, func() error {
		obj.Spec = r.Gateway.Route(p.Namespace, p.Name, targets)
		return nil
	})
}

func (r *AIPublicationReconciler) ensurePolicy(ctx context.Context, p *api.AIPublication) error {
	obj := &eg.BackendTrafficPolicy{Name: p.Name, Namespace: p.Namespace}
	return reconcileOwned(ctx, r.Client, r.APIReader, r.Scheme, p, obj, func() error {
		obj.Spec = envoy.FailoverPolicy(p.Name)
		return nil
	})
}

func (r *AIPublicationReconciler) cleanupFailover(ctx context.Context, p *api.AIPublication) error {
	var current api.AIPublication
	if err := r.APIReader.Get(ctx, client.ObjectKeyFromObject(p), &current); err != nil {
		return client.IgnoreNotFound(err)
	}
	if !sameRevision(p, &current) {
		return nil
	}

	backup := metav1.ObjectMeta{Name: envoy.BackupName(p.Name), Namespace: p.Namespace}
	for _, obj := range []client.Object{
		&eg.BackendTrafficPolicy{Name: p.Name, Namespace: p.Namespace},
		&ai.AIServiceBackend{ObjectMeta: backup},
		&eg.Backend{ObjectMeta: backup},
	} {
		if err := deleteOwned(ctx, r.Client, r.APIReader, r.Scheme, p, obj); err != nil {
			return fmt.Errorf("remove obsolete %T %s: %w", obj, obj.GetName(), err)
		}
	}
	return nil
}

// SetupWithManager watches both the publication and its owned resources.
func (r *AIPublicationReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&api.AIPublication{}).
		Owns(&eg.Backend{}).
		Owns(&ai.AIServiceBackend{}).
		Owns(&ai.AIGatewayRoute{}).
		Owns(&eg.BackendTrafficPolicy{}).
		Complete(r)
}
