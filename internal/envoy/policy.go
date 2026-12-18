package envoy

import (
	eg "github.com/envoyproxy/gateway/api/v1alpha1"
	gw "sigs.k8s.io/gateway-api/apis/v1"
)

// FailoverPolicy merges route retries with the Gateway's shared token limits.
func FailoverPolicy(route string) eg.BackendTrafficPolicySpec {
	var spec eg.BackendTrafficPolicySpec
	spec.TargetRefs = []gw.LocalPolicyTargetReferenceWithSectionName{{
		Group: gw.GroupName, Kind: "HTTPRoute", Name: gw.ObjectName(route),
	}}
	spec.MergeType = new(eg.StrategicMerge)
	spec.HealthCheck = &eg.HealthCheck{Active: &eg.ActiveHealthCheck{
		Type:     eg.ActiveHealthCheckerTypeHTTP,
		Interval: new(gw.Duration("5s")), Timeout: new(gw.Duration("1s")),
		UnhealthyThreshold: new(uint32(2)), HealthyThreshold: new(uint32(1)),
		HTTP: &eg.HTTPActiveHealthChecker{
			Path: "/api/version", ExpectedStatuses: []eg.HTTPStatus{200},
			Protocol: new(eg.HTTPHealthCheckProtocolAuto),
		},
	}}
	spec.Retry = &eg.Retry{
		NumAttemptsPerPriority: new(int32(1)), NumRetries: new(int32(1)),
		RetryOn: &eg.RetryOn{
			Triggers:        []eg.TriggerEnum{eg.ConnectFailure, eg.RetriableStatusCodes},
			HTTPStatusCodes: []eg.HTTPStatus{500, 502, 503, 504},
		},
	}
	return spec
}
