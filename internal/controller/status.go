package controller

import (
	"context"

	"k8s.io/apimachinery/pkg/api/equality"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/util/retry"
	"sigs.k8s.io/controller-runtime/pkg/client"

	aiv1alpha1 "github.com/alex/ai-self-service/api/v1alpha1"
)

func patchWorkloadCondition(ctx context.Context, c client.Client, reader client.Reader,
	processed *aiv1alpha1.AIWorkload, condition metav1.Condition,
) error {
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		current := &aiv1alpha1.AIWorkload{}
		if err := reader.Get(ctx, client.ObjectKeyFromObject(processed), current); err != nil {
			return client.IgnoreNotFound(err)
		}
		// Do not stamp an old computation with a new generation or a replacement UID.
		if current.UID != processed.UID || current.Generation != processed.Generation ||
			!current.DeletionTimestamp.IsZero() {
			return nil
		}
		before := current.DeepCopy()
		condition.ObservedGeneration = processed.Generation
		meta.SetStatusCondition(&current.Status.Conditions, condition)
		if equality.Semantic.DeepEqual(before.Status, current.Status) {
			return nil
		}
		err := c.Status().Patch(ctx, current,
			client.MergeFromWithOptions(before, client.MergeFromWithOptimisticLock{}))
		if apierrors.IsNotFound(err) {
			return nil
		}
		return err
	})
}
