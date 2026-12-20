import { useCallback, useEffect, useState } from 'react';
import { Boxes, ChevronsUpDown, FlaskConical, Globe2, Menu as MenuIcon, MessagesSquare, RefreshCw, Server } from 'lucide-react';
import { Dialog, ErrorNotice, IconButton, Menu, Toast } from './controls';
import { Playground } from './Playground';
import { ResourceDialog, type ResourceAction } from './ResourceDialog';
import { ResourcesPage } from './ResourcesPage';
import { aliasOf, NAMESPACE, type Change, type Collection } from './resources';
import { useResources } from './useResources';
import mark from './mark.svg';
import './App.css';

type Page = Collection | 'playground';
const pages = [
  { id: 'workloads', label: 'Нагрузки', icon: Boxes },
  { id: 'publications', label: 'Публикации', icon: Globe2 },
  { id: 'playground', label: 'Playground', icon: MessagesSquare },
] as const;

export default function App() {
  const [page, setPage] = useState<Page>('workloads');
  const [demo, setDemo] = useState(false);
  const [auto, setAuto] = useState(true);

  // Switching modes discards forms, credentials, history and pending list requests together.
  return <Workspace key={String(demo)} page={page} navigate={setPage} demo={demo}
    changeMode={setDemo} auto={auto} setAuto={setAuto} />;
}

function Workspace({ page, navigate, demo, changeMode, auto, setAuto }: {
  page: Page; navigate: (page: Page) => void; demo: boolean; changeMode: (demo: boolean) => void;
  auto: boolean; setAuto: (value: boolean) => void;
}) {
  const { workloads, publications, loading, loaded, issue, refresh, save, remove } = useResources(demo, auto);
  const [action, setAction] = useState<ResourceAction>();
  const [toast, setToast] = useState('');
  const [drawer, setDrawer] = useState(false);
  const [alias, setAlias] = useState('');
  const dismiss = useCallback(() => setToast(''), []);
  const mode = demo ? 'Демо-режим' : 'Kubernetes';

  useEffect(() => {
    document.title = pages.find(item => item.id === page)?.label + ' · AI Platform';
  }, [page]);
  useEffect(() => {
    if (!loaded || loading) return;
    setAlias(previous => publications.some(p => aliasOf(p) === previous)
      ? previous : publications[0] ? aliasOf(publications[0]) : '');
  }, [publications, loaded, loading]);

  async function handleSave(change: Change) {
    await save(change);
    if (change.collection === 'publications' && !change.original) setAlias(NAMESPACE + '/' + change.name);
  }

  const sidebar = <>
    <nav aria-label="Разделы">
      {pages.map(({ id, label, icon: Icon }) => (
        <button type="button" className="nav-item" key={id} aria-current={page === id ? 'page' : undefined}
          onClick={() => { navigate(id); setDrawer(false); }}>
          <Icon />{label}
        </button>
      ))}
    </nav>
    <div className="side-bottom">
      {!demo && <div className="sync">
        <IconButton label="Обновить" disabled={loading} onClick={() => refresh()}>
          <RefreshCw className={loading ? 'spin' : ''} />
        </IconButton>
        <label title="Обновлять каждые 5 секунд">
          Автообновление
          <input type="checkbox" role="switch" checked={auto} onChange={event => setAuto(event.target.checked)} />
        </label>
      </div>}
      <Menu label={'Режим: ' + mode} className="mode" items={[
        { label: 'Kubernetes', selected: !demo, icon: <Server />, action: () => { changeMode(false); setDrawer(false); } },
        { label: 'Демо-режим', selected: demo, icon: <FlaskConical />, action: () => { changeMode(true); setDrawer(false); } },
      ]}>
        <span className="mode-icon">{demo ? <FlaskConical /> : <Server />}</span>
        <span><strong>{NAMESPACE}</strong><span>{mode}</span></span>
        <ChevronsUpDown />
      </Menu>
    </div>
  </>;

  return <div className="app">
    <aside className="sidebar">
      <div className="brand"><img src={mark} width={30} height={30} alt="" />AI Platform</div>
      <div className="desktop-nav">{sidebar}</div>
      <div className="mobile-nav">
        <span>{demo ? mode : NAMESPACE}</span>
        <IconButton label="Открыть меню" onClick={() => setDrawer(true)}><MenuIcon /></IconButton>
      </div>
    </aside>
    {drawer && <Dialog title="Меню" className="drawer" close={() => setDrawer(false)}>{sidebar}</Dialog>}
    <main>
      {issue && <ErrorNotice error={issue} stale={loaded}>
        <button type="button" disabled={loading} onClick={() => refresh()}>Повторить</button>
      </ErrorNotice>}
      {page !== 'playground' &&
        <ResourcesPage key={page} collection={page} workloads={workloads} publications={publications}
          loaded={loaded} loading={loading} open={setAction} />}
      <Playground visible={page === 'playground'} demo={demo} publications={publications}
        selected={alias} select={setAlias} loading={!loaded && loading} />
    </main>
    {action && <ResourceDialog action={action} workloads={workloads} demo={demo}
      save={handleSave} remove={remove} close={() => setAction(undefined)}
      refresh={() => refresh(true)} notify={setToast} />}
    {toast && <Toast key={toast} text={toast} dismiss={dismiss} />}
  </div>;
}
