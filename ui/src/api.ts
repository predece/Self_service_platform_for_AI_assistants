import { NAMESPACE, type Change, type Collection, type Publication, type Workload } from './resources';

const API_VERSION = 'ai.platform.io/v1alpha1';
const collectionUrl = (key: Collection) => '/apis/' + API_VERSION + '/namespaces/' + NAMESPACE + '/ai' + key;
const itemUrl = (key: Collection, name: string) => collectionUrl(key) + '/' + encodeURIComponent(name);

export class ApiError extends Error {
  constructor(message: string, readonly detail = '', readonly status?: number) {
    super(message);
  }
}

export function asError(error: unknown) {
  return error instanceof ApiError ? error :
    new ApiError(error instanceof Error ? error.message : 'Не удалось выполнить запрос');
}

async function parseErrorMessage(response: Response): Promise<string> {
  const text = await response.text().catch(() => '');
  if (!text) return 'HTTP ' + response.status;
  try {
    const data = JSON.parse(text);
    const message = data?.message ?? data?.error?.message;
    if (typeof message === 'string') return message;
  } catch {
    // The proxy can return plain text.
  }
  return text;
}

const kubeErrors: Record<number, string> = {
  401: 'Требуется авторизация в Kubernetes',
  403: 'Недостаточно прав в Kubernetes',
  404: 'Ресурс не найден',
  409: 'Это название уже занято',
  422: 'Kubernetes отклонил параметры',
  429: 'Слишком много запросов к Kubernetes',
};

async function kube(url: string, options?: RequestInit): Promise<Response> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000), ...options }).catch(() => {
    throw new ApiError('Нет связи с Kubernetes');
  });
  if (!response.ok) {
    const { status } = response;
    const message = kubeErrors[status] ?? (status >= 500 ? 'Kubernetes недоступен' : 'Ошибка Kubernetes');
    throw new ApiError(message, await parseErrorMessage(response), status);
  }
  return response;
}

async function list<T>(collection: Collection): Promise<T[]> {
  const response = await kube(collectionUrl(collection));
  const data = await response.json().catch(() => null);
  if (!Array.isArray(data?.items)) throw new ApiError('Некорректный ответ Kubernetes');
  return data.items;
}

export async function fetchResources() {
  const [workloads, publications] = await Promise.all([
    list<Workload>('workloads'), list<Publication>('publications'),
  ]);
  return { workloads, publications };
}

export async function reloadResource(collection: Collection, name: string) {
  const response = await kube(itemUrl(collection, name));
  const item = await response.json();
  if (item?.metadata?.name !== name || !item.metadata.resourceVersion || !item.spec) {
    throw new ApiError('Не удалось получить новую версию');
  }
  return collection === 'workloads'
    ? { collection, original: item as Workload } as const
    : { collection, original: item as Publication } as const;
}

export async function saveResource(change: Change) {
  const { collection, name, original, spec } = change;
  if (!original) {
    await kube(collectionUrl(collection), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiVersion: API_VERSION,
        kind: collection === 'workloads' ? 'AIWorkload' : 'AIPublication',
        metadata: { name, namespace: NAMESPACE },
        spec,
      }),
    });
    return;
  }
  // Only the version captured on opening the form is safe for this edit.
  const { resourceVersion } = original.metadata;
  if (!resourceVersion) throw new ApiError('Нет resourceVersion. Откройте ресурс заново.');
  // JSON merge patch leaves omitted keys intact. Explicitly clear a removed route.
  const clearRoutes = change.collection === 'publications' &&
    change.original?.spec.backends && !change.spec.backends;
  await kube(itemUrl(collection, name), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/merge-patch+json' },
    body: JSON.stringify({
      metadata: { resourceVersion },
      spec: clearRoutes ? { ...spec, backends: null } : spec,
    }),
  });
}

export async function deleteResource(collection: Collection, name: string) {
  try {
    await kube(itemUrl(collection, name), { method: 'DELETE' });
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return false;
    throw error;
  }
}

const gatewayErrors: Record<number, string> = {
  401: 'Проверьте JWT в настройках подключения',
  403: 'Нет доступа к модели',
  404: 'Публикация не найдена в Gateway',
  429: 'Лимит токенов исчерпан',
};

export type Message = { role: 'user' | 'assistant'; content: string };

export async function sendPrompt(model: string, messages: Message[], token: string, signal: AbortSignal) {
  const offline = 'Не удалось подключиться к Gateway';
  const response = await fetch('/gateway/v1/chat/completions', {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify({ model, stream: false, max_tokens: 128, messages }),
  }).catch(() => { throw new ApiError(offline); });
  if (!response.ok) {
    const detail = await parseErrorMessage(response);
    throw new ApiError(gatewayErrors[response.status] ?? offline,
      token ? detail.replaceAll(token, '•••') : detail, response.status);
  }
  const data = await response.json().catch(() => null);
  const text = data?.choices?.[0]?.message?.content ?? data?.response;
  if (typeof text !== 'string' || !text.trim()) throw new ApiError('Gateway не вернул текст ответа');
  return text;
}
