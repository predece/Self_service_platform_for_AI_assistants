import {
  type ButtonHTMLAttributes, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState,
} from 'react';
import { AlertCircle, Check, CheckCircle2, ChevronDown, Copy, X } from 'lucide-react';
import type { ApiError } from './api';

export function IconButton({ label, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
}) {
  return <button type="button" className={'icon-button ' + className} title={label} aria-label={label} {...props} />;
}

export function Dialog({ title, children, close, busy, className = '' }: {
  title: string; children: ReactNode; close: () => void; busy?: boolean; className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const node = ref.current!;
    if (node.showModal) node.showModal();
    else node.open = true;
    node.querySelector<HTMLElement>('[data-initial-focus]')?.focus();
    return () => node.close?.();
  }, []);

  return (
    <dialog ref={ref} aria-labelledby={titleId} className={className}
      onCancel={event => { event.preventDefault(); if (!busy) close(); }}
      onClick={event => { if (event.target === event.currentTarget && !busy) close(); }}>
      <div className="dialog-content">
        <header className="dialog-title">
          <h2 id={titleId}>{title}</h2>
          <IconButton label="Закрыть" onClick={close} disabled={busy}><X /></IconButton>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export type MenuItem = { label: string; icon: ReactNode; action: () => void; danger?: boolean; selected?: boolean };

export function Menu({ label, children, items, className = '', disabled }: {
  label: string; children: ReactNode; items: MenuItem[]; className?: string; disabled?: boolean;
}) {
  const [position, setPosition] = useState<'above' | 'below'>();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const open = !!position;

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setPosition(undefined);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  useLayoutEffect(() => {
    if (open) root.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus({ preventScroll: true });
  }, [open]);

  function toggle() {
    const { bottom, top } = trigger.current!.getBoundingClientRect();
    const flip = window.innerHeight - bottom < items.length * 40 + 24 && top > bottom - top;
    setPosition(open ? undefined : flip ? 'above' : 'below');
  }

  return (
    <div ref={root} className={'menu ' + className}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPosition(undefined); }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          setPosition(undefined);
          trigger.current?.focus();
        }
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        if (!open) return toggle();
        const buttons = Array.from(root.current!.querySelectorAll<HTMLButtonElement>('[role=menuitem]'));
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(i + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }}>
      <button ref={trigger} type="button" className="menu-trigger" onClick={toggle} disabled={disabled}
        aria-expanded={open} aria-haspopup="menu" aria-controls={open ? id : undefined} aria-label={label}
        title={label}>
        {children}
      </button>
      {open && <div role="menu" id={id} className={'popup ' + position} aria-label={label}>
        {items.map(item => (
          <button key={item.label} role="menuitem" type="button" className={item.danger ? 'danger-text' : ''}
            onClick={() => {
              setPosition(undefined);
              trigger.current?.focus();
              item.action();
            }}>
            {item.icon}{item.label}{item.selected && <Check className="check" />}
          </button>
        ))}
      </div>}
    </div>
  );
}

export interface Choice { value: string; label: string; detail?: string; disabled?: boolean }

export function Select({ label, value, options, onChange, disabled, initial, invalid }: {
  label: string; value: string; options: Choice[]; onChange: (value: string) => void;
  disabled?: boolean; initial?: boolean; invalid?: boolean;
}) {
  // Native keyboard and mobile picker, with a wrapping label for long service names.
  const selected = options.find(option => option.value === value);
  return (
    <div className={'select' + (!value ? ' placeholder' : '')}>
      <span className="choice" aria-hidden="true">
        <span>{selected?.label}</span>
        {selected?.detail && <code>{selected.detail}</code>}
      </span>
      <ChevronDown aria-hidden="true" />
      <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}
        disabled={disabled} data-initial-focus={initial || undefined} aria-invalid={invalid || undefined}>
        {options.map(option => <option key={option.value} value={option.value} disabled={option.disabled}>
          {option.detail ? option.label + ' · ' + option.detail : option.label}
        </option>)}
      </select>
    </div>
  );
}

export function ErrorNotice({ error, stale = false, children }: {
  error: ApiError; stale?: boolean; children?: ReactNode;
}) {
  return (
    <div className="notice" role="alert">
      <AlertCircle aria-hidden="true" />
      <div>
        <div>{error.message}{stale && '. Данные могут быть неактуальны.'}</div>
        {error.detail && <details>
          <summary>Подробности</summary>
          <pre>{error.detail}</pre>
        </details>}
      </div>
      {children}
    </div>
  );
}

export function Toast({ text, dismiss }: { text: string; dismiss: () => void }) {
  useEffect(() => {
    const timer = window.setTimeout(dismiss, 3200);
    return () => window.clearTimeout(timer);
  }, [dismiss]);
  return <div role="status" className="toast">
    <CheckCircle2 />{text}
    <IconButton label="Скрыть уведомление" onClick={dismiss}><X /></IconButton>
  </div>;
}

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setManual(true);
    }
  }
  return <>
    <IconButton label={copied ? 'Скопировано' : label} className={copied ? 'check' : ''} onClick={copy}>
      {copied ? <Check /> : <Copy />}
    </IconButton>
    <span className="sr-only" aria-live="polite">{copied && 'Скопировано'}</span>
    {manual && <Dialog title="Скопируйте текст" close={() => setManual(false)}>
      <div className="dialog-body">
        <textarea readOnly aria-label="Текст для копирования" data-initial-focus rows={4} value={value}
          onFocus={event => event.currentTarget.select()} />
      </div>
    </Dialog>}
  </>;
}
