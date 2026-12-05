import { useEffect, useRef, useState } from 'preact/hooks';
import { useTranslation } from 'react-i18next';
import { AnimationsPanel } from './components/AnimationsPanel';
import { ConsolePanel } from './components/ConsolePanel';
import { DevicePane } from './components/DevicePane';
import { ElementsPanel } from './components/ElementsPanel';
import { NetworkPanel } from './components/NetworkPanel';
import { SourcesPanel } from './components/SourcesPanel';
import { SplitResizer, useResizableWidth } from './components/SplitResizer';
import { TopBar, targetKeyOf } from './components/TopBar';
import { hasExplicitClientLang, normalizeLang, syncLanguageToBackend } from './i18n';
import { postFreezeControl, WIPClient } from './lib/rpc';
import { CallFrame, DeviceInfo, InspectTarget, SessionState } from './lib/types';

type TabId = 'elements' | 'network' | 'console' | 'sources' | 'animations';

export function App() {
  const { t, i18n } = useTranslation();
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
  const [revealNodeReq, setRevealNodeReq] = useState<{ nodeId: number; seq: number } | null>(null);
  const [animBadge, setAnimBadge] = useState<string | null>(null);

  const clientRef = useRef<WIPClient | null>(null);
  const queryInitRef = useRef(new URLSearchParams(location.search));
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const devicePane = useResizableWidth('ios-h5-devtools:device-pane-w', 310, 220, 640);

  const loadDevices = async () => {
    setErrorBanner(null);
    try {
      const res = await fetch('/api/devices', {
        headers: { 'X-Language': i18n.language || 'en' },
      });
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
      setErrorBanner(
        t('app.loadDevicesFailed', { error: err instanceof Error ? err.message : String(err) }),
      );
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
      const res = await fetch(`/api/devices/${encodeURIComponent(udid)}/targets`, {
        headers: { 'X-Language': i18n.language || 'en' },
      });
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
        if (qKey && list.some((tItem) => targetKeyOf(tItem) === qKey)) return qKey;
        if (prev && list.some((tItem) => targetKeyOf(tItem) === prev)) return prev;
        return list[0] ? targetKeyOf(list[0]) : '';
      });
    } catch (err) {
      setTargets([]);
      setSelectedTargetKey('');
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    const clientLang = normalizeLang(i18n.language) || 'en';
    if (hasExplicitClientLang()) {
      void syncLanguageToBackend(clientLang);
    } else {
      fetch('/api/language')
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          const backendLang = normalizeLang(data?.lang);
          if (backendLang) {
            if (backendLang !== clientLang) {
              void i18n.changeLanguage(backendLang);
            }
          } else {
            void syncLanguageToBackend(clientLang);
          }
        })
        .catch(() => {});
    }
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
    setRevealNodeReq(null);
    setAnimBadge(null);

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
      setErrorBanner(String(params.message || t('app.inspectionError')));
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
              ariaLabel={t('app.devicePaneResizerAria')}
            />
          </>
        )}

        <main className="devtools-pane">
          <div className="tabbar">
            <button
              className={`tab ${activeTab === 'elements' ? 'active' : ''}`}
              onClick={() => openTab('elements')}
            >
              {t('app.tabs.elements')}
            </button>
            <button
              className={`tab ${activeTab === 'network' ? 'active' : ''}`}
              onClick={() => openTab('network')}
            >
              {t('app.tabs.network')}
              {sessionState?.enabled_domains.includes('Network') && (
                <span className="tab-badge">{t('app.tabs.networkOn')}</span>
              )}
            </button>
            <button
              className={`tab ${activeTab === 'console' ? 'active' : ''}`}
              onClick={() => openTab('console')}
            >
              {t('app.tabs.console')}
            </button>
            <button
              className={`tab ${activeTab === 'sources' ? 'active' : ''}`}
              onClick={() => openTab('sources')}
            >
              {t('app.tabs.sources')}
              {sessionState?.js_state === 'paused' && (
                <span className="tab-badge" style={{ color: 'var(--danger)' }}>
                  {t('app.tabs.sourcesPaused')}
                </span>
              )}
            </button>
            <button
              className={`tab ${activeTab === 'animations' ? 'active' : ''}`}
              onClick={() => openTab('animations')}
            >
              {t('app.tabs.animations')}
              {animBadge && <span className="tab-badge">{animBadge}</span>}
            </button>
          </div>

          <div className="panel-body">
            {!clientRef.current || !connected ? (
              <div className="empty-state">
                {activeTarget ? t('app.connectingSession') : t('app.selectTargetPrompt')}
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
                    <ElementsPanel client={clientRef.current} revealRequest={revealNodeReq} />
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
                {visitedTabs.has('animations') && (
                  <div
                    style={{
                      display: activeTab === 'animations' ? 'flex' : 'none',
                      flex: 1,
                      minHeight: 0,
                      flexDirection: 'column',
                    }}
                  >
                    <AnimationsPanel
                      client={clientRef.current}
                      jsState={sessionState?.js_state || 'idle'}
                      globalAnimationsPaused={Boolean(sessionState?.animations_paused)}
                      onResumeGlobalFreeze={() => void runFreeze('animations', { animations: false })}
                      onInspectNode={(nodeId) => {
                        setRevealNodeReq((prev) => ({ nodeId, seq: (prev?.seq ?? 0) + 1 }));
                        openTab('elements');
                      }}
                      onStatusBadgeChange={setAnimBadge}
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
