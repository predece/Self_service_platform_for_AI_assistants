import React, { useState, useEffect } from 'react';
import { Cpu, Globe, MessageSquare, Plus, RefreshCw, Send, Trash2, Server } from 'lucide-react';

const API_GROUP = 'ai.platform.io';
const API_VERSION = 'v1alpha1';
const NAMESPACE = 'default';

export default function App() {
  const [activeTab, setActiveTab] = useState('workloads');
  const [demoMode, setDemoMode] = useState(true);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const [workloads, setWorkloads] = useState([
    { metadata: { name: 'gemma-assistant' }, spec: { model: 'gemma:2b', replicas: 1 }, status: { phase: 'Running' } }
  ]);
  const [publications, setPublications] = useState([
    { metadata: { name: 'my-gemma' }, spec: { workloadRef: 'gemma-assistant', path: '/my-gemma' }, status: { ready: true } }
  ]);

  const [newName, setNewName] = useState('');
  const [newModel, setNewModel] = useState('gemma:2b');

  const [selectedEndpoint, setSelectedEndpoint] = useState('/my-gemma');
  const [prompt, setPrompt] = useState('Как приготовить пельмени?');
  const [chatHistory, setChatHistory] = useState([]);
  const [sending, setSending] = useState(false);

  const fetchResources = async () => {
    if (demoMode) return;
    setLoading(true);
    try {
      const [wRes, pRes] = await Promise.all([
        fetch(`/apis/${API_GROUP}/${API_VERSION}/namespaces/${NAMESPACE}/aiworkloads`),
        fetch(`/apis/${API_GROUP}/${API_VERSION}/namespaces/${NAMESPACE}/aipublications`)
      ]);
      if (wRes.ok) {
        const wData = await wRes.json();
        setWorkloads(wData.items || []);
      }
      if (pRes.ok) {
        const pData = await pRes.json();
        setPublications(pData.items || []);
      }
      setStatusMsg('Синхронизировано с Kube API');
    } catch (err) {
      setStatusMsg('Ошибка связи с Kube Proxy (проверьте kubectl proxy --port=8001)');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchResources();
  }, [demoMode]);

  const handleCreateAssistant = async (e) => {
    e.preventDefault();
    if (!newName.trim()) return;

    const cleanName = newName.toLowerCase().replace(/[^a-z0-9-]/g, '-');
    const workloadPayload = {
      apiVersion: `${API_GROUP}/${API_VERSION}`,
      kind: 'AIWorkload',
      metadata: { name: cleanName, namespace: NAMESPACE },
      spec: { model: newModel, replicas: 1 }
    };

    const publicationPayload = {
      apiVersion: `${API_GROUP}/${API_VERSION}`,
      kind: 'AIPublication',
      metadata: { name: cleanName, namespace: NAMESPACE },
      spec: { workloadRef: cleanName, path: `/${cleanName}` }
    };

    if (demoMode) {
      setWorkloads([...workloads, { ...workloadPayload, status: { phase: 'Running' } }]);
      setPublications([...publications, { ...publicationPayload, status: { ready: true } }]);
      setSelectedEndpoint(`/${cleanName}`);
      setNewName('');
      setStatusMsg(`[Demo] Созданы AIWorkload и AIPublication для "${cleanName}"`);
      return;
    }

    try {
      await fetch(`/apis/${API_GROUP}/${API_VERSION}/namespaces/${NAMESPACE}/aiworkloads`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(workloadPayload)
      });
      await fetch(`/apis/${API_GROUP}/${API_VERSION}/namespaces/${NAMESPACE}/aipublications`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(publicationPayload)
      });
      setNewName('');
      setStatusMsg(`Ресурсы для ${cleanName} отправлены в Kube API`);
      fetchResources();
    } catch (err) {
      setStatusMsg('Ошибка создания CRD: ' + err.message);
    }
  };

  const handleDelete = async (name) => {
    if (demoMode) {
      setWorkloads(workloads.filter((w) => w.metadata.name !== name));
      setPublications(publications.filter((p) => p.metadata.name !== name));
      return;
    }
    await fetch(`/apis/${API_GROUP}/${API_VERSION}/namespaces/${NAMESPACE}/aiworkloads/${name}`, { method: 'DELETE' });
    await fetch(`/apis/${API_GROUP}/${API_VERSION}/namespaces/${NAMESPACE}/aipublications/${name}`, { method: 'DELETE' });
    fetchResources();
  };

  const handleSendPrompt = async (e) => {
    e.preventDefault();
    if (!prompt.trim()) return;

    const userMessage = { role: 'user', text: prompt };
    setChatHistory((prev) => [...prev, userMessage]);
    setPrompt('');
    setSending(true);

    if (demoMode) {
      setTimeout(() => {
        setChatHistory((prev) => [
          ...prev,
          {
            role: 'assistant',
            text: `[Ответ от ${selectedEndpoint} via Ollama]: Вскипятите воду, добавьте соль, закиньте пельмени и варите 5–7 минут после всплытия.`
          }
        ]);
        setSending(false);
      }, 600);
      return;
    }

    try {
      const res = await fetch(`/gateway${selectedEndpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: userMessage.text })
      });
      const data = await res.json();
      setChatHistory((prev) => [
        ...prev,
        { role: 'assistant', text: data.response || data.reply || JSON.stringify(data) }
      ]);
    } catch (err) {
      setChatHistory((prev) => [
        ...prev,
        { role: 'assistant', text: `Ошибка Gateway (${selectedEndpoint}): ${err.message}` }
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
            <button className="btn-icon" onClick={fetchResources} title="Обновить из K8s">
              <RefreshCw size={16} className={loading ? 'spin' : ''} />
            </button>
          )}
        </div>
      </header>

      {statusMsg && <div className="status-banner">{statusMsg}</div>}

      <nav className="tabs">
        <button className={activeTab === 'workloads' ? 'active' : ''} onClick={() => setActiveTab('workloads')}>
          <Cpu size={16} /> AI Workloads ({workloads.length})
        </button>
        <button className={activeTab === 'publications' ? 'active' : ''} onClick={() => setActiveTab('publications')}>
          <Globe size={16} /> Gateway Publications ({publications.length})
        </button>
        <button className={activeTab === 'playground' ? 'active' : ''} onClick={() => setActiveTab('playground')}>
          <MessageSquare size={16} /> Gateway Playground
        </button>
      </nav>

      <main className="main">
        {activeTab === 'workloads' && (
          <div className="grid">
            <div className="card">
              <h2>Развернуть нового ассистента</h2>
              <p className="hint">Создаёт CRD <code>AIWorkload</code> и <code>AIPublication</code>.</p>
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
                <button type="submit" className="btn-primary">
                  <Plus size={16} /> Задеплоить в кластер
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
                      <th>Статус</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {workloads.map((w) => (
                      <tr key={w.metadata.name}>
                        <td><strong>{w.metadata.name}</strong></td>
                        <td><code>{w.spec?.model}</code></td>
                        <td><span className="badge success">{w.status?.phase || 'Pending'}</span></td>
                        <td>
                          <button className="btn-danger" onClick={() => handleDelete(w.metadata.name)}>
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
            <table className="table">
              <thead>
                <tr>
                  <th>Имя публикации</th>
                  <th>Целевой Workload</th>
                  <th>URL эндпоинта</th>
                  <th>Статус</th>
                </tr>
              </thead>
              <tbody>
                {publications.map((p) => (
                  <tr key={p.metadata.name}>
                    <td><strong>{p.metadata.name}</strong></td>
                    <td>{p.spec?.workloadRef}</td>
                    <td><code>http://localhost:8080{p.spec?.path}</code></td>
                    <td><span className="badge success">Active</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {activeTab === 'playground' && (
          <div className="card chat-card">
            <div className="chat-header">
              <h2>Тестирование через Gateway</h2>
              <select value={selectedEndpoint} onChange={(e) => setSelectedEndpoint(e.target.value)}>
                {publications.map((p) => (
                  <option key={p.metadata.name} value={p.spec?.path}>
                    POST http://localhost:8080{p.spec?.path}
                  </option>
                ))}
              </select>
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
              <button type="submit" className="btn-primary" disabled={sending}>
                <Send size={16} /> {sending ? 'Отправка...' : 'Отправить'}
              </button>
            </form>
          </div>
        )}
      </main>
    </div>
  );
}
