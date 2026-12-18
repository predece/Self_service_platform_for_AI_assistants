package v1alpha1

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
)

// PublicationSpec describes the desired publication.
type PublicationSpec struct {
	// ModelName is the internal Ollama model.
	// The API server defaults the single-model route. Explicit backends take precedence.
	// +kubebuilder:default="qwen2.5:0.5b"
	// +kubebuilder:validation:Enum=qwen2.5:0.5b;smollm2:360m-instruct-q4_0;smollm2:135m-instruct-q4_0
	// +optional
	ModelName string `json:"modelName,omitempty"`

	// Backends overrides the single same-name Service when non-empty.
	// Order is significant: the first Service is primary, the second is backup.
	// +kubebuilder:validation:MaxItems=2
	// +kubebuilder:validation:XValidation:rule="self.size() < 2 || self[0].serviceName != self[1].serviceName",message="backends must reference different Services"
	// +listType=atomic
	// +optional
	Backends []PublicationBackend `json:"backends,omitempty"`
}

// PublicationBackend references a Service in the publication's own namespace.
type PublicationBackend struct {
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=63
	// +kubebuilder:validation:Pattern="^[a-z]([a-z0-9-]*[a-z0-9])?$"
	ServiceName string `json:"serviceName"`
	// +kubebuilder:validation:Enum=qwen2.5:0.5b;smollm2:360m-instruct-q4_0;smollm2:135m-instruct-q4_0
	ModelName string `json:"modelName"`
}

// PublicationStatus describes the observed state.
type PublicationStatus struct {
	// +optional
	// +listType=map
	// +listMapKey=type
	Conditions []metav1.Condition `json:"conditions,omitempty"`
}

// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:resource:scope=Namespaced,shortName=aipub
// +kubebuilder:printcolumn:name="Configured",type=string,JSONPath=".status.conditions[?(@.type=='Configured')].status"
// +kubebuilder:validation:XValidation:rule="self.metadata.name.matches('^[a-z]([a-z0-9-]*[a-z0-9])?$')",message="name must start with a lowercase letter and contain only lowercase letters, digits and hyphens"
// +kubebuilder:validation:XValidation:rule="size(self.metadata.name) <= 63",message="name must be at most 63 characters"
type AIPublication struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	// +optional
	// +kubebuilder:default:={}
	Spec PublicationSpec `json:"spec,omitempty"`

	// +optional
	Status PublicationStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true
type AIPublicationList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`

	Items []AIPublication `json:"items"`
}

// StatusConditions exposes the conditions managed by the reconciler.
func (obj *AIPublication) StatusConditions() *[]metav1.Condition {
	return &obj.Status.Conditions
}

func init() {
	SchemeBuilder.Register(
		func(scheme *runtime.Scheme) error {
			scheme.AddKnownTypes(
				GroupVersion,
				&AIPublication{},
				&AIPublicationList{},
			)

			metav1.AddToGroupVersion(scheme, GroupVersion)
			return nil
		},
	)
}
