package v1alpha1

import (
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
)

// AIWorkloadSpec defines the desired local model workload.
type AIWorkloadSpec struct {
	// +kubebuilder:validation:Enum=qwen2.5:0.5b;smollm2:360m-instruct-q4_0;smollm2:135m-instruct-q4_0
	ModelName string `json:"modelName"`
	// +kubebuilder:validation:Minimum=0
	Replicas int32 `json:"replicas"`
	// Resources supports CPU and memory, with explicit requests and limits.
	// +kubebuilder:validation:XValidation:rule="has(self.requests) && has(self.limits) && size(self.requests) == 2 && size(self.limits) == 2 && 'cpu' in self.requests && 'memory' in self.requests && 'cpu' in self.limits && 'memory' in self.limits",message="requests and limits must contain exactly cpu and memory"
	// +kubebuilder:validation:XValidation:rule="!has(self.claims) || size(self.claims) == 0",message="resource claims are not supported"
	// +kubebuilder:validation:XValidation:rule="['cpu', 'memory'].all(k, k in self.requests && k in self.limits && isQuantity(string(self.requests[k])) && isQuantity(string(self.limits[k])) && quantity(string(self.requests[k])).compareTo(quantity('0')) > 0 && quantity(string(self.limits[k])).compareTo(quantity('0')) > 0 && quantity(string(self.requests[k])).compareTo(quantity(string(self.limits[k]))) <= 0)",message="resources must be positive Kubernetes quantities and requests must not exceed limits"
	// +kubebuilder:validation:XValidation:rule="string(self.requests['cpu']).matches('^([0-9]+m|[0-9]+([.][0-9]{1,3})?)$') && string(self.limits['cpu']).matches('^([0-9]+m|[0-9]+([.][0-9]{1,3})?)$')",message="CPU must use whole millicores or decimal cores with at most three decimal places"
	// Bound the approximate conversion, then compare the candidate exactly as a Quantity.
	// +kubebuilder:validation:XValidation:rule="[self.requests['memory'], self.limits['memory']].all(v, isQuantity(string(v)) && [quantity(string(v))].all(q, q.compareTo(quantity('0')) > 0 && q.compareTo(quantity('1Ti')) <= 0 && q.compareTo(quantity('0').add(int(q.asApproximateFloat() + 0.5))) == 0))",message="memory must represent a whole number of bytes between 1 and 1Ti"
	Resources corev1.ResourceRequirements `json:"resources"`
}

// AIWorkloadStatus reports readiness for a particular generation.
type AIWorkloadStatus struct {
	// +listType=map
	// +listMapKey=type
	// +optional
	Conditions []metav1.Condition `json:"conditions,omitempty"`
}

// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:resource:scope=Namespaced,shortName=aiw
// +kubebuilder:printcolumn:name="Ready",type=string,JSONPath=".status.conditions[?(@.type=='Ready')].status"
// +kubebuilder:validation:XValidation:rule="size(self.metadata.name) <= 63 && self.metadata.name.matches('^[a-z]([a-z0-9-]*[a-z0-9])?$')",message="name must be at most 63 characters and use lowercase letters digits and hyphens with a leading letter and an alphanumeric ending"
// AIWorkload is the Schema for the aiworkloads API.
type AIWorkload struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`
	Spec              AIWorkloadSpec `json:"spec"`
	// +optional
	Status AIWorkloadStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true
// AIWorkloadList contains a list of AIWorkload.
type AIWorkloadList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []AIWorkload `json:"items"`
}

// StatusConditions exposes the conditions managed by the reconciler.
func (obj *AIWorkload) StatusConditions() *[]metav1.Condition {
	return &obj.Status.Conditions
}

func init() {
	SchemeBuilder.Register(func(s *runtime.Scheme) error {
		s.AddKnownTypes(SchemeGroupVersion, &AIWorkload{}, &AIWorkloadList{})
		return nil
	})
}
