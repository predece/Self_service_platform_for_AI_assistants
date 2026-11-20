package platform

import "hash/crc32"

// ServicePort produces the shared deterministic Service port for a workload name.
// Examples: team-a/local-qwen=22003, team-a/qwen-stub=24324.
func ServicePort(namespace, name string) int32 {
	key := namespace + "/" + name
	return int32(20000 + crc32.ChecksumIEEE([]byte(key))%10000)
}
