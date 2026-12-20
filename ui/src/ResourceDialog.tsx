import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Cpu, LoaderCircle, MemoryStick, Minus, Plus } from 'lucide-react';
import { ApiError, asError, reloadResource } from './api';
import { Dialog, ErrorNotice, IconButton, Select } from './controls';
import {
  MODELS, publicationSpec, readyWorkloads, routes, validateName, validateResources,
  type Change, type Collection, type Publication, type Workload, type WorkloadSpec,
} from './resources';

type Editor =
  | { collection: 'workloads'; original?: Workload }
  | { collection: 'publications'; original?: Publication };
export type ResourceAction = Editor | { collection: Collection; remove: string };

type FormProps = {
  busy: boolean;
  error?: ApiError;
  blocked: boolean;
  submit: (change: Change) => void;
  cancel: () => void;
};

function Actions({ label, cancel, busy, danger, disabled }: {
  label: string; cancel: () => void; busy: boolean; danger?: boolean; disabled?: boolean;
}) {
  return <footer className="dialog-actions">
    <button type="button" className="button secondary" onClick={cancel} disabled={busy}
      data-initial-focus={danger || undefined}>Отмена</button>
    <button type="submit" className={'button ' + (danger ? 'danger' : 'primary')} disabled={busy || disabled}>
      {busy && <LoaderCircle className="spin" />}{label}
    </button>
  </footer>;
}

function Form({ children, onSubmit, label, disabled, busy, cancel, error, blocked }: FormProps & {
  children: ReactNode; label: string; disabled?: boolean; onSubmit: () => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error && body.current) body.current.scrollTop = 0;
  }, [error]);
  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || blocked || disabled) return;
    onSubmit();
    requestAnimationFrame(() => body.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus());
  }
  return <form onSubmit={handleSubmit} noValidate>
    <div className="dialog-body" ref={body}>
      {error && <ErrorNotice error={error} />}
      <fieldset disabled={busy}>{children}</fieldset>
    </div>
    <Actions label={label} cancel={cancel} busy={busy} disabled={disabled || blocked} />
  </form>;
}

