import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUp, Eraser, MessageSquare, Settings2, Square, Unplug } from 'lucide-react';
import { ApiError, asError, sendPrompt, type Message } from './api';
import { CopyButton, Dialog, ErrorNotice, IconButton, Select } from './controls';
import { aliasOf, type Publication } from './resources';
import mark from './mark.svg';

function Connection({ token, save, close }: { token: string; save: (value: string) => void; close: () => void }) {
  const [value, setValue] = useState(token);
  return <Dialog title="Настройки подключения" close={close} className="small">
    <form onSubmit={event => { event.preventDefault(); save(value.trim()); close(); }} autoComplete="off">
      <div className="dialog-body">
        <label className="field">
          <span>JWT команды</span>
          <input type="password" autoComplete="off" spellCheck={false} data-initial-focus
            placeholder="Вставьте токен" value={value} onChange={event => setValue(event.target.value)} />
        </label>
      </div>
      <footer className="dialog-actions">
        <button type="button" className="button secondary" onClick={close}>Отмена</button>
        <button type="submit" className="button primary">Сохранить</button>
      </footer>
    </form>
  </Dialog>;
}

// Render fenced code and inline formatting as text nodes, never as model-supplied HTML.
function Answer({ text }: { text: string }) {
  return <div className="answer">{text.split('```').map((part, index) => {
    if (index % 2) {
      const language = /^([\w+#.-]*)\s*?\r?\n/.exec(part);
      const code = part.slice(language?.[0].length ?? 0).replace(/\r?\n$/, '');
      return <div className="code-block" key={index}>
        <div>{language?.[1]}<CopyButton value={code} label="Скопировать код" /></div>
        <pre><code>{code}</code></pre>
      </div>;
    }
    const content = part.trim();
    if (!content) return null;
    return <p key={index}>{content.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).map((token, i) => {
      if (i % 2 === 0) return token;
      return token.startsWith('`') ? <code key={i}>{token.slice(1, -1)}</code> : <strong key={i}>{token.slice(2, -2)}</strong>;
    })}</p>;
  })}</div>;
}

interface Turn { question: string; answer?: string; error?: ApiError }

function context(turns: Turn[], question: string) {
  const messages: Message[] = [];
  for (const turn of turns) {
    if (turn.answer) messages.push({ role: 'user', content: turn.question }, { role: 'assistant', content: turn.answer });
  }
  messages.push({ role: 'user', content: question });
  return messages;
}

function demoAnswer() {
  return new Promise<string>(resolve => {
    window.setTimeout(() => resolve('В демо-режиме сообщения остаются в браузере.'), 400);
  });
}

export function Playground({ publications, selected, select, demo, visible, loading }: {
  publications: Publication[]; selected: string; select: (alias: string) => void;
  demo: boolean; visible: boolean; loading: boolean;
}) {
  const [settings, setSettings] = useState(false);
  const [token, setToken] = useState('');
  const [prompt, setPrompt] = useState('');
  const [history, setHistory] = useState<Record<string, Turn[]>>({});
  const [sending, setSending] = useState(false);
  const controller = useRef<AbortController>();
  const input = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const turns = history[selected];
  const options = publications.map(p => ({ label: aliasOf(p), value: aliasOf(p) }));
  const emptyLabel = loading ? 'Загрузка…' : 'Нет публикаций';

  useLayoutEffect(() => {
    if (!visible || !input.current) return;
    const field = input.current;
    function resize() {
      field.style.height = 'auto';
      field.style.height = field.scrollHeight + 'px';
    }
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [prompt, visible]);

  useLayoutEffect(() => {
    if (visible && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [turns, visible, sending, selected]);

  useEffect(() => () => controller.current?.abort(), []);

  function update(next: Turn[]) {
    setHistory(prev => ({ ...prev, [selected]: next }));
  }

  async function send() {
    const question = prompt.trim();
    if (!question || controller.current || !selected) return;
    const request = new AbortController();
    controller.current = request;
    const previous = turns ?? [];
    update([...previous, { question }]);
    setPrompt('');
    setSending(true);
    input.current?.focus();
    try {
      const answer = demo ? await demoAnswer() :
        await sendPrompt(selected, context(previous, question), token, request.signal);
      if (!request.signal.aborted) update([...previous, { question, answer }]);
    } catch (reason) {
      if (!request.signal.aborted) update([...previous, { question, error: asError(reason) }]);
    } finally {
      if (controller.current === request) {
        controller.current = undefined;
        setSending(false);
      }
    }
  }

  function cancel() {
    controller.current?.abort();
    controller.current = undefined;
    setSending(false);
    update((turns ?? []).slice(0, -1));
    setPrompt(current => current || turns?.at(-1)?.question || '');
  }

  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  }

  if (!visible) return null;
  return <section className="playground" aria-label="Playground">
    <header className="page-heading">
      <h1>Playground</h1>
      <div className="chat-controls">
        <Select label="Публикация" value={selected} disabled={!options.length || sending}
          onChange={select} options={options.length ? options : [{ value: '', label: emptyLabel }]} />
        <IconButton label="Очистить историю" onClick={() => update([])} disabled={!turns?.length || sending}>
          <Eraser />
        </IconButton>
        <IconButton label="Настройки подключения" className={token ? 'configured' : ''} onClick={() => setSettings(true)}>
          <Settings2 />
        </IconButton>
      </div>
    </header>
    <div className="conversation" role="log" aria-label="История сообщений" ref={scroll}>
      {!turns?.length && <div className="chat-empty">
        {selected ? <MessageSquare /> : <Unplug />}
        <span>{selected ? 'Начните диалог' : loading ? emptyLabel : 'Нет опубликованных моделей'}</span>
      </div>}
      <div className="thread">
        {turns?.map((turn, i) => <div className="turn" key={i}>
          <div className="question"><span className="sr-only">Вы</span>{turn.question}</div>
          {turn.error ? <ErrorNotice error={turn.error} /> :
            <div className="reply">
              <img src={mark} width={22} height={22} alt="Модель" />
              {turn.answer ? <Answer text={turn.answer} /> :
                <div role="status" aria-label="Ожидание ответа" className="waiting"><i /><i /><i /></div>}
            </div>}
        </div>)}
      </div>
    </div>
    <form className="composer" onSubmit={event => { event.preventDefault(); void send(); }}>
      <textarea ref={input} rows={1} placeholder="Введите сообщение…" aria-label="Сообщение" value={prompt}
        disabled={!selected} onKeyDown={handleKey} onChange={event => setPrompt(event.target.value)} />
      {sending
        ? <IconButton label="Остановить" key="stop" onClick={cancel}><Square fill="currentColor" /></IconButton>
        : <IconButton type="submit" key="send" label="Отправить" disabled={!selected || !prompt.trim()}><ArrowUp /></IconButton>}
    </form>
    {settings && <Connection token={token} save={setToken} close={() => setSettings(false)} />}
  </section>;
}
