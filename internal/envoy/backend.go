// Package envoy builds the desired Envoy configuration without accessing the cluster.
package envoy

import (
	ai "github.com/envoyproxy/ai-gateway/api/v1beta1"
	eg "github.com/envoyproxy/gateway/api/v1alpha1"
	gw "sigs.k8s.io/gateway-api/apis/v1"

	api "github.com/alex/ai-self-service/api/v1alpha1"
	"github.com/alex/ai-self-service/internal/platform"
)

// Config contains the installation-specific settings shared by all publications.
type Config struct {
	GatewayName      string
	GatewayNamespace string
	ClusterDomain    string
}

func DefaultConfig() Config {
	return Config{GatewayName: "ai-gateway", GatewayNamespace: "platform-system", ClusterDomain: "cluster.local"}
}

// Target links a pair of Envoy resources to an existing Kubernetes Service.
type Target struct {
	Name string
	api.PublicationBackend
}

func BackupName(publication string) string { return publication + ".backup" }

// Targets preserves the priority order of spec.backends. The CRD defaults modelName.
func Targets(p *api.AIPublication) []Target {
	if len(p.Spec.Backends) == 0 {
		return []Target{{Name: p.Name, ServiceName: p.Name, ModelName: p.Spec.ModelName}}
	}
	targets := make([]Target, len(p.Spec.Backends))
	for i, b := range p.Spec.Backends {
		name := p.Name
		if i == 1 {
			name = BackupName(p.Name)
		}
		targets[i] = Target{Name: name, PublicationBackend: b}
	}
	return targets
}

func (cfg Config) Backend(namespace, service string) eg.BackendSpec {
	endpoint := eg.FQDNEndpoint{
		Hostname: service + "." + namespace + ".svc." + cfg.ClusterDomain,
		Port:     platform.ServicePort(namespace, service),
	}
	return eg.BackendSpec{Type: new(eg.BackendTypeEndpoints), Endpoints: []eg.BackendEndpoint{{FQDN: &endpoint}}}
}

func AIBackend(name string) ai.AIServiceBackendSpec {
	return ai.AIServiceBackendSpec{
		APISchema: ai.VersionedAPISchema{Name: ai.APISchemaOpenAI},
		BackendRef: gw.BackendObjectReference{
			Group: new(gw.Group(eg.GroupName)), Kind: new(gw.Kind("Backend")), Name: gw.ObjectName(name),
		},
	}
}
