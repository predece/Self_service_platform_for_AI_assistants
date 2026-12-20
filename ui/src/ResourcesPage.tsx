import { useState } from 'react';
import { Box, Boxes, CircleHelp, Ellipsis, Globe2, LoaderCircle, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { CopyButton, Dialog, IconButton, Menu } from './controls';
import { aliasOf, readyWorkloads, routes, statusOf,
  type Backend, type Collection, type Collections, type Publication, type Resource, type Workload } from './resources';
import type { ResourceAction } from './ResourceDialog';

type Open = (action: ResourceAction) => void;

function RowActions({ edit, remove, disabled }: { edit: () => void; remove: () => void; disabled: boolean }) {
  return <td className="actions">
    <Menu label="Действия" disabled={disabled} items={[
      { label: 'Редактировать', icon: <Pencil />, action: edit },
      { label: 'Удалить', icon: <Trash2 />, action: remove, danger: true },
    ]}><Ellipsis /></Menu>
  </td>;
}

function Status({ item, type }: { item: Resource; type: 'Ready' | 'Configured' }) {
  const { text, tone, detail } = statusOf(item, type);
  const [open, setOpen] = useState(false);
  return <td className="status-cell">
    <span className={'status ' + tone}>
      {detail ? <button type="button" onClick={() => setOpen(true)}>{text}</button> : text}
    </span>
    {open && <Dialog title={item.metadata.name} close={() => setOpen(false)}>
      <div className="dialog-body"><pre>{detail}</pre></div>
    </Dialog>}
  </td>;
}

function Amount({ label, request, limit }: { label: string; request: string; limit: string }) {
  return <td data-label={label} className="amount">
    <span title="Request">{request}</span><span className="slash"> / </span><span title="Limit">{limit}</span>
  </td>;
}

function AmountHeader({ label }: { label: string }) {
  return <th scope="col">
    <span className="hint" tabIndex={0} aria-label={label + ', запрос / лимит'}>
      {label}<CircleHelp /><span role="tooltip">Запрос / лимит</span>
    </span>
  </th>;
}

function Workloads({ items, open }: { items: Workload[]; open: Open }) {
  return <table aria-label="Нагрузки" className="workloads">
    <thead><tr>
      <th scope="col">Название</th><th scope="col">Модель</th><th scope="col">Реплики</th>
      <AmountHeader label="CPU" /><AmountHeader label="Память" />
      <th scope="col">Статус</th><th scope="col"><span className="sr-only">Действия</span></th>
    </tr></thead>
    <tbody>{items.map(item => {
      const { name, deletionTimestamp } = item.metadata;
      const { requests, limits } = item.spec.resources;
      return <tr key={name}>
        <th scope="row"><span className="item-name"><Box />{name}</span></th>
        <td className="model" data-label="Модель"><code>{item.spec.modelName}</code></td>
        <td className="replicas" data-label="Реплики">{item.spec.replicas}</td>
        <Amount label="CPU" request={requests.cpu} limit={limits.cpu} />
        <Amount label="Память" request={requests.memory} limit={limits.memory} />
        <Status type="Ready" item={item} />
        <RowActions disabled={!!deletionTimestamp} edit={() => open({ collection: 'workloads', original: item })}
          remove={() => open({ collection: 'workloads', remove: name })} />
      </tr>;
    })}</tbody>
  </table>;
}

function Route({ backend, label, name }: { backend?: Backend; label: string; name: string }) {
  return <td data-label={label} className="route">
    {backend ? <div>
      <code>{backend.modelName}</code>
      {backend.serviceName !== name && <span className="service">{backend.serviceName}</span>}
    </div> : <span className="muted">—</span>}
  </td>;
}

function Publications({ items, open }: { items: Publication[]; open: Open }) {
  return <table aria-label="Публикации" className="publications">
    <thead><tr>
      <th scope="col">Название</th><th scope="col">Публичное имя</th>
      <th scope="col">Основная модель</th><th scope="col">Резервная модель</th>
      <th scope="col">Статус</th><th scope="col"><span className="sr-only">Действия</span></th>
    </tr></thead>
    <tbody>{items.map(item => {
      const { name, deletionTimestamp } = item.metadata;
      const alias = aliasOf(item);
      const [primary, backup] = routes(item);
      return <tr key={name}>
        <th scope="row"><span className="item-name"><Globe2 />{name}</span></th>
        <td data-label="Публичное имя" className="alias">
          <div><code>{alias}</code><CopyButton value={alias} label="Скопировать alias" /></div>
        </td>
        <Route backend={primary} label="Основная модель" name={name} />
        <Route backend={backup} label="Резервная модель" name={name} />
        <Status type="Configured" item={item} />
        <RowActions disabled={!!deletionTimestamp} edit={() => open({ collection: 'publications', original: item })}
          remove={() => open({ collection: 'publications', remove: name })} />
      </tr>;
    })}</tbody>
  </table>;
}

export function ResourcesPage({ collection, workloads, publications, loaded, loading, open }: Collections & {
  collection: Collection; loaded: boolean; loading: boolean; open: Open;
}) {
  const [query, setQuery] = useState('');
  const isWorkload = collection === 'workloads';
  const canPublish = readyWorkloads(workloads).length > 0;
  const disabled = !loaded || (!isWorkload && !canPublish);
  const search = query.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(search);
  const filteredWorkloads = !search || !isWorkload ? workloads
    : workloads.filter(w => matches(w.metadata.name + ' ' + w.spec.modelName));
  const filteredPublications = !search || isWorkload ? publications
    : publications.filter(p => matches([aliasOf(p), ...routes(p).flatMap(b => [b?.serviceName, b?.modelName])].join(' ')));
  const hasResults = isWorkload ? filteredWorkloads.length > 0 : filteredPublications.length > 0;
  const count = isWorkload ? workloads.length : publications.length;
  const title = isWorkload ? 'Нагрузки' : 'Публикации';
  const create = isWorkload ? 'Создать нагрузку' : 'Создать публикацию';
  return <>
    <header className="page-heading">
      <h1>{title}</h1>
      <div className="page-actions">
        {(count > 5 || query) && <div className="search">
          <Search />
          <input value={query} aria-label="Поиск" placeholder="Поиск" onChange={event => setQuery(event.target.value)} />
          {query && <IconButton label="Очистить поиск" onClick={() => setQuery('')}><X /></IconButton>}
        </div>}
        <span title={loaded && disabled ? 'Нет готовых нагрузок' : undefined}>
          <button type="button" className="button primary" disabled={disabled} aria-label={create}
            onClick={() => open(isWorkload ? { collection: 'workloads' } : { collection: 'publications' })}>
            <Plus /><span>Создать<span className="button-object">{isWorkload ? ' нагрузку' : ' публикацию'}</span></span>
          </button>
        </span>
      </div>
    </header>
    {!loaded && loading && <div className="empty" role="status"><LoaderCircle className="spin" />Загрузка ресурсов…</div>}
    {loaded && (!hasResults
      ? <div className="empty">
          {search ? <Search /> : isWorkload ? <Boxes /> : <Globe2 />}
          <span>{search ? 'Ничего не найдено' : isWorkload ? 'Пока нет нагрузок' : 'Пока нет публикаций'}</span>
          {!search && !isWorkload && !canPublish && <p>Для публикации нужна готовая нагрузка</p>}
        </div>
      : isWorkload
        ? <Workloads items={filteredWorkloads} open={open} />
        : <Publications items={filteredPublications} open={open} />)}
  </>;
}
