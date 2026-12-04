package controller

import (
	"context"
	"errors"
	"fmt"
	"time"

	"k8s.io/apimachinery/pkg/api/equality"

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
)

const (
	publicationNameField = "name"
	envoyTypeField       = "type"
	envoyGroupField      = "group"
	envoyKindField       = "kind"
)

var (
	backendGVK       = schema.GroupVersionKind{Group: "gateway.envoyproxy.io", Version: "v1alpha1", Kind: "Backend"}
	aiBackendGVK     = schema.GroupVersionKind{Group: "aigateway.envoyproxy.io", Version: "v1beta1", Kind: "AIServiceBackend"}
	aiRouteGVK       = schema.GroupVersionKind{Group: "aigateway.envoyproxy.io", Version: "v1beta1", Kind: "AIGatewayRoute"}
	trafficPolicyGVK = schema.GroupVersionKind{Group: "gateway.envoyproxy.io", Version: "v1alpha1", Kind: "BackendTrafficPolicy"}
)

// AIPublicationReconciler owns the Envoy resources for AIPublication.
type AIPublicationReconciler struct {
	client.Client
	Scheme    *runtime.Scheme
	APIReader client.Reader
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
	backends := p.Spec.Backends
	if len(backends) == 0 {
		backends = []aiv1alpha1.PublicationBackend{{ServiceName: p.Name, ModelName: model}}
	}
	resources := make([]envoyResource, 0, 6)
	refs := make([]any, 0, len(backends))
	for priority, backend := range backends {
		name := p.Name
		if priority == 1 {
			name += ".backup"
		}
		resources = append(resources, envoyResource{gvk: backendGVK, name: name, spec: map[string]any{
			envoyTypeField: "Endpoints",
			"endpoints": []any{map[string]any{"fqdn": map[string]any{
				"hostname": backend.ServiceName + "." + p.Namespace + ".svc.cluster.local",
				"port":     int64(platform.ServicePort(p.Namespace, backend.ServiceName)),
			}}},
		}}, envoyResource{gvk: aiBackendGVK, name: name, spec: map[string]any{
			"schema": map[string]any{publicationNameField: "OpenAI"},
			"backendRef": map[string]any{
				envoyGroupField: backendGVK.Group, envoyKindField: backendGVK.Kind, publicationNameField: name,
			},
		}})
		refs = append(refs, map[string]any{
			publicationNameField: name, "modelNameOverride": backend.ModelName,
			"weight": int64(1), "priority": int64(priority),
		})
	}
	route := envoyResource{gvk: aiRouteGVK, name: p.Name, spec: map[string]any{
		"llmRequestCosts": []any{map[string]any{"metadataKey": "team_total_tokens", envoyTypeField: "TotalToken"}},
		"parentRefs": []any{map[string]any{
			envoyGroupField:      "gateway.networking.k8s.io",
			envoyKindField:       "Gateway",
			publicationNameField: "ai-gateway",
			"namespace":          "platform-system",
			"sectionName":        httpPortName,
		}},
		"rules": []any{map[string]any{
			"modelsOwnedBy": "Envoy AI Gateway",
			"matches": []any{map[string]any{"headers": []any{map[string]any{
				envoyTypeField: "Exact", publicationNameField: "x-ai-eg-model", "value": p.Namespace + "/" + p.Name,
			}}}},
			"backendRefs": refs,
		}},
	}}
	resources = append(resources, route)
	if len(backends) == 2 {
		resources = append(resources, envoyResource{gvk: trafficPolicyGVK, name: p.Name, spec: map[string]any{
			"targetRefs": []any{map[string]any{
				envoyGroupField: "gateway.networking.k8s.io", envoyKindField: "HTTPRoute", "name": p.Name,
			}},
			"mergeType": "StrategicMerge",
			"healthCheck": map[string]any{"active": map[string]any{
				envoyTypeField: "HTTP", "interval": "5s", "timeout": "1s",
				"unhealthyThreshold": int64(2), "healthyThreshold": int64(1),
				"http": map[string]any{"path": "/api/version", "expectedStatuses": []any{int64(200)}, "protocol": "Auto"},
			}},
			"retry": map[string]any{
				"numAttemptsPerPriority": int64(1), "numRetries": int64(1),
				"retryOn": map[string]any{
					"triggers":        []any{"connect-failure", "retriable-status-codes"},
					"httpStatusCodes": []any{int64(500), int64(502), int64(503), int64(504)},
				},
			},
		}})
	}
	return resources
}

