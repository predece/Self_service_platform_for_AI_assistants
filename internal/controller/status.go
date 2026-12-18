package controller

import (
	"context"
	"time"

	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/util/retry"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

type conditionOwner interface {
	client.Object
	StatusConditions() *[]metav1.Condition
}

func sameRevision(processed, current client.Object) bool {
	return current.GetUID() == processed.GetUID() && current.GetGeneration() == processed.GetGeneration() &&
		current.GetDeletionTimestamp().IsZero()
}

// patchCondition never reports an old result for a new generation or a replacement object.
func patchCondition(ctx context.Context, c client.Client, reader client.Reader, processed conditionOwner, condition metav1.Condition) (ctrl.Result, error) {
	var result ctrl.Result
	condition.ObservedGeneration = processed.GetGeneration()
	err := retry.RetryOnConflict(retry.DefaultRetry, func() error {
		current := processed.DeepCopyObject().(conditionOwner)
		if err := reader.Get(ctx, client.ObjectKeyFromObject(processed), current); err != nil {
			return client.IgnoreNotFound(err)
		}
		if !sameRevision(processed, current) {
			result.RequeueAfter = time.Second
			return nil
		}
		before := current.DeepCopyObject().(client.Object)
		if !meta.SetStatusCondition(current.StatusConditions(), condition) {
			return nil
		}
		patch := client.MergeFromWithOptions(before, client.MergeFromWithOptimisticLock{})
		return client.IgnoreNotFound(c.Status().Patch(ctx, current, patch))
	})
	return result, err
}
