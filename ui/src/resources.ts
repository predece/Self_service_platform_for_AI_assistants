export const NAMESPACE = 'team-a';
export const MODELS = ['qwen2.5:0.5b', 'smollm2:360m-instruct-q4_0', 'smollm2:135m-instruct-q4_0'] as const;

export interface WorkloadSpec {
  modelName: string;
  replicas: number;
  resources: { requests: Quantities; limits: Quantities };
}
export type Quantities = { cpu: string; memory: string };
export type Backend = { serviceName: string; modelName: string };
export interface PublicationSpec {
  modelName?: string;
  backends?: Backend[];
}

interface Condition {
  type: string;
  status: 'True' | 'False' | 'Unknown';
  observedGeneration?: number;
  reason?: string;
  message?: string;
}

export interface Resource<S = WorkloadSpec | PublicationSpec> {
  metadata: {
    name: string;
    namespace?: string;
    resourceVersion?: string;
    generation?: number;
    deletionTimestamp?: string;
  };
  spec: S;
  status?: { conditions?: Condition[] };
}

export type Workload = Resource<WorkloadSpec>;
export type Publication = Resource<PublicationSpec>;
export type Collections = { workloads: Workload[]; publications: Publication[] };
export type Collection = keyof Collections;
export type Change =
  | { collection: 'workloads'; name: string; original?: Workload; spec: WorkloadSpec }
  | { collection: 'publications'; name: string; original?: Publication; spec: PublicationSpec };

export function aliasOf({ metadata }: Publication) {
  return (metadata.namespace || NAMESPACE) + '/' + metadata.name;
}

export function routes({ spec, metadata }: Publication): [Backend, Backend?] {
  const [main, backup] = spec.backends ?? [];
  return [main ?? { serviceName: metadata.name, modelName: spec.modelName || MODELS[0] }, backup];
}

export function publicationSpec(name: string, primary: Workload, backup?: Workload): PublicationSpec {
  const modelName = primary.spec.modelName;
  if (!backup && primary.metadata.name === name) return { modelName };
  const backend = (w: Workload) => ({ serviceName: w.metadata.name, modelName: w.spec.modelName });
  return { modelName, backends: backup ? [backend(primary), backend(backup)] : [backend(primary)] };
}

export function statusOf(resource: Resource, type: 'Ready' | 'Configured') {
  const { generation, deletionTimestamp } = resource.metadata;
  const condition = resource.status?.conditions?.find(item => item.type === type);
  if (deletionTimestamp) return { text: 'Удаляется', tone: 'idle' };
  if (generation == null || !condition || condition.observedGeneration !== generation ||
      condition.status === 'Unknown') {
    return { text: 'Ожидание', tone: 'pending' };
  }
  if (condition.status === 'True') {
    return { text: type === 'Ready' ? 'Готова' : 'Настроена', tone: 'success' };
  }
  if (type === 'Ready' && condition.reason === 'ScaledDown') {
    return { text: 'Остановлена', tone: 'idle' };
  }
  if (type === 'Ready' && condition.reason === 'Progressing') {
    return { text: 'Запускается', tone: 'pending' };
  }
  const detail = [condition.reason, condition.message].filter(Boolean).join(': ');
  return { text: 'Ошибка', tone: 'error', detail };
}

export function readyWorkloads(workloads: Workload[]) {
  return workloads.filter(item => statusOf(item, 'Ready').tone === 'success');
}

export function validateName(name: string) {
  if (!name) return 'Укажите название';
  if (name.length > 63) return 'Допустимо до 63 символов';
  if (!/^[a-z]([a-z0-9-]*[a-z0-9])?$/.test(name)) {
    return 'Начните с латинской буквы. Допустимы строчные буквы, цифры и дефис внутри имени.';
  }
}

// Match the AIWorkload CRD: decimal cores or integer millicores.
function millicores(value: string) {
  if (!/^([0-9]+m|[0-9]+([.][0-9]{1,3})?)$/.test(value)) return 0;
  return value.endsWith('m') ? Number(value.slice(0, -1)) : Math.round(Number(value) * 1000);
}

const scales: Record<string, number> = {
  n: 1e-9, u: 1e-6, m: 1e-3, '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18,
  Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40, Pi: 2 ** 50, Ei: 2 ** 60,
};

function bytes(value: string) {
  const match = /^\+?(\d+(?:\.\d*)?|\.\d+)([eE][+-]?\d+|[A-Za-z]*)$/.exec(value);
  if (!match) return 0;
  const unit = match[2] ?? '';
  const count = Number(match[1]) * (scales[unit] ?? Number('1' + unit));
  return Number.isInteger(count) && count > 0 && count <= 2 ** 40 ? count : 0;
}

export function validateResources({ requests, limits }: WorkloadSpec['resources']) {
  const errors: Partial<Record<'cpuRequest' | 'cpuLimit' | 'memoryRequest' | 'memoryLimit', string>> = {};
  const cpu = millicores(requests.cpu);
  const maxCpu = millicores(limits.cpu);
  const memory = bytes(requests.memory);
  const maxMemory = bytes(limits.memory);
  if (!cpu || !Number.isFinite(cpu)) errors.cpuRequest = 'Укажите CPU, например 500m';
  if (!maxCpu || !Number.isFinite(maxCpu)) errors.cpuLimit = 'Укажите CPU, например 2';
  else if (cpu > maxCpu) errors.cpuLimit = 'Лимит меньше запроса';
  if (!memory) errors.memoryRequest = 'От 1 байта до 1Ti';
  if (!maxMemory) errors.memoryLimit = 'От 1 байта до 1Ti';
  else if (memory > maxMemory) errors.memoryLimit = 'Лимит меньше запроса';
  return errors;
}
