package config

import (
	"os"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	"sigs.k8s.io/yaml"
)

func TestDefaultDeploymentRunsBothControllers(t *testing.T) {
	data, err := os.ReadFile("../../config/manager/manager.yaml")
	if err != nil {
		t.Fatal(err)
	}
	docs := strings.Split(string(data), "---")
	found := false
	for _, doc := range docs {
		var deployment appsv1.Deployment
		if err := yaml.Unmarshal([]byte(doc), &deployment); err != nil {
			t.Fatal(err)
		}
		if deployment.Kind != "Deployment" {
			continue
		}
		found = true
		if len(deployment.Spec.Template.Spec.Containers) != 1 {
			t.Fatal("expected a single manager")
		}
		args := strings.Join(deployment.Spec.Template.Spec.Containers[0].Args, " ")
		if !strings.Contains(args, "--controller=all") || !strings.Contains(args, "--leader-elect") {
			t.Fatalf("default manager must elect a leader and start both controllers: %s", args)
		}
		if deployment.Spec.Template.Spec.ServiceAccountName != "controller-manager" {
			t.Fatal("unexpected ServiceAccount")
		}
	}
	if !found {
		t.Fatal("Deployment missing")
	}
}
