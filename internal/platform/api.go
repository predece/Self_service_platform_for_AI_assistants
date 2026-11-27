package platform

import "hash/crc32"

// ServicePort returns the shared ClusterIP Service port for a workload.
func ServicePort(namespace, name string) int32 {
	key := namespace + "/" + name

	return int32(
		20000 + crc32.ChecksumIEEE([]byte(key))%10000,
	)
}
