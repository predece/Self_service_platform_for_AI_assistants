import { NAMESPACE, type Change, type Collections, type Publication, type Resource, type Workload } from './resources';

function demoResource<S>(name: string, spec: S, ready: boolean, type: string, old?: Resource): Resource<S> {
  const generation = (old?.metadata.generation ?? 0) + 1;
  return {
    metadata: {
      name, namespace: NAMESPACE, generation,
      resourceVersion: String(Number(old?.metadata.resourceVersion ?? 0) + 1),
    },
    spec,
    status: {
      conditions: [{
        type, observedGeneration: generation, status: ready ? 'True' : 'False',
        reason: ready ? 'Available' : 'ScaledDown',
      }],
    },
  };
}

export function demoData(): Collections {
  return {
    workloads: [demoResource('gemma-assistant', {
      modelName: 'gemma:2b', replicas: 1,
      resources: { requests: { cpu: '500m', memory: '1Gi' }, limits: { cpu: '2', memory: '4Gi' } },
    }, true, 'Ready')],
    publications: [demoResource('my-gemma', {
      modelName: 'gemma:2b', backends: [{ serviceName: 'gemma-assistant', modelName: 'gemma:2b' }],
    }, true, 'Configured')],
  };
}

function replace<T extends Workload | Publication>(items: T[], next: T) {
  const i = items.findIndex(item => item.metadata.name === next.metadata.name);
  return i < 0 ? [...items, next] : items.map((item, index) => index === i ? next : item);
}

export function applyDemoChange(data: Collections, change: Change): Collections {
  const { name, original } = change;
  if (!original && data[change.collection].some(item => item.metadata.name === name)) {
    throw new Error('Это название уже занято');
  }
  if (change.collection === 'workloads') {
    const next = demoResource(name, change.spec, change.spec.replicas > 0, 'Ready', original);
    return { ...data, workloads: replace(data.workloads, next) };
  }
  const next = demoResource(name, change.spec, true, 'Configured', original);
  return { ...data, publications: replace(data.publications, next) };
}
