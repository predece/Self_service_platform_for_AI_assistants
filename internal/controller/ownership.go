package controller

import (
	"context"
	"fmt"

	"k8s.io/apimachinery/pkg/api/equality"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/util/retry"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/apiutil"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
)

// reconcileOwned only changes new objects or objects already controlled by owner.
// reader must bypass the manager cache to observe current resourceVersion/generation.
func reconcileOwned(ctx context.Context, c client.Client, reader client.Reader,
	scheme *runtime.Scheme, owner client.Object,
	obj client.Object, mutate func() error,
) error {
	ownerGVK, err := apiutil.GVKForObject(owner, scheme)
	if err != nil {
		return err
	}
	key := client.ObjectKeyFromObject(obj)
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		err := reader.Get(ctx, key, obj)
		if apierrors.IsNotFound(err) {
			if err := controllerutil.SetControllerReference(owner, obj, scheme); err != nil {
				return err
			}
			if err := mutate(); err != nil {
				return err
			}
			return c.Create(ctx, obj)
		}
		if err != nil {
			return err
		}
		if !obj.GetDeletionTimestamp().IsZero() {
			return fmt.Errorf("%T %s is being deleted", obj, key)
		}
		ref := metav1.GetControllerOf(obj)
		if ref == nil || ref.UID != owner.GetUID() || ref.Name != owner.GetName() ||
			ref.Kind != ownerGVK.Kind || ref.APIVersion != ownerGVK.GroupVersion().String() {
			return fmt.Errorf("refusing to adopt %T %s: not controlled by %s UID %s", obj, key, ownerGVK.Kind, owner.GetUID())
		}
		before := obj.DeepCopyObject()
		if err := mutate(); err != nil {
			return err
		}
		if equality.Semantic.DeepEqual(before, obj) {
			return nil
		}
		return c.Update(ctx, obj)
	})
}

// deleteOwned never removes a same-name resource belonging to anyone else.
// UID and resourceVersion preconditions protect the read/delete race, including
// deletion followed by recreation and a concurrent change of ownership.
func deleteOwned(ctx context.Context, c client.Client, reader client.Reader,
	scheme *runtime.Scheme, owner client.Object, obj client.Object,
) error {
	ownerGVK, err := apiutil.GVKForObject(owner, scheme)
	if err != nil {
		return err
	}
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		if err := reader.Get(ctx, client.ObjectKeyFromObject(obj), obj); err != nil {
			return client.IgnoreNotFound(err)
		}
		ref := metav1.GetControllerOf(obj)
		if ref == nil || ref.UID != owner.GetUID() || ref.Name != owner.GetName() ||
			ref.Kind != ownerGVK.Kind || ref.APIVersion != ownerGVK.GroupVersion().String() {
			return nil
		}
		if !obj.GetDeletionTimestamp().IsZero() {
			return fmt.Errorf("%T %s is still being deleted", obj, client.ObjectKeyFromObject(obj))
		}
		uid, version := obj.GetUID(), obj.GetResourceVersion()
		return client.IgnoreNotFound(c.Delete(ctx, obj, client.Preconditions{UID: &uid, ResourceVersion: &version}))
	})
}
