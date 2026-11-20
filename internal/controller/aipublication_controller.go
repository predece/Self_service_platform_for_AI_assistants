package controller

import (
	"context"
	"errors"
	"fmt"

	aiv1alpha1 "github.com/alex/ai-self-service/api/v1alpha1"
	"github.com/alex/ai-self-service/internal/platform"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	apimeta "k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/util/retry"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
)

var (
	backendGVK   = schema.GroupVersionKind{Group: "gateway.envoyproxy.io", Version: "v1alpha1", Kind: "Backend"}
	aiBackendGVK = schema.GroupVersionKind{Group: "aigateway.envoyproxy.io", Version: "v1beta1", Kind: "AIServiceBackend"}
	aiRouteGVK   = schema.GroupVersionKind{Group: "aigateway.envoyproxy.io", Version: "v1beta1", Kind: "AIGatewayRoute"}
)

// AIPublicationReconciler owns the Envoy resources for AIPublication.
// +kubebuilder:rbac:groups=ai.platform.io,resources=aipublications,verbs=get;list;watch
// +kubebuilder:rbac:groups=ai.platform.io,resources=aipublications/status,verbs=get;patch;update
// +kubebuilder:rbac:groups=gateway.envoyproxy.io,resources=backends,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=aigateway.envoyproxy.io,resources=aiservicebackends,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=aigateway.envoyproxy.io,resources=aigatewayroutes,verbs=get;list;watch;create;update;patch;delete
type AIPublicationReconciler struct {
	client.Client
	Scheme *runtime.Scheme
}

type envoyResource struct {
	gvk  schema.GroupVersionKind
	name string
	spec map[string]any
}

func envoyObject(gvk schema.GroupVersionKind) *unstructured.Unstructured {
	obj := &unstructured.Unstructured{}
	obj.SetGroupVersionKind(gvk)
	return obj
}

func publicationResources(p *aiv1alpha1.AIPublication) []envoyResource {
	model := p.Spec.ModelName
	if model == "" {
		model = "qwen2.5:0.5b"
	}
	backend := envoyResource{gvk: backendGVK, name: p.Name, spec: map[string]any{
		"type": "Endpoints",
		"endpoints": []any{map[string]any{"fqdn": map[string]any{
			"hostname": p.Name + "." + p.Namespace + ".svc.cluster.local",
			"port":     int64(platform.ServicePort(p.Namespace, p.Name)),
		}}},
	}}
	aiBackend := envoyResource{gvk: aiBackendGVK, name: p.Name, spec: map[string]any{
		"schema": map[string]any{"name": "OpenAI"},
		"backendRef": map[string]any{
			"group": backendGVK.Group,
			"kind":  backendGVK.Kind,
			"name":  p.Name,
		},
	}}
	route := envoyResource{gvk: aiRouteGVK, name: p.Name, spec: map[string]any{
		"parentRefs": []any{map[string]any{
			"group":       "gateway.networking.k8s.io",
			"kind":        "Gateway",
			"name":        "ai-gateway",
			"namespace":   "platform-system",
			"sectionName": "http",
		}},
		"rules": []any{map[string]any{
			"modelsOwnedBy": "Envoy AI Gateway",
			"matches": []any{map[string]any{"headers": []any{map[string]any{
				"type": "Exact", "name": "x-ai-eg-model", "value": p.Namespace + "/" + p.Name,
			}}}},
			"backendRefs": []any{map[string]any{
				"name": p.Name, "modelNameOverride": model,
				"weight": int64(1), "priority": int64(0),
			}},
		}},
	}}
	return []envoyResource{backend, aiBackend, route}
}

func (r *AIPublicationReconciler) reconcileChildren(ctx context.Context, p *aiv1alpha1.AIPublication) error {
	for _, resource := range publicationResources(p) {
		obj := envoyObject(resource.gvk)
		obj.SetName(resource.name)
		obj.SetNamespace(p.Namespace)
		_, err := controllerutil.CreateOrUpdate(ctx, r.Client, obj, func() error {
			if err := controllerutil.SetControllerReference(p, obj, r.Scheme); err != nil {
				return err
			}
			return unstructured.SetNestedMap(obj.Object, resource.spec, "spec")
		})
		if err != nil {
			return fmt.Errorf("reconcile %s %s/%s: %w", resource.gvk.Kind, p.Namespace, resource.name, err)
		}
	}
	return nil
}

func (r *AIPublicationReconciler) setConfigured(ctx context.Context, key client.ObjectKey, status metav1.ConditionStatus, reason, message string) error {
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		var current aiv1alpha1.AIPublication
		if err := r.Get(ctx, key, &current); err != nil {
			if apierrors.IsNotFound(err) {
				return nil
			}
			return err
		}
		original := current.DeepCopy()
		apimeta.SetStatusCondition(&current.Status.Conditions, metav1.Condition{
			Type: "Configured", Status: status, ObservedGeneration: current.Generation,
			Reason: reason, Message: message,
		})
		return r.Status().Patch(ctx, &current, client.MergeFrom(original))
	})
}

func (r *AIPublicationReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	var publication aiv1alpha1.AIPublication
	if err := r.Get(ctx, req.NamespacedName, &publication); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}
	if !publication.DeletionTimestamp.IsZero() {
		return ctrl.Result{}, nil
	}

	reconcileErr := r.reconcileChildren(ctx, &publication)
	status, reason, message := metav1.ConditionTrue, "ResourcesApplied", "The Envoy resources are applied"
	if reconcileErr != nil {
		status, reason, message = metav1.ConditionFalse, "ReconcileError", reconcileErr.Error()
	}
	statusErr := r.setConfigured(ctx, req.NamespacedName, status, reason, message)
	return ctrl.Result{}, errors.Join(reconcileErr, statusErr)
}

func (r *AIPublicationReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&aiv1alpha1.AIPublication{}).
		Owns(envoyObject(backendGVK)).
		Owns(envoyObject(aiBackendGVK)).
		Owns(envoyObject(aiRouteGVK)).
		Complete(r)
}
