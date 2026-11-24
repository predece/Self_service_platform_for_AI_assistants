package platform

import "testing"

func TestServicePort(t *testing.T) {
	for name, want := range map[string]int32{
		"local-qwen": 22003,
		"qwen-stub":  24324,
		"limit-qwen": 29738,
	} {
		t.Run(name, func(t *testing.T) {
			if got := ServicePort("team-a", name); got != want {
				t.Fatalf("ServicePort(team-a, %s) = %d, want %d", name, got, want)
			}
		})
	}
}
