package v1alpha1

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
)

// PublicationSpec describes the desired publication.
type PublicationSpec struct {
	// ModelName is the internal Ollama model.
	// If omitted, the controller will use qwen2.5:0.5b.
	// +kubebuilder:validation:Enum=qwen2.5:0.5b;smollm2:360m-instruct-q4_0;smollm2:135m-instruct-q4_0
	// +optional
	ModelName string `json:"modelName,omitempty"`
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
type AIPublication struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	// +optional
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
