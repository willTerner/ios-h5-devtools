import { useEffect, useRef, useState } from 'preact/hooks';
import { ConsolePanel } from './components/ConsolePanel';
import { DevicePane } from './components/DevicePane';
import { ElementsPanel } from './components/ElementsPanel';
import { NetworkPanel } from './components/NetworkPanel';
import { SourcesPanel } from './components/SourcesPanel';
import { SplitResizer, useResizableWidth } from './components/SplitResizer';
import { TopBar, targetKeyOf } from './components/TopBar';
import { postFreezeControl, WIPClient } from './lib/rpc';
import { CallFrame, DeviceInfo, InspectTarget, SessionState } from './lib/types';

type TabId = 'elements' | 'network' | 'console' | 'sources';

export function App() {
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [selectedUdid, setSelectedUdid] = useState('');
  const [targets, setTargets] = useState<InspectTarget[]>([]);
  const [selectedTargetKey, setSelectedTargetKey] = useState('');
  const [activeTab, setActiveTab] = useState<TabId>('elements');
  const [visitedTabs, setVisitedTabs] = useState<Set<TabId>>(new Set(['elements']));
  const [showDevicePane, setShowDevicePane] = useState(true);
  const [connected, setConnected] = useState(false);
  const [sessionState, setSessionState] = useState<SessionState | null>(null);
  const [callFrames, setCallFrames] = useState<CallFrame[]>([]);
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const clientRef = useRef<WIPClient | null>(null);
  const queryInitRef = useRef(new URLSearchParams(location.search));
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const devicePane = useResizableWidth('ios-h5-devtools:device-pane-w', 310, 220, 640);

  const loadDevices = async () => {
    setErrorBanner(null);
    try {
      const res = await fetch('/api/devices');
      const data = await res.json();
      const list: DeviceInfo[] = data.devices || [];
      setDevices(list);

      const qUdid = queryInitRef.current.get('udid');
      setSelectedUdid((prev) => {
        if (qUdid && list.some((d) => d.udid === qUdid)) return qUdid;
        if (prev && list.some((d) => d.udid === prev)) return prev;
        return list[0]?.udid || '';
      });
    } catch (err) {
      setErrorBanner(`获取设备列表失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const loadTargets = async (udid: string) => {
    if (!udid) {
      setTargets([]);
      setSelectedTargetKey('');
      return;
    }
    setErrorBanner(null);
    try {
      const res = await fetch(`/api/devices/${encodeURIComponent(udid)}/targets`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || data.error || `HTTP ${res.status}`);
      }
      const list: InspectTarget[] = data.targets || [];
      setTargets(list);

      const qApp = queryInitRef.current.get('appId');
      const qPage = queryInitRef.current.get('pageId');
      const qKey = qApp && qPage ? `${qApp}::${qPage}` : '';
      setSelectedTargetKey((prev) => {
        if (qKey && list.some((t) => targetKeyOf(t) === qKey)) return qKey;
        if (prev && list.some((t) => targetKeyOf(t) === prev)) return prev;
        return list[0] ? targetKeyOf(list[0]) : '';
      });
    } catch (err) {
      setTargets([]);
      setSelectedTargetKey('');
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void loadDevices();
  }, []);

  useEffect(() => {
    if (selectedUdid) {
      void loadTargets(selectedUdid);
    }
  }, [selectedUdid]);

  const activeTarget = targets.find((t) => targetKeyOf(t) === selectedTargetKey) || null;

  useEffect(() => {
    if (clientRef.current) {
      clientRef.current.disconnect();
      clientRef.current = null;
    }
    setConnected(false);
    setSessionState(null);
    setCallFrames([]);
    setSelectedFrameId(null);

    if (!activeTarget) return;

    const client = new WIPClient(activeTarget.udid, activeTarget.app_id, activeTarget.page_id);
    clientRef.current = client;

    const offStatus = client.onStatus((c) => setConnected(c));
    const offState = client.on('H5DT.sessionState', (params) => {
      setSessionState(params as unknown as SessionState);
    });
    const offPaused = client.on('Debugger.paused', (params) => {
      const frames = (params.callFrames as CallFrame[]) || [];
      setCallFrames(frames);
      setSelectedFrameId(frames[0]?.callFrameId || null);
    });
    const offResumed = client.on('Debugger.resumed', () => {
      setCallFrames([]);
      setSelectedFrameId(null);
    });
    const offErr = client.on('H5DT.error', (params) => {
      setErrorBanner(String(params.message || 'Inspection error'));
    });
    const offInspectorInspect = client.on('Inspector.inspect', () => openTab('elements'));
    const offDomInspect = client.on('DOM.inspect', () => openTab('elements'));
    const offDomInspectReq = client.on('DOM.inspectNodeRequested', () => openTab('elements'));

    client.connect().catch((err) => {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    });

    return () => {
      offStatus();
      offState();
      offPaused();
      offResumed();
      offErr();
      offInspectorInspect();
      offDomInspect();
      offDomInspectReq();
      client.disconnect();
    };
  }, [activeTarget?.udid, activeTarget?.app_id, activeTarget?.page_id]);

  const openTab = (tab: TabId) => {
    setActiveTab(tab);
    setVisitedTabs((prev) => {
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
  };

  const runFreeze = async (
    label: string,
    payload: { animations?: boolean; js?: boolean; both?: boolean; inspect?: boolean },
  ) => {
    if (!activeTarget) return;
    setBusyAction(label);
    setErrorBanner(null);
    try {
      const state = await postFreezeControl(
        activeTarget.udid,
        activeTarget.app_id,
        activeTarget.page_id,
        payload,
      );
      setSessionState(state);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const pausedFrameId = sessionState?.js_state === 'paused' ? selectedFrameId : null;

  return (
    <div className="wb-shell">
      <TopBar
        devices={devices}
        selectedUdid={selectedUdid}
        onSelectUdid={(udid) => {
          queryInitRef.current.delete('udid');
          setSelectedUdid(udid);
        }}
        targets={targets}
        selectedTargetKey={selectedTargetKey}
        onSelectTarget={(key) => {
          queryInitRef.current.delete('appId');
          queryInitRef.current.delete('pageId');
          setSelectedTargetKey(key);
        }}
        onRefresh={() => {
          void loadDevices();
          if (selectedUdid) void loadTargets(selectedUdid);
        }}
        sessionState={sessionState}
        connected={connected}
        busyAction={busyAction}
        onToggleInspect={() => {
          if (!sessionState?.inspect_mode) openTab('elements');
          void runFreeze('inspect', { inspect: !sessionState?.inspect_mode });
        }}
        onToggleAnimations={() =>
          void runFreeze('animations', { animations: !sessionState?.animations_paused })
        }
        onToggleJs={() => {
          const isPausedOrArming =
            sessionState?.js_state === 'paused' || sessionState?.js_state === 'arming';
          if (!isPausedOrArming) openTab('sources');
          void runFreeze('js', { js: !isPausedOrArming });
        }}
        onToggleBoth={() => {
          const bothFrozen =
            Boolean(sessionState?.animations_paused) && sessionState?.js_state === 'paused';
          void runFreeze('both', { both: !bothFrozen });
        }}
        showDevicePane={showDevicePane}
        onToggleDevicePane={() => setShowDevicePane((v) => !v)}
      />

      {errorBanner && (
        <div className="banner banner-err">
          <span>{errorBanner}</span>
          <button className="btn btn-sm" onClick={() => setErrorBanner(null)}>
            ✕
          </button>
        </div>
      )}

      <div className="workspace" ref={workspaceRef}>
        {showDevicePane && (
          <>
            <DevicePane
              activeUdid={selectedUdid}
              width={devicePane.width}
              client={clientRef.current}
              connected={connected}
              jsPaused={sessionState?.js_state === 'paused'}
              activeUrl={activeTarget?.url || ''}
              onReloadTargets={() => {
                if (selectedUdid) void loadTargets(selectedUdid);
              }}
              onClose={() => setShowDevicePane(false)}
            />
            <SplitResizer
              side="left"
              size={devicePane.width}
              min={220}
              max={640}
              containerRef={workspaceRef}
              minSiblingWidth={380}
              onChange={devicePane.setWidth}
              onCommit={devicePane.commitWidth}
              onReset={devicePane.resetWidth}
              ariaLabel="调整设备画面与调试区宽度"
            />
          </>
        )}

        <main className="devtools-pane">
          <div className="tabbar">
            <button
              className={`tab ${activeTab === 'elements' ? 'active' : ''}`}
              onClick={() => openTab('elements')}
            >
              Elements & Styles
            </button>
            <button
              className={`tab ${activeTab === 'network' ? 'active' : ''}`}
              onClick={() => openTab('network')}
            >
              Network
              {sessionState?.enabled_domains.includes('Network') && (
                <span className="tab-badge">ON</span>
              )}
            </button>
            <button
              className={`tab ${activeTab === 'console' ? 'active' : ''}`}
              onClick={() => openTab('console')}
            >
              Console
            </button>
            <button
              className={`tab ${activeTab === 'sources' ? 'active' : ''}`}
              onClick={() => openTab('sources')}
            >
              Sources (JS)
              {sessionState?.js_state === 'paused' && (
                <span className="tab-badge" style={{ color: 'var(--danger)' }}>
                  PAUSED
                </span>
              )}
            </button>
          </div>

          <div className="panel-body">
            {!clientRef.current || !connected ? (
              <div className="empty-state">
                {activeTarget
                  ? '正在建立真机 WebKit Inspector 会话…'
                  : '请先在顶部选择一个可调试的 iOS 设备与 WKWebView 页面'}
              </div>
            ) : (
              <>
                {visitedTabs.has('elements') && (
                  <div
                    style={{
                      display: activeTab === 'elements' ? 'flex' : 'none',
                      flex: 1,
                      minHeight: 0,
                      flexDirection: 'column',
                    }}
                  >
                    <ElementsPanel client={clientRef.current} />
                  </div>
                )}
                {visitedTabs.has('network') && (
                  <div
                    style={{
                      display: activeTab === 'network' ? 'flex' : 'none',
                      flex: 1,
                      minHeight: 0,
                      flexDirection: 'column',
                    }}
                  >
                    <NetworkPanel
                      client={clientRef.current}
                      enabledDomains={sessionState?.enabled_domains || []}
                    />
                  </div>
                )}
                {visitedTabs.has('console') && (
                  <div
                    style={{
                      display: activeTab === 'console' ? 'flex' : 'none',
                      flex: 1,
                      minHeight: 0,
                      flexDirection: 'column',
                    }}
                  >
                    <ConsolePanel
                      client={clientRef.current}
                      pausedCallFrameId={pausedFrameId}
                    />
                  </div>
                )}
                {visitedTabs.has('sources') && (
                  <div
                    style={{
                      display: activeTab === 'sources' ? 'flex' : 'none',
                      flex: 1,
                      minHeight: 0,
                      flexDirection: 'column',
                    }}
                  >
                    <SourcesPanel
                      client={clientRef.current}
                      enabledDomains={sessionState?.enabled_domains || []}
                      jsState={sessionState?.js_state || 'idle'}
                      callFrames={callFrames}
                      selectedFrameId={selectedFrameId}
                      onSelectFrameId={setSelectedFrameId}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
