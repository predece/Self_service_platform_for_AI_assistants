import React, { useState, useEffect, useCallback, useRef } from 'react';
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
  Pencil,
  X,
} from 'lucide-react';

const API_GROUP = 'ai.platform.io';
const API_VERSION = 'v1alpha1';
const NAMESPACE = 'team-a';
const GATEWAY_BASE_URL = '/gateway';

const collectionUrl = (resource) =>
  `/apis/${API_GROUP}/${API_VERSION}/namespaces/${NAMESPACE}/${resource}`;

const itemUrl = (resource, name) =>
  `${collectionUrl(resource)}/${encodeURIComponent(name)}`;

function getCondition(resource, type) {
  return resource?.status?.conditions?.find((item) => item.type === type) ?? null;
}

function isWorkloadReadyCurrentGen(workload) {
  const cond = getCondition(workload, 'Ready');
  return Boolean(
    cond &&
      cond.status === 'True' &&
      cond.observedGeneration === workload?.metadata?.generation
  );
}

function renderStatusView(resource, type, trueLabel) {
  const generation = resource?.metadata?.generation;
  const cond = getCondition(resource, type);

  if (!cond || cond.observedGeneration !== generation || cond.status === 'Unknown') {
    return { text: 'Ожидание', variant: 'pending' };
  }
  if (cond.status === 'True') {
    return { text: trueLabel, variant: 'success' };
  }
  if (type === 'Ready' && cond.reason === 'ScaledDown') {
    return { text: 'Остановлена', variant: 'pending' };
  }

  if (type === 'Ready' && cond.reason === 'Progressing') {
    return { text: 'Запускается', variant: 'pending' };
  }

  const detail = [cond.reason, cond.message].filter(Boolean).join(': ');
  return { text: detail || 'Ошибка', variant: 'error' };
}

async function parseErrorMessage(res) {
  const text = await res.text().catch(() => '');
  if (!text) return `HTTP ${res.status}`;
  try {
    const parsed = JSON.parse(text);
    return parsed?.message || text;
  } catch {
    return text;
  }
}

const DEMO_WORKLOADS = [
    {
      metadata: { name: 'gemma-assistant', namespace: NAMESPACE, generation: 1, resourceVersion: '1' },
      spec: {
        modelName: 'gemma:2b',
        replicas: 1,
        resources: {
          requests: { cpu: '500m', memory: '1Gi' },
          limits: { cpu: '2', memory: '4Gi' },
        },
      },
      status: {
        conditions: [{ type: 'Ready', status: 'True', observedGeneration: 1 }],
      },
    },
  ];

const DEMO_PUBLICATIONS = [
    {
      metadata: { name: 'my-gemma', namespace: NAMESPACE, generation: 1, resourceVersion: '1' },
      spec: { modelName: 'gemma:2b' },
      status: {
        conditions: [{ type: 'Configured', status: 'True', observedGeneration: 1 }],
      },
    },
  ];


