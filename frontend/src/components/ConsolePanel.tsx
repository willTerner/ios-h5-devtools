import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useTranslation } from 'react-i18next';
import { RingBuffer } from '../lib/ringBuffer';
import { WIPClient } from '../lib/rpc';
import { ConsoleEntry, RemoteObject } from '../lib/types';

interface ConsolePanelProps {
  client: WIPClient;
  pausedCallFrameId: string | null;
}

interface PropertyDescriptor {
  name: string;
  value?: RemoteObject;
  get?: RemoteObject;
}

function RemoteObjectView({ client, obj }: { client: WIPClient; obj: RemoteObject }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [props, setProps] = useState<PropertyDescriptor[] | null>(null);
  const [loading, setLoading] = useState(false);

  const isExpandable = obj.type === 'object' && obj.subtype !== 'null' && Boolean(obj.objectId);

  const toggle = async () => {
    if (!isExpandable || !obj.objectId) return;
    if (expanded) {
      setExpanded(false);
      return;
    }
    setExpanded(true);
    if (props !== null) return;
    setLoading(true);
    try {
      const res = await client.call<{
        properties?: PropertyDescriptor[];
        result?: PropertyDescriptor[];
      }>('Runtime.getProperties', {
        objectId: obj.objectId,
        ownProperties: true,
        generatePreview: true,
      });
      setProps(res.properties || res.result || []);
    } catch {
      setProps([]);
    } finally {
      setLoading(false);
    }
  };

  if (obj.type === 'string') {
    return <span style={{ color: '#fde68a' }}>{JSON.stringify(obj.value)}</span>;
  }
  if (obj.type === 'number' || obj.type === 'boolean') {
    return <span style={{ color: '#93c5fd' }}>{String(obj.value)}</span>;
  }
  if (obj.type === 'undefined' || obj.subtype === 'null') {
    return <span style={{ color: 'var(--text-dim)' }}>{obj.subtype === 'null' ? 'null' : 'undefined'}</span>;
  }

  const label = obj.description || obj.className || obj.type;
  return (
    <span style={{ display: 'inline-block', verticalAlign: 'top' }}>
      <span
        style={{ cursor: isExpandable ? 'pointer' : 'default', color: '#7dd3fc' }}
        onClick={() => void toggle()}
      >
        {isExpandable ? (expanded ? '▾ ' : '▸ ') : ''}
        {label}
      </span>
      {expanded && (
        <div style={{ paddingLeft: 16, borderLeft: '1px solid var(--border)', marginTop: 2 }}>
          {loading && <div style={{ color: 'var(--text-dim)' }}>{t('console.loadingObject')}</div>}
          {props &&
            props
              .filter((p) => p.name !== '__proto__')
              .map((p) => {
                const val = p.value || p.get;
                return (
                  <div key={p.name}>
                    <span className="attr-name">{p.name}</span>:{' '}
                    {val ? <RemoteObjectView client={client} obj={val} /> : 'undefined'}
                  </div>
                );
              })}
        </div>
      )}
    </span>
  );
}

