import React, { useState, useEffect, useCallback } from 'react';
import {
  Cpu,
  Globe,
  MessageSquare,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  Server,
  Copy,
  Check,
  Eraser,
} from 'lucide-react';

const API_GROUP = 'ai.platform.io';
const API_VERSION = 'v1alpha1';
const NAMESPACE = 'default';
const GATEWAY_BASE_URL = 'http://localhost:8080';

const workloadsUrl = () =>
  `/apis/${API_GROUP}/${API_VERSION}/namespaces/${NAMESPACE}/aiworkloads`;
const publicationsUrl = () =>
  `/apis/${API_GROUP}/${API_VERSION}/namespaces/${NAMESPACE}/aipublications`;

export default function App() {
  const [activeTab, setActiveTab] = useState('workloads');
  const [demoMode, setDemoMode] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [copiedPath, setCopiedPath] = useState('');

  const [workloads, setWorkloads] = useState([
    {
      metadata: { name: 'gemma-assistant' },
      spec: { model: 'gemma:2b', replicas: 1 },
      status: { phase: 'Running' },
    },
  ]);
  const [publications, setPublications] = useState([
    {
      metadata: { name: 'my-gemma' },
      spec: { workloadRef: 'gemma-assistant', path: '/my-gemma' },
      status: { ready: true },
    },
  ]);

  const [newName, setNewName] = useState('');
  const [newModel, setNewModel] = useState('gemma:2b');
  const [newReplicas, setNewReplicas] = useState(1);

  const [selectedEndpoint, setSelectedEndpoint] = useState('/my-gemma');
  const [prompt, setPrompt] = useState('Как приготовить пельмени?');
  const [chatHistory, setChatHistory] = useState([]);
  const [sending, setSending] = useState(false);

  const fetchResources = useCallback(async (silent = false) => {
    if (demoMode) return;
    if (!silent) setLoading(true);
    try {
      const [wRes, pRes] = await Promise.all([
        fetch(workloadsUrl()),
        fetch(publicationsUrl()),
      ]);

      if (!wRes.ok || !pRes.ok) {
        throw new Error(`HTTP ${!wRes.ok ? wRes.status : pRes.status}`);
      }

      const [wData, pData] = await Promise.all([wRes.json(), pRes.json()]);
      const nextWorkloads = wData.items || [];
      const nextPublications = pData.items || [];

      setWorkloads(nextWorkloads);
      setPublications(nextPublications);

      if (nextPublications.length > 0) {
        setSelectedEndpoint((prev) => {
          const exists = nextPublications.some((p) => p.spec?.path === prev);
          return exists ? prev : nextPublications[0].spec?.path || '';
        });
      } else {
        setSelectedEndpoint('');
      }

      if (!silent) {
        setStatusMsg('Синхронизировано с Kube API');
      }
    } catch (err) {
      setStatusMsg(
        `Ошибка связи с Kube Proxy (${err.message}). Проверьте kubectl proxy --port=8001`
      );
    } finally {
      if (!silent) setLoading(false);
    }
  }, [demoMode]);

  useEffect(() => {
    if (demoMode) return;
    fetchResources(false);
    if (!autoRefresh) return;

    const timer = setInterval(() => {
      fetchResources(true);
    }, 5000);

    return () => clearInterval(timer);
  }, [demoMode, autoRefresh, fetchResources]);

  useEffect(() => {
    if (!demoMode) return;
    if (publications.length > 0) {
      const exists = publications.some((p) => p.spec?.path === selectedEndpoint);
      if (!exists) {
        setSelectedEndpoint(publications[0].spec?.path || '');
      }
    } else {
      setSelectedEndpoint('');
    }
  }, [demoMode, publications, selectedEndpoint]);

  const handleCreateAssistant = async (e) => {
    e.preventDefault();
    const cleanName = newName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .replace(/^-+|-+$/g, '');

    if (!cleanName) {
      setStatusMsg('Введите корректное имя инстанса (латиница, цифры, дефис)');
      return;
    }

    const replicasCount = Math.max(1, Number(newReplicas) || 1);
    const routePath = `/${cleanName}`;

    const workloadPayload = {
      apiVersion: `${API_GROUP}/${API_VERSION}`,
      kind: 'AIWorkload',
      metadata: { name: cleanName, namespace: NAMESPACE },
      spec: { model: newModel, replicas: replicasCount },
    };

    const publicationPayload = {
      apiVersion: `${API_GROUP}/${API_VERSION}`,
      kind: 'AIPublication',
      metadata: { name: cleanName, namespace: NAMESPACE },
      spec: { workloadRef: cleanName, path: routePath },
    };

    if (demoMode) {
      setWorkloads((prev) => [
        ...prev,
        { ...workloadPayload, status: { phase: 'Running' } },
      ]);
      setPublications((prev) => [
        ...prev,
        { ...publicationPayload, status: { ready: true } },
      ]);
      setSelectedEndpoint(routePath);
      setNewName('');
      setNewReplicas(1);
      setStatusMsg(`[Demo] Созданы AIWorkload и AIPublication для "${cleanName}"`);
      return;
    }

    setSubmitting(true);
    try {
      const [wRes, pRes] = await Promise.all([
        fetch(workloadsUrl(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(workloadPayload),
        }),
        fetch(publicationsUrl(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(publicationPayload),
        }),
      ]);

      if (!wRes.ok || !pRes.ok) {
        const errText = await (!wRes.ok ? wRes.text() : pRes.text());
        throw new Error(errText || `HTTP ${!wRes.ok ? wRes.status : pRes.status}`);
      }

      setSelectedEndpoint(routePath);
      setNewName('');
      setNewReplicas(1);
      setStatusMsg(`Ресурсы для "${cleanName}" отправлены в Kube API`);
      await fetchResources(true);
    } catch (err) {
      setStatusMsg(`Ошибка создания CRD: ${err.message}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (name) => {
    if (demoMode) {
      setWorkloads((prev) => prev.filter((w) => w.metadata.name !== name));
      setPublications((prev) => prev.filter((p) => p.metadata.name !== name));
      setStatusMsg(`[Demo] Удалены ресурсы "${name}"`);
      return;
    }

    try {
      const results = await Promise.all([
        fetch(`${workloadsUrl()}/${name}`, { method: 'DELETE' }),
        fetch(`${publicationsUrl()}/${name}`, { method: 'DELETE' }),
      ]);

      const failed = results.find((r) => !r.ok && r.status !== 404);
      if (failed) {
        throw new Error(`HTTP ${failed.status}`);
      }

      setStatusMsg(`Ресурсы "${name}" удалены`);
      await fetchResources(true);
    } catch (err) {
      setStatusMsg(`Ошибка удаления "${name}": ${err.message}`);
    }
  };

  const handleCopyUrl = async (path) => {
    const fullUrl = `${GATEWAY_BASE_URL}${path}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopiedPath(path);
      setTimeout(() => setCopiedPath(''), 1800);
    } catch {
      setStatusMsg(`Скопируйте вручную: ${fullUrl}`);
    }
  };

  const handleSendPrompt = async (e) => {
    e.preventDefault();
    if (!prompt.trim() || sending) return;
    if (!selectedEndpoint) {
      setStatusMsg('Выберите или создайте публикацию для отправки запроса в Gateway');
      return;
    }

    const userText = prompt.trim();
    setChatHistory((prev) => [...prev, { role: 'user', text: userText }]);
    setPrompt('');
    setSending(true);

    if (demoMode) {
      setTimeout(() => {
        setChatHistory((prev) => [
          ...prev,
          {
            role: 'assistant',
            text: `[Ответ от ${selectedEndpoint} via Ollama]: Вскипятите воду, добавьте соль, закиньте пельмени и варите 5–7 минут после всплытия.`,
          },
        ]);
        setSending(false);
      }, 500);
      return;
    }

    try {
      const res = await fetch(`/gateway${selectedEndpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: userText }),
      });

      if (!res.ok) {
        const errBody = await res.text();
        throw new Error(errBody || `HTTP ${res.status}`);
      }

      const contentType = res.headers.get('content-type') || '';
      let replyText = '';
      if (contentType.includes('application/json')) {
        const data = await res.json();
        replyText = data.response || data.reply || data.message || JSON.stringify(data);
      } else {
        replyText = await res.text();
      }

      setChatHistory((prev) => [...prev, { role: 'assistant', text: replyText }]);
    } catch (err) {
      setChatHistory((prev) => [
        ...prev,
        { role: 'assistant', text: `Ошибка Gateway (${selectedEndpoint}): ${err.message}` },
      ]);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <Server size={24} />
          <div>
            <h1>AI Self-Service Platform</h1>
            <span>Kubernetes Operator Dashboard</span>
          </div>
        </div>

        <div className="controls">
          <label className="mode-toggle">
            <input
              type="checkbox"
              checked={!demoMode}
              onChange={(e) => setDemoMode(!e.target.checked)}
            />
            <span>{demoMode ? 'Режим: Демо-стенд (Mock)' : 'Режим: Живой Kube Proxy'}</span>
          </label>

          {!demoMode && (
            <>
              <label className="mode-toggle" title="Автообновление каждые 5 сек">
                <input
                  type="checkbox"
                  checked={autoRefresh}
                  onChange={(e) => setAutoRefresh(e.target.checked)}
                />
                <span>Авто-синхронизация</span>
              </label>
              <button
                type="button"
                className="btn-icon"
                onClick={() => fetchResources(false)}
                title="Обновить из K8s"
              >
                <RefreshCw size={16} className={loading ? 'spin' : ''} />
              </button>
            </>
          )}
        </div>
      </header>

      {statusMsg && <div className="status-banner">{statusMsg}</div>}

      <nav className="tabs">
        <button
          type="button"
          className={activeTab === 'workloads' ? 'active' : ''}
          onClick={() => setActiveTab('workloads')}
        >
          <Cpu size={16} /> AI Workloads ({workloads.length})
        </button>
        <button
          type="button"
          className={activeTab === 'publications' ? 'active' : ''}
          onClick={() => setActiveTab('publications')}
        >
          <Globe size={16} /> Gateway Publications ({publications.length})
        </button>
        <button
          type="button"
          className={activeTab === 'playground' ? 'active' : ''}
          onClick={() => setActiveTab('playground')}
        >
          <MessageSquare size={16} /> Gateway Playground
        </button>
      </nav>

      <main className="main">
        {activeTab === 'workloads' && (
          <div className="grid">
            <div className="card">
              <h2>Развернуть нового ассистента</h2>
              <p className="hint">
                Создаёт CRD <code>AIWorkload</code> и <code>AIPublication</code>.
              </p>
              <form onSubmit={handleCreateAssistant} className="form">
                <label>
                  Имя инстанса
                  <input
                    type="text"
                    placeholder="например: my-gemma"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    required
                  />
                </label>
                <label>
                  Модель Ollama
                  <select value={newModel} onChange={(e) => setNewModel(e.target.value)}>
                    <option value="gemma:2b">gemma:2b</option>
                    <option value="gemma:7b">gemma:7b</option>
                    <option value="llama3:8b">llama3:8b</option>
                  </select>
                </label>
                <label>
                  Реплики
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={newReplicas}
                    onChange={(e) => setNewReplicas(e.target.value)}
                  />
                </label>
                <button type="submit" className="btn-primary" disabled={submitting}>
                  <Plus size={16} /> {submitting ? 'Деплой...' : 'Задеплоить в кластер'}
                </button>
              </form>
            </div>

            <div className="card">
              <h2>Активные AIWorkloads</h2>
              {workloads.length === 0 ? (
                <p className="empty">Нет запущенных воркеров.</p>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Имя CRD</th>
                      <th>Модель</th>
                      <th>Реплики</th>
                      <th>Статус</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {workloads.map((w) => (
                      <tr key={w.metadata.name}>
                        <td>
                          <strong>{w.metadata.name}</strong>
                        </td>
                        <td>
                          <code>{w.spec?.model}</code>
                        </td>
                        <td>{w.spec?.replicas ?? 1}</td>
                        <td>
                          <span className="badge success">
                            {w.status?.phase || 'Pending'}
                          </span>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn-danger"
                            onClick={() => handleDelete(w.metadata.name)}
                            title="Удалить ворклоад и публикацию"
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {activeTab === 'publications' && (
          <div className="card">
            <h2>Маршруты Gateway (AIPublications)</h2>
            {publications.length === 0 ? (
              <p className="empty">Нет активных публикаций.</p>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Имя публикации</th>
                    <th>Целевой Workload</th>
                    <th>URL эндпоинта</th>
                    <th>Статус</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {publications.map((p) => {
                    const path = p.spec?.path || '';
                    const isCopied = copiedPath === path;
                    return (
                      <tr key={p.metadata.name}>
                        <td>
                          <strong>{p.metadata.name}</strong>
                        </td>
                        <td>{p.spec?.workloadRef}</td>
                        <td>
                          <code>
                            {GATEWAY_BASE_URL}
                            {path}
                          </code>
                        </td>
                        <td>
                          <span className="badge success">
                            {p.status?.ready === false ? 'Pending' : 'Active'}
                          </span>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn-icon"
                            onClick={() => handleCopyUrl(path)}
                            title="Скопировать URL"
                          >
                            {isCopied ? <Check size={14} /> : <Copy size={14} />}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}

        {activeTab === 'playground' && (
          <div className="card chat-card">
            <div className="chat-header">
              <h2>Тестирование через Gateway</h2>
              <div className="controls">
                <select
                  value={selectedEndpoint}
                  onChange={(e) => setSelectedEndpoint(e.target.value)}
                  disabled={publications.length === 0}
                >
                  {publications.length === 0 ? (
                    <option value="">Нет доступных эндпоинтов</option>
                  ) : (
                    publications.map((p) => (
                      <option key={p.metadata.name} value={p.spec?.path}>
                        POST {GATEWAY_BASE_URL}
                        {p.spec?.path}
                      </option>
                    ))
                  )}
                </select>
                {chatHistory.length > 0 && (
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={() => setChatHistory([])}
                    title="Очистить историю чата"
                  >
                    <Eraser size={16} />
                  </button>
                )}
              </div>
            </div>

            <div className="chat-window">
              {chatHistory.length === 0 && (
                <div className="empty">Отправьте тестовый запрос...</div>
              )}
              {chatHistory.map((msg, i) => (
                <div key={i} className={`msg ${msg.role}`}>
                  <strong>{msg.role === 'user' ? 'Вы:' : 'Модель:'}</strong>
                  <p>{msg.text}</p>
                </div>
              ))}
            </div>

            <form onSubmit={handleSendPrompt} className="chat-input">
              <input
                type="text"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Введите промпт..."
              />
              <button
                type="submit"
                className="btn-primary"
                disabled={sending || !selectedEndpoint}
              >
                <Send size={16} /> {sending ? 'Отправка...' : 'Отправить'}
              </button>
            </form>
          </div>
        )}
      </main>
    </div>
  );
}
