package utils

import (
	"os"
	"os/exec"
	"strings"
	"testing"
)

func TestRunPreservesCommandEnvironmentAndDirectory(t *testing.T) {
	t.Setenv("KUBECONFIG", "/ambient/config")
	before, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("sh", "-c", `printf '%s\n%s\n' "$KUBECONFIG" "$MARKER"; pwd`)
	cmd.Dir = t.TempDir()
	cmd.Env = []string{"KUBECONFIG=/isolated/config", "MARKER=retained"}
	output, err := Run(cmd)
	if err != nil {
		t.Fatal(err)
	}
	expected := "/isolated/config\nretained\n" + cmd.Dir
	if strings.TrimSpace(output) != expected {
		t.Fatalf("got %q, want %q", output, expected)
	}
	after, err := os.Getwd()
	if err != nil || after != before {
		t.Fatalf("Run changed process cwd: %q, %v", after, err)
	}
}
