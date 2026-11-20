package platform

import "testing"

func TestServicePortMentorExamples(t *testing.T) {
	for _, tc := range []struct {
		namespace, name string
		want            int32
	}{
		{"team-a", "local-qwen", 22003},
		{"team-a", "qwen-stub", 24324},
		{"team-a", "limit-qwen", 29738},
	} {
		if got := ServicePort(tc.namespace, tc.name); got != tc.want {
			t.Errorf("ServicePort(%q,%q)=%d; want %d", tc.namespace, tc.name, got, tc.want)
		}
	}
}
