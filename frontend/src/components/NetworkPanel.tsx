import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { RingBuffer } from '../lib/ringBuffer';
import { WIPClient } from '../lib/rpc';
import { NetworkEntry } from '../lib/types';
import { SplitResizer, useResizableWidth } from './SplitResizer';

interface NetworkPanelProps {
  client: WIPClient;
  enabledDomains: string[];
}

const PREVIEW_LIMIT_CHARS = 512 * 1024;

export function NetworkPanel({ client, enabledDomains }: NetworkPanelProps) {
  const recording = enabledDomains.includes('Network');
  const bufferRef = useRef(new RingBuffer<NetworkEntry>(500));
  const byIdRef = useRef(new Map<string, NetworkEntry>());
  const [entries, setEntries] = useState<NetworkEntry[]>([]);
  const [dropped, setDropped] = useState(0);
  const [filter, setFilter] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'headers' | 'payload' | 'response'>('headers');
  const [bodyState, setBodyState] = useState<{
    requestId: string;
    loading: boolean;
    body?: string;
    base64Encoded?: boolean;
    error?: string;
  } | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const detailPane = useResizableWidth('ios-h5-devtools:network-detail-w', 420, 240, 960);

  const syncFromBuffer = () => {
    setEntries(bufferRef.current.toArray());
    setDropped(bufferRef.current.droppedCount);
  };

  useEffect(() => {
    const offReq = client.on('Network.requestWillBeSent', (params) => {
      const requestId = String(params.requestId || '');
      if (!requestId) return;
      const req = (params.request as Record<string, unknown>) || {};
      const entry: NetworkEntry = {
        requestId,
        url: String(req.url || ''),
        method: String(req.method || 'GET'),
        type: String(params.type || 'Other'),
        startTime: Number(params.timestamp || Date.now() / 1000),
        requestHeaders: (req.headers as Record<string, string>) || {},
        postData: typeof req.postData === 'string' ? req.postData : undefined,
      };
      byIdRef.current.set(requestId, entry);
      bufferRef.current.push(entry);
      // Keep lookup map bounded to buffer contents
      if (byIdRef.current.size > bufferRef.current.capacity + 50) {
        const keep = new Set(bufferRef.current.toArray().map((e) => e.requestId));
        for (const k of byIdRef.current.keys()) {
          if (!keep.has(k)) byIdRef.current.delete(k);
        }
      }
      syncFromBuffer();
    });

    const offResp = client.on('Network.responseReceived', (params) => {
      const requestId = String(params.requestId || '');
      const existing = byIdRef.current.get(requestId);
      if (!existing) return;
      const resp = (params.response as Record<string, unknown>) || {};
      existing.status = typeof resp.status === 'number' ? resp.status : undefined;
      existing.statusText = typeof resp.statusText === 'string' ? resp.statusText : undefined;
      existing.mimeType = typeof resp.mimeType === 'string' ? resp.mimeType : undefined;
      existing.responseHeaders = (resp.headers as Record<string, string>) || {};
      if (params.type) existing.type = String(params.type);
      syncFromBuffer();
    });

    const offDone = client.on('Network.loadingFinished', (params) => {
      const requestId = String(params.requestId || '');
      const existing = byIdRef.current.get(requestId);
      if (!existing) return;
      existing.endTime = Number(params.timestamp || existing.startTime);
      const metrics = (params.metrics as Record<string, unknown>) || {};
      const len =
        typeof metrics.responseBodyBytesReceived === 'number'
          ? metrics.responseBodyBytesReceived
          : typeof params.encodedDataLength === 'number'
            ? params.encodedDataLength
            : undefined;
      existing.encodedDataLength = len;
      syncFromBuffer();
    });

    const offFail = client.on('Network.loadingFailed', (params) => {
      const requestId = String(params.requestId || '');
      const existing = byIdRef.current.get(requestId);
      if (!existing) return;
      existing.failed = true;
      existing.errorText = String(params.errorText || 'Failed');
      existing.endTime = Number(params.timestamp || existing.startTime);
      syncFromBuffer();
    });

    return () => {
      offReq();
      offResp();
      offDone();
      offFail();
    };
  }, [client]);

  const toggleRecording = async () => {
    setErrMsg(null);
    try {
      if (recording) {
        await client.disableDomain('Network');
      } else {
        await client.ensureDomain('Network');
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const clearAll = () => {
    bufferRef.current.clear();
    byIdRef.current.clear();
    setSelectedId(null);
    setBodyState(null);
    syncFromBuffer();
  };

  const selectedEntry = useMemo(
    () => entries.find((e) => e.requestId === selectedId) || null,
    [entries, selectedId],
  );

  useEffect(() => {
    if (!selectedEntry || detailTab !== 'response') return;
    if (bodyState && bodyState.requestId === selectedEntry.requestId) return;

    const reqId = selectedEntry.requestId;
    setBodyState({ requestId: reqId, loading: true });
    client
      .call<{ body?: string; base64Encoded?: boolean }>('Network.getResponseBody', {
        requestId: reqId,
      })
      .then((res) => {
        setBodyState({
          requestId: reqId,
          loading: false,
          body: res.body ?? '',
          base64Encoded: Boolean(res.base64Encoded),
        });
      })
      .catch((err) => {
        setBodyState({
          requestId: reqId,
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        });
      });
  }, [selectedEntry, detailTab, client]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) =>
        e.url.toLowerCase().includes(q) ||
        e.method.toLowerCase().includes(q) ||
        String(e.status ?? '').includes(q) ||
        e.type.toLowerCase().includes(q),
    );
  }, [entries, filter]);

  const downloadBody = (entry: NetworkEntry, body: string, base64Encoded: boolean) => {
    const blob = base64Encoded
      ? new Blob([Uint8Array.from(atob(body), (c) => c.charCodeAt(0))])
      : new Blob([body], { type: entry.mimeType || 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `response-${entry.requestId}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="subbar">
        <button
          className={`btn btn-sm ${recording ? 'btn-danger' : 'btn-accent'}`}
          onClick={() => void toggleRecording()}
        >
          {recording ? '停止抓包 (Network.disable)' : '开始抓包 (Network.enable)'}
        </button>
        <button className="btn btn-sm" onClick={clearAll}>
          清空 ({entries.length}/500)
        </button>
        <input
          className="input-sm"
          style={{ width: 220 }}
          placeholder="过滤 URL / Method / Status / Type…"
          value={filter}
          onInput={(e) => setFilter((e.target as HTMLInputElement).value)}
        />
        {dropped > 0 && (
          <span style={{ color: 'var(--warn)', fontSize: 11 }}>
            已丢弃最早 {dropped} 条请求（环形上限 500）
          </span>
        )}
      </div>

      {errMsg && <div className="banner banner-err">{errMsg}</div>}

      {!recording && entries.length === 0 ? (
        <div className="empty-state">
          <div>
            <strong>Network 域默认按需关闭</strong>，以零开销保护 iPhone <code>WebContent</code> 内存。
          </div>
          <div style={{ marginTop: 10 }}>
            <button className="btn btn-accent" onClick={() => void toggleRecording()}>
              开启 Network 抓包
            </button>
          </div>
        </div>
      ) : (
        <div className="split-h" ref={splitRef}>
          <div className="split-left">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Name / URL</th>
                  <th>Method</th>
                  <th>Status</th>
                  <th>Type</th>
                  <th>Time</th>
                  <th>Size</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((e) => {
                  const durMs =
                    e.endTime !== undefined
                      ? `${Math.max(0, Math.round((e.endTime - e.startTime) * 1000))}ms`
                      : '…';
                  const statusStr = e.failed
                    ? 'Failed'
                    : e.status !== undefined
                      ? String(e.status)
                      : '…';
                  const shortUrl = e.url.replace(/^https?:\/\/[^/]+/, '') || e.url;
                  return (
                    <tr
                      key={e.requestId}
                      className={selectedId === e.requestId ? 'selected' : ''}
                      onClick={() => setSelectedId(e.requestId)}
                    >
                      <td title={e.url}>{shortUrl}</td>
                      <td>{e.method}</td>
                      <td
                        style={{
                          color:
                            e.failed || (e.status && e.status >= 400)
                              ? 'var(--danger)'
                              : 'var(--ok)',
                        }}
                      >
                        {statusStr}
                      </td>
                      <td>{e.type}</td>
                      <td>{durMs}</td>
                      <td>{e.encodedDataLength !== undefined ? `${e.encodedDataLength} B` : '-'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {selectedEntry && (
            <>
              <SplitResizer
                side="right"
                size={detailPane.width}
                min={240}
                max={960}
                containerRef={splitRef}
                minSiblingWidth={220}
                onChange={detailPane.setWidth}
                onCommit={detailPane.commitWidth}
                onReset={detailPane.resetWidth}
                ariaLabel="调整右侧请求详情面板宽度"
              />
              <div
                className="split-right"
                style={{
                  width: `${detailPane.width}px`,
                  maxWidth: 'calc(100% - 200px)',
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
              <div className="subbar">
                <button
                  className={`btn btn-sm ${detailTab === 'headers' ? 'btn-accent' : ''}`}
                  onClick={() => setDetailTab('headers')}
                >
                  Headers
                </button>
                <button
                  className={`btn btn-sm ${detailTab === 'payload' ? 'btn-accent' : ''}`}
                  onClick={() => setDetailTab('payload')}
                >
                  Payload
                </button>
                <button
                  className={`btn btn-sm ${detailTab === 'response' ? 'btn-accent' : ''}`}
                  onClick={() => setDetailTab('response')}
                >
                  Response
                </button>
                <span className="topbar-spacer" />
                <button className="btn btn-sm" onClick={() => setSelectedId(null)}>
                  ✕
                </button>
              </div>

              <div style={{ flex: 1, overflow: 'auto', padding: 8 }}>
                {detailTab === 'headers' && (
                  <div>
                    <div className="style-section">
                      <div className="style-selector">General</div>
                      <pre className="json-pre">
                        {`URL: ${selectedEntry.url}\nMethod: ${selectedEntry.method}\nStatus: ${selectedEntry.status ?? 'pending'} ${selectedEntry.statusText || ''}`}
                      </pre>
                    </div>
                    <div className="style-section">
                      <div className="style-selector">Response Headers</div>
                      <pre className="json-pre">
                        {JSON.stringify(selectedEntry.responseHeaders || {}, null, 2)}
                      </pre>
                    </div>
                    <div className="style-section">
                      <div className="style-selector">Request Headers</div>
                      <pre className="json-pre">
                        {JSON.stringify(selectedEntry.requestHeaders || {}, null, 2)}
                      </pre>
                    </div>
                  </div>
                )}

                {detailTab === 'payload' && (
                  <pre className="json-pre">
                    {selectedEntry.postData || '(No request payload)'}
                  </pre>
                )}

                {detailTab === 'response' && (
                  <div>
                    {bodyState?.loading && <div className="empty-state">正在按需拉取响应体…</div>}
                    {bodyState?.error && (
                      <div className="banner banner-err">{bodyState.error}</div>
                    )}
                    {bodyState && !bodyState.loading && !bodyState.error && (
                      <>
                        {bodyState.body && bodyState.body.length > PREVIEW_LIMIT_CHARS && (
                          <div className="banner">
                            <span>响应体超过 512KB，已截断内联预览</span>
                            <button
                              className="btn btn-sm"
                              onClick={() =>
                                downloadBody(
                                  selectedEntry,
                                  bodyState.body || '',
                                  Boolean(bodyState.base64Encoded),
                                )
                              }
                            >
                              下载完整内容
                            </button>
                          </div>
                        )}
                        <pre className="json-pre">
                          {bodyState.base64Encoded
                            ? `[Base64 encoded, ${bodyState.body?.length || 0} chars]\n${(bodyState.body || '').slice(0, PREVIEW_LIMIT_CHARS)}`
                            : (bodyState.body || '(Empty response)').slice(0, PREVIEW_LIMIT_CHARS)}
                        </pre>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