export function ConsolePanel({ client, pausedCallFrameId }: ConsolePanelProps) {
  const { t } = useTranslation();
  const bufferRef = useRef(new RingBuffer<ConsoleEntry>(500));
  const seqRef = useRef(1);
  const [entries, setEntries] = useState<ConsoleEntry[]>([]);
  const [dropped, setDropped] = useState(0);
  const [levelFilter, setLevelFilter] = useState<'all' | 'log' | 'warning' | 'error'>('all');
  const [textFilter, setTextFilter] = useState('');
  const [input, setInput] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const sync = () => {
    setEntries(bufferRef.current.toArray());
    setDropped(bufferRef.current.droppedCount);
  };

  useEffect(() => {
    void Promise.all([
      client.ensureDomain('Console'),
      client.ensureDomain('Runtime'),
    ]).catch((err) => {
      setErrMsg(err instanceof Error ? err.message : String(err));
    });

    const offAdded = client.on('Console.messageAdded', (params) => {
      const m = (params.message as Record<string, unknown>) || {};
      const levelRaw = String(m.level || 'log');
      const level = (['log', 'info', 'warning', 'error', 'debug'].includes(levelRaw)
        ? levelRaw
        : 'log') as ConsoleEntry['level'];
      bufferRef.current.push({
        id: seqRef.current++,
        level,
        source: String(m.source || 'console-api'),
        text: String(m.text || ''),
        timestamp: Number(m.timestamp || Date.now() / 1000),
        parameters: (m.parameters as RemoteObject[]) || undefined,
        url: typeof m.url === 'string' ? m.url : undefined,
        line: typeof m.line === 'number' ? m.line : undefined,
      });
      sync();
    });

    const offCleared = client.on('Console.messagesCleared', () => {
      bufferRef.current.clear();
      sync();
    });

    return () => {
      offAdded();
      offCleared();
    };
  }, [client]);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [entries.length]);

  const clearConsole = async () => {
    bufferRef.current.clear();
    sync();
    await client.call('Runtime.releaseObjectGroup', { objectGroup: 'console' }).catch(() => {});
    await client.call('Console.clearMessages', {}).catch(() => {});
  };

  const runEval = async () => {
    const expr = input.trim();
    if (!expr) return;
    setInput('');
    setHistory((prev) => [expr, ...prev.filter((h) => h !== expr)].slice(0, 50));
    setHistoryIdx(-1);

    bufferRef.current.push({
      id: seqRef.current++,
      level: 'log',
      source: 'user',
      text: `> ${expr}`,
      timestamp: Date.now() / 1000,
      isCommand: true,
    });
    sync();

    try {
      const res = pausedCallFrameId
        ? await client.call<{ result?: RemoteObject; wasThrown?: boolean }>(
            'Debugger.evaluateOnCallFrame',
            {
              callFrameId: pausedCallFrameId,
              expression: expr,
              generatePreview: true,
            },
          )
        : await client.call<{ result?: RemoteObject; wasThrown?: boolean }>(
            'Runtime.evaluate',
            {
              expression: expr,
              objectGroup: 'console',
              includeCommandLineAPI: true,
              generatePreview: true,
              userGesture: true,
            },
          );

      const obj = res.result;
      bufferRef.current.push({
        id: seqRef.current++,
        level: res.wasThrown || obj?.subtype === 'error' ? 'error' : 'info',
        source: 'eval',
        text: obj?.description || (obj?.value !== undefined ? String(obj.value) : ''),
        timestamp: Date.now() / 1000,
        parameters: obj ? [obj] : undefined,
        isEvalResult: true,
      });
      sync();
    } catch (err) {
      bufferRef.current.push({
        id: seqRef.current++,
        level: 'error',
        source: 'eval',
        text: err instanceof Error ? err.message : String(err),
        timestamp: Date.now() / 1000,
        isEvalResult: true,
      });
      sync();
    }
  };

  const filtered = useMemo(() => {
    const q = textFilter.trim().toLowerCase();
    return entries.filter((e) => {
      if (levelFilter === 'log' && e.level !== 'log' && e.level !== 'info' && e.level !== 'debug') {
        return false;
      }
      if (levelFilter === 'warning' && e.level !== 'warning') return false;
      if (levelFilter === 'error' && e.level !== 'error') return false;
      if (q && !e.text.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [entries, levelFilter, textFilter]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="subbar">
        <button className="btn btn-sm" onClick={() => void clearConsole()}>
          {t('console.clearAndRelease')}
        </button>
        {(['all', 'log', 'warning', 'error'] as const).map((lvl) => (
          <button
            key={lvl}
            className={`btn btn-sm ${levelFilter === lvl ? 'btn-accent' : ''}`}
            onClick={() => setLevelFilter(lvl)}
          >
            {t(`console.level.${lvl}`)}
          </button>
        ))}
        <input
          className="input-sm"
          style={{ width: 200 }}
          placeholder={t('console.filterPlaceholder')}
          value={textFilter}
          onInput={(e) => setTextFilter((e.target as HTMLInputElement).value)}
        />
        {pausedCallFrameId && (
          <span className="domain-pill" style={{ borderColor: 'var(--warn)', color: 'var(--warn)' }}>
            {t('console.evalPausedFrame')}
          </span>
        )}
        {dropped > 0 && (
          <span style={{ color: 'var(--warn)', fontSize: 11 }}>
            {t('console.droppedNotice', { count: dropped })}
          </span>
        )}
      </div>

      {errMsg && <div className="banner banner-err">{errMsg}</div>}

      <div className="console-list" ref={listRef}>
        {filtered.map((item) => (
          <div
            key={item.id}
            className={`console-item ${item.level}`}
            style={item.isCommand ? { color: 'var(--accent)' } : undefined}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <div>
                {item.parameters && item.parameters.length > 0 ? (
                  item.parameters.map((p, idx) => (
                    <span key={idx} style={{ marginRight: 6 }}>
                      <RemoteObjectView client={client} obj={p} />
                    </span>
                  ))
                ) : (
                  <span>{item.text}</span>
                )}
              </div>
              {item.url && (
                <span style={{ color: 'var(--text-dim)', fontSize: 11, flexShrink: 0 }}>
                  {item.url.split('/').pop()}
                  {item.line !== undefined ? `:${item.line}` : ''}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="console-input-wrap">
        <span style={{ color: 'var(--accent)', fontFamily: 'var(--mono)', paddingTop: 5 }}>&gt;</span>
        <textarea
          className="console-textarea"
          rows={1}
          placeholder={t('console.inputPlaceholder')}
          value={input}
          onInput={(e) => setInput((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void runEval();
            } else if (e.key === 'ArrowUp' && !input.includes('\n')) {
              const nextIdx = Math.min(history.length - 1, historyIdx + 1);
              if (nextIdx >= 0 && history[nextIdx]) {
                e.preventDefault();
                setHistoryIdx(nextIdx);
                setInput(history[nextIdx]);
              }
            } else if (e.key === 'ArrowDown' && !input.includes('\n')) {
              const nextIdx = historyIdx - 1;
              e.preventDefault();
              setHistoryIdx(nextIdx);
              setInput(nextIdx < 0 ? '' : history[nextIdx] || '');
            }
          }}
        />
        <button className="btn btn-accent" onClick={() => void runEval()}>
          {t('console.run')}
        </button>
      </div>
    </div>
  );
}
