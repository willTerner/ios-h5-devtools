import { DeviceInfo, InspectTarget, SessionState } from '../lib/types';

interface TopBarProps {
  devices: DeviceInfo[];
  selectedUdid: string;
  onSelectUdid: (udid: string) => void;
  targets: InspectTarget[];
  selectedTargetKey: string;
  onSelectTarget: (key: string) => void;
  onRefresh: () => void;
  sessionState: SessionState | null;
  connected: boolean;
  busyAction: string | null;
  onToggleInspect: () => void;
  onToggleAnimations: () => void;
  onToggleJs: () => void;
  onToggleBoth: () => void;
  showDevicePane: boolean;
  onToggleDevicePane: () => void;
}

export function targetKeyOf(t: Pick<InspectTarget, 'app_id' | 'page_id'>): string {
  return `${t.app_id}::${t.page_id}`;
}

function safeDecodeURIComponent(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

function isOpaqueIdSegment(seg: string): boolean {
  return /^(?:\d+|[0-9a-f]{8,}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(seg);
}

function extractPageName(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed === 'about:blank') return 'about:blank';

  try {
    const u = new URL(trimmed);
    const pathSegs = u.pathname.split('/').filter(Boolean).map(safeDecodeURIComponent);
    if (pathSegs.length > 0) {
      const last = pathSegs[pathSegs.length - 1];
      if (isOpaqueIdSegment(last) && pathSegs.length > 1) {
        return `${pathSegs[pathSegs.length - 2]}/${last}`;
      }
      return last;
    }

    if (u.hash) {
      const hashPath = u.hash.replace(/^#/, '').split('?')[0];
      const hashSegs = hashPath.split('/').filter(Boolean).map(safeDecodeURIComponent);
      if (hashSegs.length > 0) {
        const last = hashSegs[hashSegs.length - 1];
        if (isOpaqueIdSegment(last) && hashSegs.length > 1) {
          return `${hashSegs[hashSegs.length - 2]}/${last}`;
        }
        return last;
      }
    }

    return u.host || trimmed;
  } catch {
    const clean = trimmed.split(/[?#]/)[0];
    const segs = clean.split('/').filter(Boolean);
    return segs.length ? safeDecodeURIComponent(segs[segs.length - 1]) : trimmed;
  }
}

function formatTargetLabel(t: InspectTarget): string {
  const pageName = extractPageName(t.url || '');
  const title = (t.title || '').trim();
  const appName = (t.app_name || '').trim();
  const hasDistinctTitle =
    Boolean(title) &&
    title.toLowerCase() !== appName.toLowerCase() &&
    title.toLowerCase() !== pageName.toLowerCase();

  let primary: string;
  if (pageName && hasDistinctTitle) {
    primary = `${pageName} · ${title}`;
  } else if (pageName) {
    primary = pageName;
  } else if (hasDistinctTitle) {
    primary = title;
  } else {
    primary = `Page #${t.page_id}`;
  }

  return appName ? `${primary} (${appName})` : primary;
}

export function TopBar(props: TopBarProps) {
  const {
    devices,
    selectedUdid,
    onSelectUdid,
    targets,
    selectedTargetKey,
    onSelectTarget,
    onRefresh,
    sessionState,
    connected,
    busyAction,
    onToggleInspect,
    onToggleAnimations,
    onToggleJs,
    onToggleBoth,
    showDevicePane,
    onToggleDevicePane,
  } = props;

  const animPaused = Boolean(sessionState?.animations_paused);
  const jsState = sessionState?.js_state ?? 'idle';
  const inspectMode = Boolean(sessionState?.inspect_mode);
  const bothFrozen = animPaused && jsState === 'paused';
  const domains = sessionState?.enabled_domains ?? [];
  const hasSession = Boolean(selectedTargetKey && connected);

  const memMB = (() => {
    const perf = performance as unknown as { memory?: { usedJSHeapSize?: number } };
    if (perf.memory?.usedJSHeapSize) {
      return `${Math.round(perf.memory.usedJSHeapSize / (1024 * 1024))}MB`;
    }
    return null;
  })();

  const baseLabels = targets.map(formatTargetLabel);
  const labelCounts = new Map<string, number>();
  for (const label of baseLabels) {
    labelCounts.set(label, (labelCounts.get(label) || 0) + 1);
  }
  const selectedTarget = targets.find((t) => targetKeyOf(t) === selectedTargetKey) || null;

  return (
    <header className="topbar">
      <span className="topbar-brand">iOS H5 DevTools</span>

      <select
        aria-label="选择设备"
        value={selectedUdid}
        onChange={(e) => onSelectUdid((e.target as HTMLSelectElement).value)}
      >
        {!devices.length && <option value="">未检测到设备</option>}
        {devices.map((d) => (
          <option key={d.udid} value={d.udid}>
            {d.name} {d.ios_version ? `(iOS ${d.ios_version})` : ''} [{d.connection_type}]
          </option>
        ))}
      </select>

      <select
        className="topbar-target-select"
        aria-label="选择页面"
        value={selectedTargetKey}
        title={
          selectedTarget
            ? [selectedTarget.url, selectedTarget.title].filter(Boolean).join(' · ')
            : '选择页面'
        }
        onChange={(e) => onSelectTarget((e.target as HTMLSelectElement).value)}
      >
        {!targets.length && <option value="">无可用 WKWebView 页面</option>}
        {targets.map((t, idx) => {
          const k = targetKeyOf(t);
          const baseLabel = baseLabels[idx];
          const displayLabel =
            (labelCounts.get(baseLabel) || 0) > 1 ? `${baseLabel} #${t.page_id}` : baseLabel;
          return (
            <option
              key={k}
              value={k}
              title={[t.url, t.title].filter(Boolean).join(' · ') || displayLabel}
            >
              {displayLabel}
            </option>
          );
        })}
      </select>

      <button className="btn" onClick={onRefresh} title="刷新设备与页面列表">
        刷新
      </button>

      <span className="topbar-sep" />

      <button
        className={`btn ${inspectMode ? 'btn-accent' : ''}`}
        disabled={!hasSession || busyAction !== null}
        onClick={onToggleInspect}
        title="开启/关闭元素审查高亮模式"
      >
        {inspectMode ? '退出审查' : '审查元素'}
      </button>

      <button
        className={`btn ${animPaused ? 'btn-warn' : ''}`}
        disabled={!hasSession || busyAction !== null}
        onClick={onToggleAnimations}
        title="暂停/恢复 CSS 动画、WAAPI、rAF、Video 与 SVG 动画"
      >
        {animPaused ? '恢复动画' : '暂停动画'}
      </button>

      <button
        className={`btn ${jsState === 'paused' ? 'btn-danger' : jsState === 'arming' ? 'btn-warn' : ''}`}
        disabled={!hasSession || busyAction !== null}
        onClick={onToggleJs}
        title="暂停/恢复 WKWebView JavaScript 执行"
      >
        {jsState === 'paused' ? '恢复 JS' : jsState === 'arming' ? '等待 JS 断点…' : '暂停 JS'}
      </button>

      <button
        className={`btn ${bothFrozen ? 'btn-danger' : 'btn-accent'}`}
        disabled={!hasSession || busyAction !== null}
        onClick={onToggleBoth}
        title="按安全顺序同时冻结动画与 JS 执行（先冻动画再停 JS）"
      >
        {bothFrozen ? '全部恢复' : '同时冻结'}
      </button>

      <span className="topbar-spacer" />

      <span className="domain-pill" title="已按需激活的 WebKit Inspector 域（保护真机内存与 JIT）">
        <span className={`dot ${connected ? 'dot-ok' : 'dot-off'}`} />
        <span>
          {domains.length ? domains.join(' ') : 'No Domains'}
          {!domains.includes('Network') ? ' | Net:off' : ''}
          {!domains.includes('Debugger') ? ' Dbg:off' : ''}
          {memMB ? ` | Heap:${memMB}` : ''}
        </span>
      </span>

      <button className="btn" onClick={onToggleDevicePane}>
        {showDevicePane ? '隐藏真机画面' : '显示真机画面'}
      </button>
    </header>
  );
}
