import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';

const workload = (version = 'RV1', memory = '1Gi') => ({
  metadata: { name: 'local-qwen', namespace: 'team-a', generation: 1, resourceVersion: version },
  spec: { modelName: 'qwen2.5:0.5b', replicas: 1, resources: {
    requests: { cpu: '250m', memory: '512Mi' }, limits: { cpu: '2', memory },
  } },
  status: { conditions: [{ type: 'Ready', status: 'True', observedGeneration: 1 }] },
});
const response = (data, status = 200) => new Response(JSON.stringify(data), { status });
let server;
let requests;
let unavailable;
beforeEach(() => {
  // Node 26 can shadow jsdom's Web Storage with an unconfigured global.
  vi.stubGlobal('localStorage', jsdom.window.localStorage);
  vi.stubGlobal('sessionStorage', jsdom.window.sessionStorage);
  server = { workloads: [workload()], publications: [] };
  requests = [];
  unavailable = false;
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ url, method, body, headers: options.headers });
    if (url.startsWith('/gateway/')) return response(server.gatewayStatus
      ? { message: server.gatewayDetail ?? 'JWT required' }
      : { choices: [{ message: { content: server.answer ?? 'Authorized response' } }] }, server.gatewayStatus || 200);
    if (unavailable) return response({ message: 'Service Unavailable' }, 503);
    const plural = url.includes('/aiworkloads') ? 'workloads' : 'publications';
    const name = url.split('/')[7];
    const items = server[plural];
    if (method === 'GET') return response(name ? items.find(x => x.metadata.name === name) : { items });
    if (method === 'PATCH') {
      const target = items.find(x => x.metadata.name === name);
      if (body.metadata?.resourceVersion !== target.metadata.resourceVersion) {
        return response({ message: 'object has been modified' }, 409);
      }
      target.spec = body.spec;
      target.metadata.resourceVersion = 'RV3';
      return response(target);
    }
    if (method === 'POST') {
      if (items.some(x => x.metadata.name === body.metadata.name)) return response({ message: 'already exists' }, 409);
      items.push({ ...body, metadata: { ...body.metadata, generation: 1, resourceVersion: 'RV1' } });
      return response(body, 201);
    }
    if (method === 'DELETE') {
      server[plural] = items.filter(x => x.metadata.name !== name);
      return response({});
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
async function open() {
  render(<App />);
  fireEvent.click(screen.getByRole('switch', { name: 'Автообновление' }));
  await screen.findByText('local-qwen');
}
const button = name => screen.getByRole('button', { name });
const click = name => fireEvent.click(button(name));
const submit = name => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
const edit = (row = screen) => {
  fireEvent.click(row.getByRole('button', { name: 'Действия' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Редактировать' }));
};
const remove = row => {
  fireEvent.click(row.getByRole('button', { name: 'Действия' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Удалить' }));
  submit('Удалить');
};
const mode = name => {
  click(/^Режим:/);
  fireEvent.click(screen.getByRole('menuitem', { name }));
};
const change = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => submit('Сохранить');
const refresh = () => fireEvent.click(screen.getByTitle('Обновить'));
const publications = () => fireEvent.click(screen.getByRole('button', { name: /^Публикации/ }));

describe('real App with a controlled Kubernetes API', () => {
  it('uses the opened RV1 after a refresh to RV2 and reopens the conflict for explicit review', async () => {
    await open(); edit();
    expect(screen.getByLabelText('Memory Limit').value).toBe('1Gi');
    server.workloads = [workload('RV2', '2Gi')];
    refresh();
    await waitFor(() => {
      const amounts = within(screen.getByText('local-qwen').closest('tr')).getAllByTitle('Limit');
      expect(amounts.map(cell => cell.textContent)).toEqual(['2', '2Gi']);
    });
    expect(screen.getByLabelText('Memory Limit').value).toBe('1Gi');
    save();
    await screen.findByText(/Конфликт версии ресурса \(409\).*Данные обновлены/);
    const patches = requests.filter(x => x.method === 'PATCH');
    expect(patches).toHaveLength(1);
    expect(patches[0].body.metadata.resourceVersion).toBe('RV1');
    expect(server.workloads[0].spec.resources.limits.memory).toBe('2Gi');
    expect(screen.getByLabelText('Memory Limit').value).toBe('2Gi');
    fireEvent.change(screen.getByLabelText('Memory Limit'), { target: { value: '3Gi' } });
    save();
    await waitFor(() => expect(server.workloads[0].spec.resources.limits.memory).toBe('3Gi'));
    expect(requests.filter(x => x.method === 'PATCH')[1].body.metadata.resourceVersion).toBe('RV2');
  });
  it('keeps the conflict visible and blocks retry when reloading the object fails', async () => {
    await open(); edit();
    server.workloads = [workload('RV2', '2Gi')];
    const api = fetch.getMockImplementation();
    fetch.mockImplementation((url, options) => {
      if (!options?.method && url.endsWith('/aiworkloads/local-qwen')) {
        return Promise.reject(new Error('offline'));
      }
      return api(url, options);
    });
    save();
    await screen.findByText(/Конфликт версии ресурса.*Не удалось перечитать ресурс/);
    expect(button('Сохранить').disabled).toBe(true);
    save();
    await screen.findByText(/Нет resourceVersion/);
    expect(requests.filter(x => x.method === 'PATCH')).toHaveLength(1);
    expect(server.workloads[0].spec.resources.limits.memory).toBe('2Gi');
  });
  it('refuses to PATCH a form without resourceVersion', async () => {
    delete server.workloads[0].metadata.resourceVersion;
    await open(); edit(); save();
    await screen.findByText(/Нет resourceVersion/);
    expect(requests.filter(x => x.method === 'PATCH')).toHaveLength(0);
  });
  it('shows loading then API 503 with no fictional ready resources, and recovers', async () => {
    unavailable = true;
    render(<App />);
    expect(screen.getByRole('status').textContent).toContain('Загрузка');
    await screen.findByRole('alert');
    expect(screen.queryByText('gemma-assistant')).toBeNull();
    expect(screen.queryByText('Готова')).toBeNull();
    publications();
    expect(screen.queryByText('my-gemma')).toBeNull();
    expect(screen.getByRole('button', { name: 'Создать публикацию' }).disabled).toBe(true);
    unavailable = false; refresh();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    click('Создать публикацию');
    expect(within(screen.getByLabelText('Основная модель')).getByRole('option', { name: /local-qwen/ })).toBeTruthy();
  });
  it('clears demo data and selection when switching back to the real API', async () => {
    await open();
    mode('Демо-режим');
    await screen.findByText('gemma-assistant');
    publications();
    click('Создать публикацию');
    change('Основная модель', 'gemma-assistant');
    expect(screen.getByLabelText('Основная модель').value).toBe('gemma-assistant');
    unavailable = true;
    mode('Kubernetes');
    await screen.findByRole('alert');
    expect(screen.queryByText('my-gemma')).toBeNull();
    expect(screen.queryByRole('option', { name: /gemma-assistant/ })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Создать публикацию' }).disabled).toBe(true);
    unavailable = false; refresh();
    await waitFor(() => expect(button('Создать публикацию').disabled).toBe(false));
    click('Создать публикацию');
    expect(screen.getByLabelText('Основная модель').value).toBe('');
    expect(screen.queryByRole('option', { name: /gemma-assistant/ })).toBeNull();
    expect(requests.filter(x => x.method === 'POST')).toHaveLength(0);
  });
  it('ignores a delayed response from a previous mode', async () => {
    let release;
    const delayed = new Promise(resolve => { release = resolve; });
    fetch.mockImplementation(() => delayed);
    render(<App />);
    mode('Демо-режим');
    await act(async () => { release(response({ items: [workload()] })); });
    expect(screen.queryByText('local-qwen')).toBeNull();
    expect(screen.getByText('gemma-assistant')).toBeTruthy();
  });
  it('marks retained real data as stale after API failure', async () => {
    await open(); unavailable = true; refresh();
    expect((await screen.findByRole('alert')).textContent).toContain('неактуальны');
    expect(screen.getByText('local-qwen')).toBeTruthy();
  });
  it('creates, edits replicas and memory, then deletes a real workload', async () => {
    await open();
    click('Создать нагрузку');
    change('Название', 'ui-check');
    submit('Создать нагрузку');
    const name = await screen.findByText('ui-check');
    edit(within(name.closest('tr')));
    fireEvent.change(screen.getByLabelText('Реплики'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Memory Limit'), { target: { value: '2Gi' } });
    save();
    await waitFor(() => expect(server.workloads.find(w => w.metadata.name === 'ui-check').spec.replicas).toBe(0));
    expect(server.workloads.find(w => w.metadata.name === 'ui-check').spec.resources.limits.memory).toBe('2Gi');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    remove(within(screen.getByText('ui-check').closest('tr')));
    await waitFor(() => expect(server.workloads).toHaveLength(1));
    expect(server.workloads[0].metadata.name).toBe('local-qwen');
  });
  it('preserves CRUD errors, current-generation readiness and publication-only deletion', async () => {
    await open();
    click('Создать нагрузку');
    change('Название', 'local-qwen');
    submit('Создать нагрузку');
    await screen.findByText('already exists');
    click('Отмена');
    server.workloads[0].metadata.generation = 2;
    refresh(); await screen.findByText('Ожидание');
    publications();
    expect(screen.getByRole('button', { name: 'Создать публикацию' }).disabled).toBe(true);
    server.workloads[0].status.conditions[0].observedGeneration = 2;
    refresh();
    await waitFor(() => expect(button('Создать публикацию').disabled).toBe(false));
    click('Создать публикацию');
    await within(screen.getByLabelText('Основная модель')).findByRole('option', { name: /local-qwen/ });
    change('Основная модель', 'local-qwen');
    submit('Создать публикацию');
    await screen.findByText('team-a/local-qwen');
    expect(server.publications[0].spec.modelName).toBe('qwen2.5:0.5b');
    remove(screen);
    await waitFor(() => expect(server.publications).toHaveLength(0));
    expect(server.workloads).toHaveLength(1);
    expect(requests.filter(x => x.method === 'DELETE').every(x => x.url.includes('/aipublications/'))).toBe(true);
  });
});

// R-1 resources created through YAML remain understandable in the existing UI.
it('shows primary and backup models in order without changing the public alias', async () => {
  server.publications = [{ metadata: { name: 'chat', namespace: 'team-a', generation: 1 },
    spec: { backends: [{ serviceName: 'chat-main', modelName: 'smollm2:360m-instruct-q4_0' },
      { serviceName: 'chat-backup', modelName: 'smollm2:135m-instruct-q4_0' }] } }];
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: /Публикации/ }));
  const cells = within((await screen.findByText('chat-main')).closest('tr')).getAllByRole('cell');
  expect(within(cells[1]).getByText('chat-main')).toBeTruthy();
  expect(within(cells[1]).getByText('smollm2:360m-instruct-q4_0')).toBeTruthy();
  expect(within(cells[2]).getByText('chat-backup')).toBeTruthy();
  expect(within(cells[2]).getByText('smollm2:135m-instruct-q4_0')).toBeTruthy();
  expect(screen.getByText('team-a/chat')).toBeTruthy();
});

it('sends the team JWT only to Gateway, preserves the alias and shows auth errors', async () => {
  server.publications = [{ metadata: { name: 'chat', namespace: 'team-a', generation: 1 }, spec: {} }];
  render(<App />);
  await screen.findByText('local-qwen');
  fireEvent.click(screen.getByRole('button', { name: /Playground/ }));
  click('Настройки подключения');
  change('JWT команды', 'team-token');
  save();
  change('Сообщение', 'Привет! Проверь работу маршрута.');
  fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
  expect(await screen.findByText('Authorized response')).toBeTruthy();
  const request = requests.find(r => r.url.startsWith('/gateway/'));
  expect(request.headers.Authorization).toBe('Bearer team-token');
  expect(fetch.mock.calls.find(([url]) => url.startsWith('/gateway/'))[1].redirect).toBe('error');
  expect(request.body.model).toBe('team-a/chat');
  expect(requests.filter(r => r.url.startsWith('/apis/')).every(r => !r.headers?.Authorization)).toBe(true);
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
  server.gatewayStatus = 401;
  change('Сообщение', 'again');
  fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
  expect(await screen.findByText(/JWT required/)).toBeTruthy();
  expect(screen.getByText('Проверьте JWT в настройках подключения')).toBeTruthy();
  refresh();
  await waitFor(() => expect(button('Обновить').disabled).toBe(false));
  expect(requests.slice(-2).every(r => r.url.startsWith('/apis/') && !r.headers?.Authorization)).toBe(true);
});

const publication = (name = 'chat') => ({
  metadata: { name, namespace: 'team-a', generation: 1, resourceVersion: 'PUB1' },
  spec: { modelName: 'qwen2.5:0.5b' },
  status: { conditions: [{ type: 'Configured', status: 'True', observedGeneration: 1 }] },
});

function addBackup() {
  const backup = workload();
  backup.metadata.name = 'standby';
  backup.spec.modelName = 'smollm2:135m-instruct-q4_0';
  server.workloads.push(backup);
}

describe('publication editor', () => {
  it('creates ordered distinct backends and removes a backup with a versioned merge patch', async () => {
    addBackup();
    await open(); publications(); click('Создать публикацию');
    change('Основная модель', 'local-qwen');
    const select = screen.getByLabelText('Резервная модель');
    expect(within(select).queryByRole('option', { name: /local-qwen/ })).toBeNull();
    change('Резервная модель', 'standby');
    submit('Создать публикацию');
    await screen.findByText('team-a/local-qwen');
    const post = requests.find(r => r.method === 'POST');
    expect(post.body).toEqual({
      apiVersion: 'ai.platform.io/v1alpha1', kind: 'AIPublication',
      metadata: { name: 'local-qwen', namespace: 'team-a' },
      spec: { modelName: 'qwen2.5:0.5b', backends: [
        { serviceName: 'local-qwen', modelName: 'qwen2.5:0.5b' },
        { serviceName: 'standby', modelName: 'smollm2:135m-instruct-q4_0' },
      ] },
    });
    edit();
    expect(screen.getByLabelText('Резервная модель').value).toBe('standby');
    change('Резервная модель', '');
    save();
    await screen.findByText('Публикация обновлена');
    const patch = requests.find(r => r.method === 'PATCH');
    expect(patch.headers['Content-Type']).toBe('application/merge-patch+json');
    expect(patch.body).toEqual({
      metadata: { resourceVersion: 'RV1' }, spec: { modelName: 'qwen2.5:0.5b', backends: null },
    });
  });
  it('uses explicit matching Service for a custom alias and reloads publication conflicts', async () => {
    addBackup();
    await open(); publications(); click('Создать публикацию');
    change('Название', 'assistant');
    change('Основная модель', 'local-qwen');
    submit('Создать публикацию');
    await screen.findByText('team-a/assistant');
    expect(server.publications[0].spec.backends).toEqual([{ serviceName: 'local-qwen', modelName: 'qwen2.5:0.5b' }]);
    edit();
    server.publications[0].metadata.resourceVersion = 'PUB2';
    server.publications[0].spec.backends = [{ serviceName: 'standby', modelName: 'smollm2:135m-instruct-q4_0' }];
    save();
    await screen.findByText(/Конфликт версии ресурса.*Данные обновлены/);
    expect(screen.getByLabelText('Основная модель').value).toBe('standby');
    expect(requests.filter(r => r.method === 'PATCH')).toHaveLength(1);
    save();
    await screen.findByText('Публикация обновлена');
    expect(requests.filter(r => r.method === 'PATCH').map(r => r.body.metadata.resourceVersion)).toEqual(['RV1', 'PUB2']);
  });
  it('blocks submission if the chosen workload generation changes while the form is open', async () => {
    await open(); publications(); click('Создать публикацию');
    change('Основная модель', 'local-qwen');
    server.workloads[0].metadata.generation++;
    refresh();
    await waitFor(() => expect(screen.getByLabelText('Основная модель').disabled).toBe(true));
    submit('Создать публикацию');
    expect(requests.some(r => r.method === 'POST')).toBe(false);
  });
  it('keeps publication configuration separate from workload readiness and checks both generations', async () => {
    server.publications = [publication()];
    server.workloads[0].status.conditions[0] = {
      type: 'Ready', status: 'False', observedGeneration: 1, reason: 'ScaledDown',
    };
    await open();
    expect(screen.getByText('Остановлена')).toBeTruthy();
    publications();
    expect(screen.getByText('Настроена')).toBeTruthy();
    expect(button('Создать публикацию').disabled).toBe(true);
    server.publications[0].metadata.generation++;
    refresh();
    await screen.findByText('Ожидание');
    expect(screen.queryByText('Настроена')).toBeNull();
  });
});

it('validates DNS labels, integer replicas and resource quantities before sending a request', async () => {
  await open(); click('Создать нагрузку');
  change('Название', 'Bad name');
  change('Реплики', '0.5');
  change('CPU Request', '0.0015');
  change('Memory Request', '2Ti');
  submit('Создать нагрузку');
  expect(screen.getAllByRole('alert')).toHaveLength(4);
  change('Название', 'test-1');
  change('Реплики', '2');
  change('CPU Request', '2200m');
  change('Memory Request', '4500Mi');
  expect(screen.getAllByText('Лимит меньше запроса')).toHaveLength(2);
  expect(requests.some(r => r.method === 'POST')).toBe(false);
  change('CPU Request', '1.25');
  change('Memory Request', '512Mi');
  submit('Создать нагрузку');
  await screen.findByText('test-1');
  expect(requests.filter(r => r.method === 'POST')).toHaveLength(1);
});

it('requires confirmation before deletion and keeps the dialog open on failure', async () => {
  await open();
  click('Действия');
  fireEvent.click(screen.getByRole('menuitem', { name: 'Удалить' }));
  click('Отмена');
  expect(requests.some(r => r.method === 'DELETE')).toBe(false);
  unavailable = true;
  remove(screen);
  await screen.findByText('Service Unavailable');
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(screen.queryByText('Нагрузка удалена')).toBeNull();
  expect(server.workloads).toHaveLength(1);
});

describe('Playground', () => {
  it.each([
    [401, 'Проверьте JWT в настройках подключения'],
    [403, 'Нет доступа к модели'],
    [404, 'Публикация не найдена в Gateway'],
    [429, 'Лимит токенов исчерпан'],
  ])('handles HTTP %i with redacted Gateway details', async (status, message) => {
    server.publications = [publication()];
    server.gatewayStatus = status;
    server.gatewayDetail = 'Bearer test-secret';
    await open(); click('Playground');
    click('Настройки подключения'); change('JWT команды', 'test-secret'); save();
    change('Сообщение', 'Запрос'); click('Отправить');
    await screen.findByText(message);
    expect(screen.getByRole('alert').textContent).not.toContain('test-secret');
    expect(screen.queryByText('Authorized response')).toBeNull();
  });

  it('sends only on Enter, renders code as text and separates conversations per alias', async () => {
    server.publications = [publication(), publication('backup')];
    server.answer = 'Код\n```html\n<script>unsafe</script>\n```';
    await open(); click('Playground');
    const input = screen.getByLabelText('Сообщение');
    change('Сообщение', 'Первая строка');
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(requests.some(r => r.method === 'POST')).toBe(false);
    change('Сообщение', 'Первая строка\nВторая строка');
    fireEvent.keyDown(input, { key: 'Enter' });
    const code = await screen.findByText('<script>unsafe</script>');
    expect(code.tagName).toBe('CODE');
    expect(code.querySelector('script')).toBeNull();
    change('Сообщение', 'Продолжай'); click('Отправить');
    await waitFor(() => expect(screen.getAllByText('Код')).toHaveLength(2));
    expect(requests.at(-1).body.messages.map(m => m.role)).toEqual(['user', 'assistant', 'user']);
    change('Публикация', 'team-a/backup');
    expect(screen.queryByText('Продолжай')).toBeNull();
    change('Сообщение', 'Другой диалог'); click('Отправить');
    await screen.findByText('Код');
    expect(requests.at(-1).body.messages).toEqual([{ role: 'user', content: 'Другой диалог' }]);
    click('Очистить историю');
    expect(screen.queryByText('Код')).toBeNull();
    change('Публикация', 'team-a/chat');
    expect(screen.getByText('Продолжай')).toBeTruthy();
  });

  it('clears credentials when switching modes and makes no Gateway requests in demo mode', async () => {
    server.publications = [publication()];
    await open(); click('Playground');
    click('Настройки подключения'); change('JWT команды', 'team-token'); save();
    mode('Демо-режим');
    change('Сообщение', 'Тест'); click('Отправить');
    expect(screen.getByRole('status', { name: 'Ожидание ответа' })).toBeTruthy();
    expect(requests.every(r => !r.url.startsWith('/gateway/'))).toBe(true);
    mode('Kubernetes');
    await screen.findByRole('option', { name: 'team-a/chat' });
    click('Настройки подключения');
    expect(screen.getByLabelText('JWT команды').value).toBe('');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
});