function Field({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
  return <label className="field">
    <span>{label}</span>
    {children}
    {error && <span className="field-error" role="alert">{error}</span>}
  </label>;
}

function NameField({ name, change, error, editing }: {
  name: string; change: (value: string) => void; error?: string; editing: boolean;
}) {
  return <Field label="Название" error={error}>
    <input aria-label="Название" name="name" autoComplete="off" spellCheck={false} readOnly={editing}
      data-initial-focus={!editing || undefined} placeholder="Например, team-assistant"
      aria-invalid={!!error} value={name} onChange={event => change(event.target.value)} />
  </Field>;
}

const defaults: WorkloadSpec = {
  modelName: MODELS[0], replicas: 1,
  resources: { requests: { cpu: '500m', memory: '1Gi' }, limits: { cpu: '2', memory: '4Gi' } },
};

function WorkloadForm({ original, demo, ...form }: FormProps & { original?: Workload; demo: boolean }) {
  const { modelName, replicas, resources } = original?.spec ?? defaults;
  const [values, setValues] = useState({
    name: original?.metadata.name ?? '', modelName, replicas: String(replicas),
    cpuRequest: String(resources.requests.cpu), cpuLimit: String(resources.limits.cpu),
    memoryRequest: String(resources.requests.memory), memoryLimit: String(resources.limits.memory),
  });
  const [checked, setChecked] = useState(false);
  const update = (key: keyof typeof values, value: string) => setValues(prev => ({ ...prev, [key]: value }));
  const name = values.name.trim();
  const models: string[] = demo ? [...MODELS, 'gemma:2b'] : [...MODELS];
  const spec = {
    modelName: values.modelName, replicas: Number(values.replicas),
    resources: {
      requests: { cpu: values.cpuRequest.trim(), memory: values.memoryRequest.trim() },
      limits: { cpu: values.cpuLimit.trim(), memory: values.memoryLimit.trim() },
    },
  };
  const errors = {
    name: validateName(name),
    modelName: models.includes(spec.modelName) ? undefined : 'Выберите модель',
    replicas: !values.replicas || !Number.isInteger(spec.replicas) || spec.replicas < 0 || spec.replicas > 10
      ? 'Целое число от 0 до 10' : undefined,
    ...validateResources(spec.resources),
  };
  function save() {
    setChecked(true);
    if (!Object.values(errors).some(Boolean)) form.submit({ collection: 'workloads', name, original, spec });
  }
  const error = (key: keyof typeof values) => checked ? errors[key] : undefined;
  function step(delta: number) {
    update('replicas', String(Math.min(10, Math.max(0, Math.trunc(spec.replicas) + delta))));
  }
  return <Form {...form} label={original ? 'Сохранить' : 'Создать нагрузку'} onSubmit={save}>
    <NameField name={values.name} change={value => update('name', value)} error={error('name')} editing={!!original} />
    <div className="model-replicas">
      <Field label="Модель" error={error('modelName')}>
        <Select label="Модель" initial={!!original} value={values.modelName}
          options={models.map(value => ({ value, label: value }))} onChange={value => update('modelName', value)} />
      </Field>
      <div className="field">
        <label htmlFor="replicas">Реплики</label>
        <div className="stepper">
          <IconButton label="Уменьшить" onClick={() => step(-1)} disabled={spec.replicas <= 0}><Minus /></IconButton>
          <input type="number" id="replicas" name="replicas" inputMode="numeric" min={0} max={10}
            aria-invalid={!!error('replicas')} value={values.replicas}
            onChange={event => update('replicas', event.target.value)} />
          <IconButton label="Увеличить" onClick={() => step(1)} disabled={spec.replicas >= 10}><Plus /></IconButton>
        </div>
        {error('replicas') && <span role="alert" className="field-error">{error('replicas')}</span>}
      </div>
    </div>
    {(['cpu', 'memory'] as const).map(resource => (
      <section className="resource-group" key={resource}>
        <h3>{resource === 'cpu' ? <><Cpu />CPU</> : <><MemoryStick />Память</>}</h3>
        <div className="pair">
          {(['Request', 'Limit'] as const).map(part => {
            const key = `${resource}${part}` as const;
            return <Field key={part} label={part} error={error(key)}>
              <input aria-label={(resource === 'cpu' ? 'CPU ' : 'Memory ') + part}
                name={key} value={values[key]} autoComplete="off" spellCheck={false}
                aria-invalid={!!error(key)} onChange={event => update(key, event.target.value)} />
            </Field>;
          })}
        </div>
      </section>
    ))}
  </Form>;
}

function PublicationForm({ original, workloads, ...form }: FormProps & {
  original?: Publication; workloads: Workload[];
}) {
  const [main, fallback] = original ? routes(original) : [];
  const [primary, setPrimary] = useState(main?.serviceName ?? '');
  const [backup, setBackup] = useState(fallback?.serviceName ?? '');
  const [customName, setCustomName] = useState(original?.metadata.name);
  const [checked, setChecked] = useState(false);
  const ready = readyWorkloads(workloads);
  const find = (name: string) => ready.find(w => w.metadata.name === name);
  const name = customName ?? primary;
  const error = validateName(name.trim());
  const choices = ready.map(w => ({
    value: w.metadata.name, label: w.metadata.name, detail: w.spec.modelName,
  }));
  function save() {
    setChecked(true);
    const chosen = find(primary);
    const reserve = find(backup);
    if (error || !chosen || (backup && (!reserve || backup === primary))) return;
    form.submit({
      collection: 'publications', name: name.trim(), original,
      spec: publicationSpec(name.trim(), chosen, reserve),
    });
  }
  const unavailable = (value: string) => value && !find(value)
    ? [{ label: value + ' · Недоступна', value, disabled: true }] : [];
  const invalid = !find(primary) || (!!backup && (!find(backup) || primary === backup));
  return <Form {...form} label={original ? 'Сохранить' : 'Создать публикацию'} onSubmit={save} disabled={invalid}>
    <NameField name={name} change={setCustomName} error={checked ? error : undefined} editing={!!original} />
    <Field label="Основная модель">
      <Select label="Основная модель" initial={!!original} value={primary} disabled={!choices.length}
        invalid={!!primary && !find(primary)}
        options={[{ value: '', label: choices.length ? 'Выберите нагрузку' : 'Нет готовых нагрузок', disabled: true },
          ...unavailable(primary), ...choices]}
        onChange={value => { setPrimary(value); if (value === backup) setBackup(''); }} />
    </Field>
    <Field label="Резервная модель">
      <Select label="Резервная модель" value={backup} disabled={!backup && (!primary || ready.length < 2)}
        invalid={!!backup && !find(backup)}
        options={[{ value: '', label: 'Без резерва' }, ...unavailable(backup),
          ...choices.filter(option => primary && option.value !== primary)]} onChange={setBackup} />
    </Field>
  </Form>;
}

export function ResourceDialog({ action, workloads, demo, save, remove, refresh, close, notify }: {
  action: ResourceAction; workloads: Workload[]; demo: boolean;
  save: (change: Change) => Promise<void>; remove: (key: Collection, name: string) => Promise<boolean>;
  refresh: () => void; close: () => void; notify: (message: string) => void;
}) {
  const [target, setTarget] = useState(action);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [blocked, setBlocked] = useState(false);
  const workload = target.collection === 'workloads';
  const subject = workload ? 'Нагрузка' : 'Публикация';
  const object = workload ? 'нагрузку' : 'публикацию';

  async function submit(change: Change) {
    setBusy(true);
    setError(undefined);
    try {
      await save(change);
      notify(subject + (change.original ? ' обновлена' : ' создана'));
      close();
    } catch (reason) {
      const problem = asError(reason);
      if (change.original && problem.status === 409) {
        refresh();
        try {
          const fresh = await reloadResource(change.collection, change.name);
          setTarget(fresh);
          setError(new ApiError('Конфликт версии ресурса (409). Данные обновлены, проверьте поля и сохраните снова.',
            problem.detail));
        } catch {
          setBlocked(true);
          setError(new ApiError('Конфликт версии ресурса (409). Не удалось перечитать ресурс. Откройте его заново.',
            'Нет resourceVersion. ' + problem.detail));
        }
      } else setError(problem);
    } finally {
      setBusy(false);
    }
  }

  if ('remove' in target) {
    const { collection, remove: name } = target;
    async function confirm(event: FormEvent) {
      event.preventDefault();
      if (busy) return;
      setBusy(true);
      try {
        const deleted = await remove(collection, name);
        notify(subject + (deleted ? ' удалена' : ' уже удалена'));
        close();
      } catch (reason) {
        setError(asError(reason));
      } finally {
        setBusy(false);
      }
    }
    return <Dialog title={'Удалить ' + object + '?'} close={close} busy={busy} className="small">
      <form onSubmit={confirm}>
        <div className="dialog-body">
          <p>Ресурс <strong>{name}</strong> будет удалён. Отменить действие нельзя.</p>
          {error && <ErrorNotice error={error} />}
        </div>
        <Actions label="Удалить" cancel={close} busy={busy} danger />
      </form>
    </Dialog>;
  }

  const props = { busy, error, blocked, submit, cancel: close };
  const version = target.original?.metadata.resourceVersion;
  return <Dialog title={(target.original ? 'Редактировать ' : 'Создать ') + object} busy={busy} close={close}>
    {target.collection === 'workloads'
      ? <WorkloadForm {...props} key={version} original={target.original} demo={demo} />
      : <PublicationForm {...props} key={version} original={target.original} workloads={workloads} />}
  </Dialog>;
}
