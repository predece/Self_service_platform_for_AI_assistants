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
  server = { workloads: [workload()], publications: [] };
  requests = [];
  unavailable = false;
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ url, method, body, headers: options.headers });
    if (url.startsWith("/gateway/")) return response(server.gatewayStatus ? { message: "JWT required" } : { choices: [{ message: { content: "Authorized response" } }] }, server.gatewayStatus || 200);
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
  fireEvent.click(screen.getByLabelText('Авто-обновление'));
  await screen.findByText('local-qwen');
}
const edit = () => fireEvent.click(screen.getByTitle('Редактировать'));
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Сохранить (PATCH)' }));
const refresh = () => fireEvent.click(screen.getByTitle('Обновить'));
const publications = () => fireEvent.click(screen.getByRole('button', { name: /^Публикации/ }));

describe('real App with a controlled Kubernetes API', () => {
  it('uses the opened RV1 after a refresh to RV2 and reopens the conflict for explicit review', async () => {
    await open(); edit();
    expect(screen.getByLabelText('Memory Limit').value).toBe('1Gi');
    server.workloads = [workload('RV2', '2Gi')];
    refresh();
    await screen.findByText(/lim: 2\/2Gi/);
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
    expect(screen.getByRole('option', { name: /local-qwen/ })).toBeTruthy();
  });
  it('clears demo data and selection when switching back to the real API', async () => {
    await open();
    fireEvent.click(screen.getByLabelText('Режим: Живой Kube Proxy'));
    await screen.findByText('gemma-assistant');
    publications();
    fireEvent.change(screen.getByLabelText('Готовая нагрузка'), { target: { value: 'gemma-assistant' } });
    unavailable = true;
    fireEvent.click(screen.getByLabelText('Режим: Демо-стенд'));
    await screen.findByRole('alert');
    expect(screen.queryByText('my-gemma')).toBeNull();
    expect(screen.queryByRole('option', { name: /gemma-assistant/ })).toBeNull();
    expect(screen.getByLabelText('Готовая нагрузка').value).toBe('');
    expect(screen.getByRole('button', { name: 'Создать публикацию' }).disabled).toBe(true);
    expect(requests.filter(x => x.method === 'POST')).toHaveLength(0);
  });
  it('ignores a delayed response from a previous mode', async () => {
    let release;
    const delayed = new Promise(resolve => { release = resolve; });
    fetch.mockImplementation(() => delayed);
    render(<App />);
    fireEvent.click(screen.getByLabelText('Режим: Живой Kube Proxy'));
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
    fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'ui-check' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать нагрузку' }));
    const name = await screen.findByText('ui-check');
    fireEvent.click(within(name.closest('tr')).getByTitle('Редактировать'));
    fireEvent.change(screen.getByLabelText('Реплики'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Memory Limit'), { target: { value: '2Gi' } });
    save();
    await waitFor(() => expect(server.workloads.find(w => w.metadata.name === 'ui-check').spec.replicas).toBe(0));
    expect(server.workloads.find(w => w.metadata.name === 'ui-check').spec.resources.limits.memory).toBe('2Gi');
    fireEvent.click(within(screen.getByText('ui-check').closest('tr')).getByTitle('Удалить нагрузку'));
    await waitFor(() => expect(server.workloads).toHaveLength(1));
    expect(server.workloads[0].metadata.name).toBe('local-qwen');
  });
  it('preserves CRUD errors, current-generation readiness and publication-only deletion', async () => {
    await open();
    fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'local-qwen' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать нагрузку' }));
    await screen.findByText('already exists');
    server.workloads[0].metadata.generation = 2;
    refresh(); await screen.findByText('Ожидание');
    publications();
    expect(screen.getByRole('button', { name: 'Создать публикацию' }).disabled).toBe(true);
    server.workloads[0].status.conditions[0].observedGeneration = 2;
    refresh();
    await screen.findByRole('option', { name: /local-qwen/ });
    fireEvent.change(screen.getByLabelText('Готовая нагрузка'), { target: { value: 'local-qwen' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать публикацию' }));
    await screen.findByTitle('Удалить публикацию');
    expect(server.publications[0].spec.modelName).toBe('qwen2.5:0.5b');
    fireEvent.click(screen.getByTitle('Удалить публикацию'));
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
  expect(await screen.findByText('chat-main: smollm2:360m-instruct-q4_0 → chat-backup: smollm2:135m-instruct-q4_0')).toBeTruthy();
  expect(screen.getByText('team-a/chat')).toBeTruthy();
});

it('sends the team JWT only to Gateway, preserves the alias and shows auth errors', async () => {
  server.publications = [{ metadata: { name: 'chat', namespace: 'team-a', generation: 1 }, spec: {} }];
  render(<App />);
  await screen.findByText('local-qwen');
  fireEvent.click(screen.getByRole('button', { name: /Playground/ }));
  fireEvent.change(screen.getByLabelText('JWT команды (после включения лимитов)'), { target: { value: 'team-token' } });
  fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
  expect(await screen.findByText('Authorized response')).toBeTruthy();
  const request = requests.find(r => r.url.startsWith('/gateway/'));
  expect(request.headers.Authorization).toBe('Bearer team-token');
  expect(request.body.model).toBe('team-a/chat');
  expect(requests.filter(r => r.url.startsWith('/apis/')).every(r => !r.headers?.Authorization)).toBe(true);
  expect(localStorage.length).toBe(0);
  server.gatewayStatus = 401;
  fireEvent.change(screen.getByPlaceholderText('Введите промпт...'), { target: { value: 'again' } });
  fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
  expect(await screen.findByText(/JWT required/)).toBeTruthy();
});
