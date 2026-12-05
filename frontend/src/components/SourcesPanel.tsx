import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useTranslation } from 'react-i18next';
import { WIPClient } from '../lib/rpc';
import { BreakpointInfo, CallFrame, DebuggerPauseState, ScriptInfo } from '../lib/types';
import { SplitResizer, useResizableWidth } from './SplitResizer';

interface SourcesPanelProps {
  client: WIPClient;
  enabledDomains: string[];
  jsState: DebuggerPauseState;
  callFrames: CallFrame[];
  selectedFrameId: string | null;
  onSelectFrameId: (id: string | null) => void;
}

export function SourcesPanel(props: SourcesPanelProps) {
  const { t } = useTranslation();
  const { client, enabledDomains, jsState, callFrames, selectedFrameId, onSelectFrameId } = props;
  const debuggerEnabled = enabledDomains.includes('Debugger');
  const [scripts, setScripts] = useState<ScriptInfo[]>([]);
  const [scriptFilter, setScriptFilter] = useState('');
  const [selectedScriptId, setSelectedScriptId] = useState<string>('');
  const [sourceLines, setSourceLines] = useState<string[]>([]);
  const [breakpoints, setBreakpoints] = useState<BreakpointInfo[]>([]);
  const [pauseOnExc, setPauseOnExc] = useState<'none' | 'uncaught' | 'all'>('none');
  const [scopeVars, setScopeVars] = useState<{ name: string; valueText: string }[]>([]);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const scriptsPane = useResizableWidth('ios-h5-devtools:sources-scripts-w', 240, 150, 480);
  const stackPane = useResizableWidth('ios-h5-devtools:sources-stack-w', 280, 200, 600);

  useEffect(() => {
    const offParsed = client.on('Debugger.scriptParsed', (params) => {
      const url = String(params.url || params.sourceURL || '');
      if (url.includes('__InjectedScript')) return;
      const info: ScriptInfo = {
        scriptId: String(params.scriptId || ''),
        url,
        startLine: typeof params.startLine === 'number' ? params.startLine : 0,
      };
      if (!info.scriptId) return;
      setScripts((prev) =>
        prev.some((s) => s.scriptId === info.scriptId) ? prev : [...prev, info],
      );
    });
    return () => {
      offParsed();
    };
  }, [client]);

  const activeFrame = useMemo(
    () => callFrames.find((f) => f.callFrameId === selectedFrameId) || callFrames[0] || null,
    [callFrames, selectedFrameId],
  );

  // Jump to paused call frame source automatically
  useEffect(() => {
    if (activeFrame?.location?.scriptId) {
      setSelectedScriptId(activeFrame.location.scriptId);
    }
  }, [activeFrame?.location?.scriptId, activeFrame?.location?.lineNumber]);

  // Fetch script source on demand when script is selected
  useEffect(() => {
    if (!selectedScriptId || !debuggerEnabled) {
      setSourceLines([]);
      return;
    }
    client
      .call<{ scriptSource?: string }>('Debugger.getScriptSource', { scriptId: selectedScriptId })
      .then((res) => {
        setSourceLines((res.scriptSource || '').split('\n'));
      })
      .catch((err) => {
        setErrMsg(err instanceof Error ? err.message : String(err));
      });
  }, [selectedScriptId, debuggerEnabled, client]);

  // Fetch local scope variables lazily for the selected call frame
  useEffect(() => {
    if (!activeFrame || !activeFrame.scopeChain.length) {
      setScopeVars([]);
      return;
    }
    const localScope =
      activeFrame.scopeChain.find((s) => s.type === 'local' || s.type === 'closure') ||
      activeFrame.scopeChain[0];
    const oid = localScope?.object?.objectId;
    if (!oid) {
      setScopeVars([]);
      return;
    }
    client
      .call<{ properties?: { name: string; value?: { description?: string; value?: unknown; type?: string } }[] }>(
        'Runtime.getProperties',
        { objectId: oid, ownProperties: true },
      )
      .then((res) => {
        const list = (res.properties || [])
          .filter((p) => p.name !== '__proto__')
          .map((p) => ({
            name: p.name,
            valueText:
              p.value?.description ??
              (p.value?.value !== undefined ? JSON.stringify(p.value.value) : p.value?.type || ''),
          }));
        setScopeVars(list);
      })
      .catch(() => setScopeVars([]));
  }, [activeFrame, client]);

  const toggleDebugger = async (enable: boolean) => {
    setErrMsg(null);
    try {
      if (enable) {
        await client.ensureDomain('Debugger');
      } else {
        if (jsState === 'paused') {
          await client.call('Debugger.resume', {});
        }
        await client.disableDomain('Debugger');
        setScripts([]);
        setBreakpoints([]);
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const selectedScript = scripts.find((s) => s.scriptId === selectedScriptId) || null;

  const toggleBreakpoint = async (lineNumberZeroBased: number) => {
    if (!selectedScript?.url) return;
    const existing = breakpoints.find(
      (b) => b.url === selectedScript.url && b.lineNumber === lineNumberZeroBased,
    );
    try {
      if (existing) {
        await client.call('Debugger.removeBreakpoint', { breakpointId: existing.breakpointId });
        setBreakpoints((prev) => prev.filter((b) => b.breakpointId !== existing.breakpointId));
      } else {
        const res = await client.call<{ breakpointId?: string }>('Debugger.setBreakpointByUrl', {
          url: selectedScript.url,
          lineNumber: lineNumberZeroBased,
          columnNumber: 0,
        });
        if (res.breakpointId) {
          setBreakpoints((prev) => [
            ...prev,
            {
              breakpointId: res.breakpointId!,
              url: selectedScript.url,
              lineNumber: lineNumberZeroBased,
            },
          ]);
        }
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  if (!debuggerEnabled) {
    return (
      <div className="empty-state">
        <div>
          <strong>{t('sources.disabledTitle')}</strong>
          {t('sources.disabledDesc')}
        </div>
        <div style={{ marginTop: 10 }}>
          <button className="btn btn-accent" onClick={() => void toggleDebugger(true)}>
            {t('sources.enableButton')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="subbar">
        {jsState === 'paused' ? (
          <button
            className="btn btn-sm btn-ok"
            onClick={() => void client.call('Debugger.resume', {})}
          >
            {t('sources.resume')}
          </button>
        ) : (
          <button
            className="btn btn-sm btn-warn"
            onClick={() => void client.call('Debugger.pause', {})}
          >
            {t('sources.pauseJs')}
          </button>
        )}
        <button
          className="btn btn-sm"
          disabled={jsState !== 'paused'}
          onClick={() => void client.call('Debugger.stepOver', {})}
        >
          {t('sources.stepOver')}
        </button>
        <button
          className="btn btn-sm"
          disabled={jsState !== 'paused'}
          onClick={() => void client.call('Debugger.stepInto', {})}
        >
          {t('sources.stepInto')}
        </button>
        <button
          className="btn btn-sm"
          disabled={jsState !== 'paused'}
          onClick={() => void client.call('Debugger.stepOut', {})}
        >
          {t('sources.stepOut')}
        </button>

        <select
          className="input-sm"
          value={pauseOnExc}
          onChange={(e) => {
            const state = (e.target as HTMLSelectElement).value as 'none' | 'uncaught' | 'all';
            setPauseOnExc(state);
            void client.call('Debugger.setPauseOnExceptions', { state }).catch(() => {});
          }}
        >
          <option value="none">{t('sources.exceptionsOff')}</option>
          <option value="uncaught">{t('sources.exceptionsUncaught')}</option>
          <option value="all">{t('sources.exceptionsAll')}</option>
        </select>

        <span className="topbar-spacer" />
        <button className="btn btn-sm btn-danger" onClick={() => void toggleDebugger(false)}>
          {t('sources.disableDebugger')}
        </button>
      </div>

      {errMsg && <div className="banner banner-err">{errMsg}</div>}

      <div className="split-h" ref={splitRef}>
        <div
          className="split-left"
          style={{ width: `${scriptsPane.width}px`, flex: '0 0 auto', padding: 6 }}
        >
          <input
            className="input-sm"
            style={{ width: '100%', marginBottom: 6 }}
            placeholder={t('sources.filterScriptsPlaceholder')}
            value={scriptFilter}
            onInput={(e) => setScriptFilter((e.target as HTMLInputElement).value)}
          />
          <div style={{ fontWeight: 600, color: 'var(--text-muted)', marginBottom: 4 }}>
            {t('sources.scriptsHeading', { count: scripts.length })}
          </div>
          {scripts
            .filter(
              (s) =>
                !scriptFilter.trim() ||
                s.url.toLowerCase().includes(scriptFilter.toLowerCase()),
            )
            .map((s) => (
              <div
                key={s.scriptId}
                className={`dom-row ${selectedScriptId === s.scriptId ? 'selected' : ''}`}
                onClick={() => setSelectedScriptId(s.scriptId)}
                title={s.url}
              >
                {s.url ? s.url.split('/').pop() || s.url : `script#${s.scriptId}`}
              </div>
            ))}

          {breakpoints.length > 0 && (
            <>
              <div
                style={{ fontWeight: 600, color: 'var(--text-muted)', marginTop: 10, marginBottom: 4 }}
              >
                {t('sources.breakpointsHeading', { count: breakpoints.length })}
              </div>
              {breakpoints.map((b) => (
                <div key={b.breakpointId} className="dom-row">
                  {b.url.split('/').pop()}:{b.lineNumber + 1}
                </div>
              ))}
            </>
          )}
        </div>

        <SplitResizer
          side="left"
          size={scriptsPane.width}
          min={150}
          max={480}
          containerRef={splitRef}
          minSiblingWidth={320}
          onChange={scriptsPane.setWidth}
          onCommit={scriptsPane.commitWidth}
          onReset={scriptsPane.resetWidth}
          ariaLabel={t('sources.scriptsResizerAria')}
        />

        <div className="code-view">
          {sourceLines.length === 0 ? (
            <div className="empty-state">{t('sources.emptyCode')}</div>
          ) : (
            sourceLines.map((lineText, idx) => {
              const isPausedLine =
                jsState === 'paused' &&
                activeFrame?.location?.scriptId === selectedScriptId &&
                activeFrame?.location?.lineNumber === idx;
              const hasBp = breakpoints.some(
                (b) => b.url === selectedScript?.url && b.lineNumber === idx,
              );
              return (
                <div key={idx} className={`code-line ${isPausedLine ? 'paused' : ''}`}>
                  <span
                    className={`code-gutter ${hasBp ? 'bp' : ''}`}
                    onClick={() => void toggleBreakpoint(idx)}
                    title={t('sources.toggleBreakpointTitle')}
                  >
                    {idx + 1}
                  </span>
                  <span className="code-text">{lineText || ' '}</span>
                </div>
              );
            })
          )}
        </div>

        {jsState === 'paused' && (
          <>
            <SplitResizer
              side="right"
              size={stackPane.width}
              min={200}
              max={600}
              containerRef={splitRef}
              minSiblingWidth={320}
              onChange={stackPane.setWidth}
              onCommit={stackPane.commitWidth}
              onReset={stackPane.resetWidth}
              ariaLabel={t('sources.stackResizerAria')}
            />
            <div
              className="split-right"
              style={{
                width: `${stackPane.width}px`,
                maxWidth: 'calc(100% - 280px)',
                padding: 8,
              }}
            >
            <div className="style-selector" style={{ marginBottom: 6 }}>
              {t('sources.callStackHeading', { count: callFrames.length })}
            </div>
            {callFrames.map((f, i) => (
              <div
                key={f.callFrameId}
                className={`dom-row ${activeFrame?.callFrameId === f.callFrameId ? 'selected' : ''}`}
                onClick={() => onSelectFrameId(f.callFrameId)}
              >
                <span>
                  #{i} {f.functionName || t('sources.anonymousFunc')}{' '}
                  <span style={{ color: 'var(--text-dim)' }}>
                    :{(f.location?.lineNumber ?? 0) + 1}
                  </span>
                </span>
              </div>
            ))}

            <div className="style-selector" style={{ marginTop: 12, marginBottom: 6 }}>
              {t('sources.scopeVariablesHeading')}
            </div>
            {scopeVars.length === 0 ? (
              <div style={{ color: 'var(--text-dim)' }}>{t('sources.noLocalVars')}</div>
            ) : (
              scopeVars.map((v) => (
                <div key={v.name} className="style-prop" style={{ paddingLeft: 0 }}>
                  <span className="prop-name">{v.name}</span>:{' '}
                  <span className="prop-val">{v.valueText}</span>
                </div>
              ))
            )}
          </div>
          </>
        )}
      </div>
    </div>
  );
}