export default function App() {
  const [activeTab, setActiveTab] = useState('workloads');
  const [demoMode, setDemoMode] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [pubSubmitting, setPubSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [formError, setFormError] = useState('');
  const [pubError, setPubError] = useState('');
  const [copiedAlias, setCopiedAlias] = useState('');

  const [workloads, setWorkloads] = useState([]);
  const [publications, setPublications] = useState([]);
  const [loadError, setLoadError] = useState('');
  const requestVersion = useRef(0);
  const modeRef = useRef(false);

  // Состояние формы создания/редактирования нагрузки (UI-2)
  const [editingWorkloadName, setEditingWorkloadName] = useState(null);
  const [editingResourceVersion, setEditingResourceVersion] = useState(null);
  const [nameInput, setNameInput] = useState('');
  const [modelNameInput, setModelNameInput] = useState('qwen2.5:0.5b');
  const [replicasInput, setReplicasInput] = useState(1);
  const [cpuRequestInput, setCpuRequestInput] = useState('500m');
  const [memoryRequestInput, setMemoryRequestInput] = useState('1Gi');
  const [cpuLimitInput, setCpuLimitInput] = useState('2');
  const [memoryLimitInput, setMemoryLimitInput] = useState('4Gi');

  // Состояние формы создания публикации (UI-3)
  const [pubNameInput, setPubNameInput] = useState('');
  const [selectedWorkloadName, setSelectedWorkloadName] = useState('');

  // Playground
  const [selectedAlias, setSelectedAlias] = useState('');
  const [prompt, setPrompt] = useState('Привет! Проверь работу маршрута.');
  const [chatHistory, setChatHistory] = useState([]);
  const [sending, setSending] = useState(false);
  const [teamToken, setTeamToken] = useState('');

  const readyWorkloads = workloads.filter(isWorkloadReadyCurrentGen);

  const resetWorkloadForm = () => {
    setEditingWorkloadName(null);
    setEditingResourceVersion(null);
    setNameInput('');
    setModelNameInput('qwen2.5:0.5b');
    setReplicasInput(1);
    setCpuRequestInput('500m');
    setMemoryRequestInput('1Gi');
    setCpuLimitInput('2');
    setMemoryLimitInput('4Gi');
    setFormError('');
  };

  const startEditWorkload = useCallback((workload, errorText = '') => {
    setEditingWorkloadName(workload.metadata.name);
    setEditingResourceVersion(workload.metadata.resourceVersion || null);
    setNameInput(workload.metadata.name);
    setModelNameInput(workload.spec?.modelName || '');
    setReplicasInput(workload.spec?.replicas ?? 0);
    setCpuRequestInput(workload.spec?.resources?.requests?.cpu || '');
    setMemoryRequestInput(workload.spec?.resources?.requests?.memory || '');
    setCpuLimitInput(workload.spec?.resources?.limits?.cpu || '');
    setMemoryLimitInput(workload.spec?.resources?.limits?.memory || '');
    setFormError(errorText);
    setActiveTab('workloads');
  }, []);

  const fetchResources = useCallback(
    async (silent = false) => {
      if (demoMode || modeRef.current) return;
      const version = ++requestVersion.current;
      if (!silent) setLoading(true);
      try {
        const [wRes, pRes] = await Promise.all([
          fetch(collectionUrl('aiworkloads')),
          fetch(collectionUrl('aipublications')),
        ]);

        if (!wRes.ok) {
          throw new Error(await parseErrorMessage(wRes));
        }
        if (!pRes.ok) {
          throw new Error(await parseErrorMessage(pRes));
        }

        const [wData, pData] = await Promise.all([wRes.json(), pRes.json()]);
        const nextWorkloads = Array.isArray(wData.items) ? wData.items : [];
        const nextPublications = Array.isArray(pData.items) ? pData.items : [];

        if (version !== requestVersion.current) return;
        setLoadError('');
        setWorkloads(nextWorkloads);
        setPublications(nextPublications);

        if (nextPublications.length > 0) {
          setSelectedAlias((prev) => {
            const exists = nextPublications.some(
              (p) => `${p.metadata?.namespace || NAMESPACE}/${p.metadata?.name}` === prev
            );
            if (exists) return prev;
            const first = nextPublications[0];
            return `${first.metadata?.namespace || NAMESPACE}/${first.metadata?.name}`;
          });
        } else {
          setSelectedAlias('');
        }

        if (!silent) {
          setStatusMsg(`Синхронизировано с Kube API (${NAMESPACE})`);
        }
      } catch (err) {
        if (version !== requestVersion.current) return;
        setLoadError(`Ошибка связи с Kube Proxy: ${err.message}`);
      } finally {
        if (version === requestVersion.current) setLoading(false);
      }
    },
    [demoMode]
  );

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
      const exists = publications.some(
        (p) => `${p.metadata?.namespace || NAMESPACE}/${p.metadata?.name}` === selectedAlias
      );
      if (!exists) {
        const first = publications[0];
        setSelectedAlias(`${first.metadata?.namespace || NAMESPACE}/${first.metadata?.name}`);
      }
    } else {
      setSelectedAlias('');
    }
  }, [demoMode, publications, selectedAlias]);

  const changeMode = (nextDemoMode) => {
    ++requestVersion.current; // Invalidate pending API responses from the previous mode.
    modeRef.current = nextDemoMode;
    setDemoMode(nextDemoMode);
    setWorkloads(nextDemoMode ? structuredClone(DEMO_WORKLOADS) : []);
    setPublications(nextDemoMode ? structuredClone(DEMO_PUBLICATIONS) : []);
    resetWorkloadForm();
    setSelectedWorkloadName('');
    setSelectedAlias('');
    setPubNameInput('');
    setPubError('');
    setLoadError('');
    setStatusMsg('');
    setLoading(!nextDemoMode);
  };

  const buildSpecFromState = () => ({
    modelName: modelNameInput.trim(),
    replicas: Number(replicasInput),
    resources: {
      requests: {
        cpu: cpuRequestInput.trim(),
        memory: memoryRequestInput.trim(),
      },
      limits: {
        cpu: cpuLimitInput.trim(),
        memory: memoryLimitInput.trim(),
      },
    },
  });

  const handleSaveWorkload = async (e) => {
    e.preventDefault();
    setFormError('');

    const spec = buildSpecFromState();
    if (!spec.modelName) {
      setFormError('Укажите имя модели');
      return;
    }
    if (!Number.isFinite(spec.replicas) || spec.replicas < 0) {
      setFormError('Число реплик должно быть неотрицательным числом');
      return;
    }

    // Редактирование существующей нагрузки (PATCH с resourceVersion)
    if (editingWorkloadName) {
      const target = workloads.find((w) => w.metadata?.name === editingWorkloadName);
      const resourceVersion = editingResourceVersion;
      const nextGeneration = (target?.metadata?.generation ?? 1) + 1;

      if (demoMode) {
        setWorkloads((prev) =>
          prev.map((w) => {
            if (w.metadata.name !== editingWorkloadName) return w;
            const ready = spec.replicas > 0;
            return {
              ...w,
              metadata: {
                ...w.metadata,
                generation: nextGeneration,
                resourceVersion: String(Number(w.metadata?.resourceVersion || 1) + 1),
              },
              spec,
              status: {
                conditions: [
                  {
                    type: 'Ready',
                    status: ready ? 'True' : 'False',
                    reason: ready ? 'Available' : 'ScaledToZero',
                    message: ready ? 'Workload is ready' : 'Replicas set to 0',
                    observedGeneration: nextGeneration,
                  },
                ],
              },
            };
          })
        );
        setStatusMsg(`[Demo] Обновлена нагрузка "${editingWorkloadName}"`);
        resetWorkloadForm();
        return;
      }

      if (!resourceVersion) {
        setFormError('Нет resourceVersion. Обновите список и откройте редактирование заново.');
        return;
      }

      setSubmitting(true);
      try {
        const res = await fetch(itemUrl('aiworkloads', editingWorkloadName), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/merge-patch+json' },
          body: JSON.stringify({
            metadata: { resourceVersion },
            spec,
          }),
        });

        if (res.status === 409) {
          const conflictMsg = await parseErrorMessage(res);
          setEditingResourceVersion(null);
          setFormError(`Конфликт версии ресурса (409): ${conflictMsg}. Обновите список и откройте редактирование заново.`);
          await fetchResources(true);
          try {
            const updatedRes = await fetch(itemUrl('aiworkloads', editingWorkloadName));
            if (updatedRes.ok) {
              const freshTarget = await updatedRes.json();
              startEditWorkload(
                freshTarget,
                `Конфликт версии ресурса (409): ${conflictMsg}. Данные обновлены, проверьте поля и сохраните снова.`
              );
            }
          } catch (refreshError) {
            setFormError(`Конфликт версии ресурса (409): ${conflictMsg}. Не удалось перечитать ресурс: ${refreshError.message}. Обновите список и откройте редактирование заново.`);
          }
          return;
        }

        if (!res.ok) {
          throw new Error(await parseErrorMessage(res));
        }

        setStatusMsg(`Нагрузка "${editingWorkloadName}" обновлена`);
        resetWorkloadForm();
        await fetchResources(true);
      } catch (err) {
        setFormError(err.message);
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // Создание новой нагрузки (POST)
    const cleanName = nameInput.trim();
    if (!cleanName) {
      setFormError('Укажите имя нагрузки');
      return;
    }

    const payload = {
      apiVersion: `${API_GROUP}/${API_VERSION}`,
      kind: 'AIWorkload',
      metadata: {
        name: cleanName,
        namespace: NAMESPACE,
      },
      spec,
    };

    if (demoMode) {
      if (workloads.some((w) => w.metadata.name === cleanName)) {
        setFormError(`aiworkloads.ai.platform.io "${cleanName}" already exists`);
        return;
      }
      const ready = spec.replicas > 0;
      setWorkloads((prev) => [
        ...prev,
        {
          ...payload,
          metadata: { ...payload.metadata, generation: 1, resourceVersion: '1' },
          status: {
            conditions: [
              {
                type: 'Ready',
                status: ready ? 'True' : 'False',
                reason: ready ? 'Available' : 'ScaledToZero',
                message: ready ? 'Workload is ready' : 'Replicas set to 0',
                observedGeneration: 1,
              },
            ],
          },
        },
      ]);
      setStatusMsg(`[Demo] Создана нагрузка "${cleanName}"`);
      resetWorkloadForm();
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(collectionUrl('aiworkloads'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        throw new Error(await parseErrorMessage(res));
      }

      setStatusMsg(`Нагрузка "${cleanName}" создана`);
      resetWorkloadForm();
      await fetchResources(true);
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteWorkload = async (name) => {
    if (!window.confirm(`Удалить нагрузку "${name}"?`)) return;

    if (demoMode) {
      setWorkloads((prev) => prev.filter((w) => w.metadata.name !== name));
      if (editingWorkloadName === name) resetWorkloadForm();
      setStatusMsg(`[Demo] Удалена нагрузка "${name}"`);
      return;
    }

    try {
      const res = await fetch(itemUrl('aiworkloads', name), { method: 'DELETE' });
      if (!res.ok && res.status !== 404) {
        throw new Error(await parseErrorMessage(res));
      }
      if (editingWorkloadName === name) resetWorkloadForm();
      setStatusMsg(`Нагрузка "${name}" удалена`);
      await fetchResources(true);
    } catch (err) {
      setStatusMsg(`Ошибка удаления нагрузки "${name}": ${err.message}`);
    }
  };

  const handleCreatePublication = async (e) => {
    e.preventDefault();
    setPubError('');

    const pubName = selectedWorkloadName.trim();
    const chosenWorkload = readyWorkloads.find(
      (w) => w.metadata?.name === selectedWorkloadName
    );

    if (!pubName) {
      setPubError('Укажите имя публикации');
      return;
    }
    if (!chosenWorkload) {
      setPubError('Выберите готовую нагрузку (Ready=True для текущего поколения)');
      return;
    }

    const modelName = chosenWorkload.spec?.modelName || '';
    const payload = {
      apiVersion: `${API_GROUP}/${API_VERSION}`,
      kind: 'AIPublication',
      metadata: {
        name: pubName,
        namespace: NAMESPACE,
      },
      spec: {
        modelName,
      },
    };

    if (demoMode) {
      if (publications.some((p) => p.metadata.name === pubName)) {
        setPubError(`aipublications.ai.platform.io "${pubName}" already exists`);
        return;
      }
      setPublications((prev) => [
        ...prev,
        {
          ...payload,
          metadata: { ...payload.metadata, generation: 1, resourceVersion: '1' },
          status: {
            conditions: [{ type: 'Configured', status: 'True', observedGeneration: 1 }],
          },
        },
      ]);
      setPubNameInput('');
      setSelectedWorkloadName('');
      setSelectedAlias(`${NAMESPACE}/${pubName}`);
      setStatusMsg(`[Demo] Создана публикация "${NAMESPACE}/${pubName}"`);
      return;
    }

    setPubSubmitting(true);
    try {
      const res = await fetch(collectionUrl('aipublications'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        throw new Error(await parseErrorMessage(res));
      }
      setPubNameInput('');
      setSelectedWorkloadName('');
      setSelectedAlias(`${NAMESPACE}/${pubName}`);
      setStatusMsg(`Публикация "${NAMESPACE}/${pubName}" создана`);
      await fetchResources(true);
    } catch (err) {
      setPubError(err.message);
    } finally {
      setPubSubmitting(false);
    }
  };

  const handleDeletePublication = async (name) => {
    if (!window.confirm(`Удалить публикацию "${NAMESPACE}/${name}"?`)) return;

    if (demoMode) {
      setPublications((prev) => prev.filter((p) => p.metadata.name !== name));
      setStatusMsg(`[Demo] Удалена публикация "${NAMESPACE}/${name}"`);
      return;
    }

    try {
      const res = await fetch(itemUrl('aipublications', name), { method: 'DELETE' });
      if (!res.ok && res.status !== 404) {
        throw new Error(await parseErrorMessage(res));
      }
      setStatusMsg(`Публикация "${NAMESPACE}/${name}" удалена`);
      await fetchResources(true);
    } catch (err) {
      setStatusMsg(`Ошибка удаления публикации "${name}": ${err.message}`);
    }
  };

  const handleCopyAlias = async (alias) => {
    try {
      await navigator.clipboard.writeText(alias);
      setCopiedAlias(alias);
      setTimeout(() => setCopiedAlias(''), 1800);
    } catch {
      setStatusMsg(`Alias: ${alias}`);
    }
  };

  const handleSendPrompt = async (e) => {
    e.preventDefault();
    if (!prompt.trim() || sending) return;
    if (!selectedAlias) {
      setStatusMsg('Выберите или создайте публикацию для отправки запроса');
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
            text: `[Demo ${selectedAlias}]: Тестовый ответ модели через Gateway.`,
          },
        ]);
        setSending(false);
      }, 400);
      return;
    }

    try {
      const res = await fetch(`${GATEWAY_BASE_URL}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(teamToken.trim() ? { Authorization: `Bearer ${teamToken.trim()}` } : {}),
        },
        body: JSON.stringify({
          model: selectedAlias,
          stream: false,
          max_tokens: 128,
          messages: [{ role: 'user', content: userText }],
        }),
      });

      if (!res.ok) {
        throw new Error(await parseErrorMessage(res));
      }

      const data = await res.json().catch(() => null);
      const replyText =
        data?.choices?.[0]?.message?.content ||
        data?.response ||
        JSON.stringify(data);

      setChatHistory((prev) => [...prev, { role: 'assistant', text: replyText }]);
    } catch (err) {
      setChatHistory((prev) => [
        ...prev,
        { role: 'assistant', text: `Ошибка (${selectedAlias}): ${err.message}` },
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
            <span>Namespace: {NAMESPACE}</span>
          </div>
        </div>

        <div className="controls">
          <label className="mode-toggle">
            <input
              type="checkbox"
              checked={!demoMode}
              onChange={(e) => changeMode(!e.target.checked)}
              disabled={submitting || pubSubmitting || sending}
            />
            <span>{demoMode ? 'Режим: Демо-стенд' : 'Режим: Живой Kube Proxy'}</span>
          </label>

          {!demoMode && (
            <>
              <label className="mode-toggle" title="Автообновление каждые 5 сек">
                <input
                  type="checkbox"
                  checked={autoRefresh}
                  onChange={(e) => setAutoRefresh(e.target.checked)}
                />
                <span>Авто-обновление</span>
              </label>
              <button
                type="button"
                className="btn-icon"
                onClick={() => fetchResources(false)}
                title="Обновить"
              >
                <RefreshCw size={16} className={loading ? 'spin' : ''} />
              </button>
            </>
          )}
        </div>
      </header>

      {loading && <div role="status" className="status-banner">Загрузка ресурсов…</div>}
      {loadError && <div role="alert" className="status-banner">
        {loadError}{(workloads.length > 0 || publications.length > 0) && ' — ранее полученные данные могут быть неактуальны.'}
      </div>}
      {statusMsg && <div className="status-banner">{statusMsg}</div>}

      <nav className="tabs">
        <button
          type="button"
          className={activeTab === 'workloads' ? 'active' : ''}
          onClick={() => setActiveTab('workloads')}
        >
          <Cpu size={16} /> Нагрузки ({workloads.length})
        </button>
        <button
          type="button"
          className={activeTab === 'publications' ? 'active' : ''}
          onClick={() => setActiveTab('publications')}
        >
          <Globe size={16} /> Публикации ({publications.length})
        </button>
        <button
          type="button"
          className={activeTab === 'playground' ? 'active' : ''}
          onClick={() => setActiveTab('playground')}
        >
          <MessageSquare size={16} /> Playground
        </button>
      </nav>

      <main className="main">
        {activeTab === 'workloads' && (
          <div className="grid">
            <div className="card">
              <h2>
                {editingWorkloadName
                  ? `Редактировать нагрузку: ${editingWorkloadName}`
                  : 'Создать нагрузку (AIWorkload)'}
              </h2>

              <form onSubmit={handleSaveWorkload} className="form">
                <label>
                  Имя
                  <input
                    type="text"
                    name="name"
                    placeholder="например: ui-check"
                    value={nameInput}
                    readOnly={Boolean(editingWorkloadName)}
                    onChange={(e) => setNameInput(e.target.value)}
                    required
                  />
                </label>

                <label>
                  Модель
                  <input
                    type="text"
                    name="modelName"
                    placeholder="например: qwen2.5:0.5b"
                    value={modelNameInput}
                    onChange={(e) => setModelNameInput(e.target.value)}
                    required
                  />
                </label>

                <label>
                  Реплики
                  <input
                    type="number"
                    name="replicas"
                    min={0}
                    max={10}
                    value={replicasInput}
                    onChange={(e) => setReplicasInput(e.target.value)}
                    required
                  />
                </label>

                <label>
                  CPU Request
                  <input
                    type="text"
                    name="cpuRequest"
                    placeholder="500m"
                    value={cpuRequestInput}
                    onChange={(e) => setCpuRequestInput(e.target.value)}
                  />
                </label>

                <label>
                  Memory Request
                  <input
                    type="text"
                    name="memoryRequest"
                    placeholder="1Gi"
                    value={memoryRequestInput}
                    onChange={(e) => setMemoryRequestInput(e.target.value)}
                  />
                </label>

                <label>
                  CPU Limit
                  <input
                    type="text"
                    name="cpuLimit"
                    placeholder="2"
                    value={cpuLimitInput}
                    onChange={(e) => setCpuLimitInput(e.target.value)}
                  />
                </label>

                <label>
                  Memory Limit
                  <input
                    type="text"
                    name="memoryLimit"
                    placeholder="2Gi"
                    value={memoryLimitInput}
                    onChange={(e) => setMemoryLimitInput(e.target.value)}
                  />
                </label>

                {formError && <div className="error-text">{formError}</div>}

                <div className="form-actions">
                  <button type="submit" className="btn-primary" disabled={submitting}>
                    <Plus size={16} />
                    {submitting
                      ? 'Сохранение...'
                      : editingWorkloadName
                      ? 'Сохранить (PATCH)'
                      : 'Создать нагрузку'}
                  </button>

                  {editingWorkloadName && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={resetWorkloadForm}
                    >
                      <X size={16} /> Отмена
                    </button>
                  )}
                </div>
              </form>
            </div>

            <div className="card">
              <h2>Нагрузки ({NAMESPACE})</h2>
              {workloads.length === 0 ? (
                <p className="empty">Пока нет нагрузок</p>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Имя</th>
                      <th>Модель</th>
                      <th>Реплики</th>
                      <th>Ресурсы</th>
                      <th>Статус</th>
                      <th>Действия</th>
                    </tr>
                  </thead>
                  <tbody>
                    {workloads.map((w) => {
                      const statusView = renderStatusView(w, 'Ready', 'Готова');
                      const req = w.spec?.resources?.requests;
                      const lim = w.spec?.resources?.limits;
                      return (
                        <tr key={w.metadata.name}>
                          <td>
                            <strong>{w.metadata.name}</strong>
                          </td>
                          <td>
                            <code>{w.spec?.modelName}</code>
                          </td>
                          <td>{w.spec?.replicas ?? 0}</td>
                          <td>
                            <code>
                              req: {req?.cpu || '-'}/{req?.memory || '-'} · lim:{' '}
                              {lim?.cpu || '-'}/{lim?.memory || '-'}
                            </code>
                          </td>
                          <td>
                            <span className={`badge ${statusView.variant}`}>
                              {statusView.text}
                            </span>
                          </td>
                          <td className="actions-cell">
                            <button
                              type="button"
                              className="btn-icon"
                              onClick={() => startEditWorkload(w)}
                              title="Редактировать"
                            >
                              <Pencil size={14} />
                            </button>
                            <button
                              type="button"
                              className="btn-danger"
                              onClick={() => handleDeleteWorkload(w.metadata.name)}
                              title="Удалить нагрузку"
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {activeTab === 'publications' && (
          <div className="grid">
            <div className="card">
              <h2>Создать публикацию (AIPublication)</h2>
              <form onSubmit={handleCreatePublication} className="form">
                

                <label>
                  Готовая нагрузка
                  <select
                    name="workloadName"
                    value={selectedWorkloadName}
                    onChange={(e) => setSelectedWorkloadName(e.target.value)}
                    required
                  >
                    <option value="" disabled>
                      Выберите готовую нагрузку
                    </option>
                    {readyWorkloads.map((w) => (
                      <option key={w.metadata.name} value={w.metadata.name}>
                        {w.metadata.name} ({w.spec?.modelName})
                      </option>
                    ))}
                  </select>
                </label>

                {pubError && <div className="error-text">{pubError}</div>}

                <button
                  type="submit"
                  className="btn-primary"
                  disabled={pubSubmitting || readyWorkloads.length === 0}
                >
                  <Plus size={16} />
                  {pubSubmitting ? 'Создание...' : 'Создать публикацию'}
                </button>
              </form>
            </div>

            <div className="card">
              <h2>Публикации ({NAMESPACE})</h2>
              {publications.length === 0 ? (
                <p className="empty">Пока нет публикаций</p>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Имя</th>
                      <th>Alias</th>
                      <th>Модель</th>
                      <th>Статус</th>
                      <th>Действия</th>
                    </tr>
                  </thead>
                  <tbody>
                    {publications.map((p) => {
                      const ns = p.metadata?.namespace || NAMESPACE;
                      const alias = `${ns}/${p.metadata.name}`;
                      const statusView = renderStatusView(p, 'Configured', 'Настроена');
                      const isCopied = copiedAlias === alias;

                      return (
                        <tr key={p.metadata.name}>
                          <td>
                            <strong>{p.metadata.name}</strong>
                          </td>
                          <td>
                            <code>{alias}</code>
                          </td>
                          <td>
                            <code>{p.spec?.backends?.length
                              ? p.spec.backends.map((b) => `${b.serviceName}: ${b.modelName}`).join(' → ')
                              : p.spec?.modelName || 'qwen2.5:0.5b'}</code>
                          </td>
                          <td>
                            <span className={`badge ${statusView.variant}`}>
                              {statusView.text}
                            </span>
                          </td>
                          <td className="actions-cell">
                            <button
                              type="button"
                              className="btn-icon"
                              onClick={() => handleCopyAlias(alias)}
                              title="Скопировать alias"
                            >
                              {isCopied ? <Check size={14} /> : <Copy size={14} />}
                            </button>
                            <button
                              type="button"
                              className="btn-danger"
                              onClick={() => handleDeletePublication(p.metadata.name)}
                              title="Удалить публикацию"
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {activeTab === 'playground' && (
          <div className="card chat-card">
            <div className="chat-header">
              <h2>Playground</h2>
              <div className="controls">
                <select
                  value={selectedAlias}
                  onChange={(e) => setSelectedAlias(e.target.value)}
                  disabled={publications.length === 0}
                >
                  {publications.length === 0 ? (
                    <option value="">Пока нет публикаций</option>
                  ) : (
                    publications.map((p) => {
                      const alias = `${p.metadata?.namespace || NAMESPACE}/${p.metadata.name}`;
                      return (
                        <option key={p.metadata.name} value={alias}>
                          {alias}
                        </option>
                      );
                    })
                  )}
                </select>
                {chatHistory.length > 0 && (
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={() => setChatHistory([])}
                    title="Очистить историю"
                  >
                    <Eraser size={16} />
                  </button>
                )}
              </div>
            </div>

            <label>
              JWT команды (после включения лимитов)
              <input type="password" autoComplete="off" value={teamToken}
                onChange={(e) => setTeamToken(e.target.value)} />
            </label>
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
                disabled={sending || !selectedAlias}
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