func (r *AIPublicationReconciler) reconcileChildren(ctx context.Context, p *aiv1alpha1.AIPublication) error {
	for _, resource := range publicationResources(p) {
		obj := envoyObject(resource.gvk)
		obj.SetName(resource.name)
		obj.SetNamespace(p.Namespace)
		err := reconcileOwned(ctx, r.Client, r.reader(), r.Scheme, p, obj, func() error {
			return unstructured.SetNestedMap(obj.Object, resource.spec, "spec")
		})
		if err != nil {
			return fmt.Errorf("reconcile %s %s/%s: %w", resource.gvk.Kind, p.Namespace, resource.name, err)
		}
	}
	if len(p.Spec.Backends) < 2 {
		// Update the route before removing its obsolete dependencies. A stale
		// reconcile must not prune resources needed by a newer publication.
		var current aiv1alpha1.AIPublication
		if err := r.reader().Get(ctx, client.ObjectKeyFromObject(p), &current); err != nil {
			return client.IgnoreNotFound(err)
		}
		if current.UID != p.UID || current.Generation != p.Generation || !current.DeletionTimestamp.IsZero() {
			return nil
		}
		for _, stale := range []envoyResource{
			{gvk: trafficPolicyGVK, name: p.Name},
			{gvk: aiBackendGVK, name: p.Name + ".backup"},
			{gvk: backendGVK, name: p.Name + ".backup"},
		} {
			obj := envoyObject(stale.gvk)
			obj.SetName(stale.name)
			obj.SetNamespace(p.Namespace)
			if err := deleteOwned(ctx, r.Client, r.reader(), r.Scheme, p, obj); err != nil {
				return fmt.Errorf("remove obsolete %s %s/%s: %w", stale.gvk.Kind, p.Namespace, stale.name, err)
			}
		}
	}
	return nil
}

func (r *AIPublicationReconciler) reader() client.Reader {
	if r.APIReader != nil {
		return r.APIReader
	}
	return r.Client
}

func (r *AIPublicationReconciler) setConfigured(ctx context.Context, processed *aiv1alpha1.AIPublication, status metav1.ConditionStatus, reason, message string) error {
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		var current aiv1alpha1.AIPublication
		if err := r.reader().Get(ctx, client.ObjectKeyFromObject(processed), &current); err != nil {
			if apierrors.IsNotFound(err) {
				return nil
			}
			return err
		}
		if current.UID != processed.UID || current.Generation != processed.Generation ||
			!current.DeletionTimestamp.IsZero() {
			return nil
		}
		original := current.DeepCopy()
		apimeta.SetStatusCondition(&current.Status.Conditions, metav1.Condition{
			Type: "Configured", Status: status, ObservedGeneration: processed.Generation,
			Reason: reason, Message: message,
		})
		if equality.Semantic.DeepEqual(original.Status, current.Status) {
			return nil
		}
		return client.IgnoreNotFound(r.Status().Patch(ctx, &current,
			client.MergeFromWithOptions(original, client.MergeFromWithOptimisticLock{})))
	})
}

// +kubebuilder:rbac:groups=ai.platform.io,resources=aipublications,verbs=get;list;watch
// +kubebuilder:rbac:groups=ai.platform.io,resources=aipublications/finalizers,verbs=update
// +kubebuilder:rbac:groups=ai.platform.io,resources=aipublications/status,verbs=get;patch;update
// +kubebuilder:rbac:groups=gateway.envoyproxy.io,resources=backends;backendtrafficpolicies,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=aigateway.envoyproxy.io,resources=aiservicebackends,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=aigateway.envoyproxy.io,resources=aigatewayroutes,verbs=get;list;watch;create;update;patch;delete

// Reconcile applies publication resources before reporting Configured.
func (r *AIPublicationReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	var publication aiv1alpha1.AIPublication
	if err := r.reader().Get(ctx, req.NamespacedName, &publication); err != nil {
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
	statusErr := r.setConfigured(ctx, &publication, status, reason, message)
	// Watches trigger immediate reconciliation; retry also covers a skipped stale result.
	return ctrl.Result{RequeueAfter: 10 * time.Second}, errors.Join(reconcileErr, statusErr)
}

func (r *AIPublicationReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&aiv1alpha1.AIPublication{}).
		Owns(envoyObject(backendGVK)).
		Owns(envoyObject(aiBackendGVK)).
		Owns(envoyObject(aiRouteGVK)).
		Owns(envoyObject(trafficPolicyGVK)).
		Complete(r)
}
