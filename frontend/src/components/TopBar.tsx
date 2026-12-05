import { useTranslation } from 'react-i18next';
import { changeAppLanguage, normalizeLang } from '../i18n';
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

function formatTargetLabel(target: InspectTarget, pageFallback: string): string {
  const pageName = extractPageName(target.url || '');
  const title = (target.title || '').trim();
  const appName = (target.app_name || '').trim();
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
    primary = pageFallback;
  }

  return appName ? `${primary} (${appName})` : primary;
}

export function TopBar(props: TopBarProps) {
  const { t, i18n } = useTranslation();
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
  const currentLang = normalizeLang(i18n.language) || 'en';

  const memMB = (() => {
    const perf = performance as unknown as { memory?: { usedJSHeapSize?: number } };
    if (perf.memory?.usedJSHeapSize) {
      return `${Math.round(perf.memory.usedJSHeapSize / (1024 * 1024))}MB`;
    }
    return null;
  })();

  const baseLabels = targets.map((item) =>
    formatTargetLabel(item, t('topbar.pageFallback', { id: item.page_id })),
  );
  const labelCounts = new Map<string, number>();
  for (const label of baseLabels) {
    labelCounts.set(label, (labelCounts.get(label) || 0) + 1);
  }
  const selectedTarget = targets.find((item) => targetKeyOf(item) === selectedTargetKey) || null;

  return (
    <header className="topbar">
      <span className="topbar-brand">{t('topbar.brand')}</span>

      <select
        aria-label={t('topbar.selectDevice')}
        value={selectedUdid}
        onChange={(e) => onSelectUdid((e.target as HTMLSelectElement).value)}
      >
        {!devices.length && <option value="">{t('topbar.noDevices')}</option>}
        {devices.map((d) => (
          <option key={d.udid} value={d.udid}>
            {d.name} {d.ios_version ? `(iOS ${d.ios_version})` : ''} [{d.connection_type}]
          </option>
        ))}
      </select>

      <select
        className="topbar-target-select"
        aria-label={t('topbar.selectPage')}
        value={selectedTargetKey}
        title={
          selectedTarget
            ? [selectedTarget.url, selectedTarget.title].filter(Boolean).join(' · ')
            : t('topbar.selectPage')
        }
        onChange={(e) => onSelectTarget((e.target as HTMLSelectElement).value)}
      >
        {!targets.length && <option value="">{t('topbar.noPages')}</option>}
        {targets.map((item, idx) => {
          const k = targetKeyOf(item);
          const baseLabel = baseLabels[idx];
          const displayLabel =
            (labelCounts.get(baseLabel) || 0) > 1 ? `${baseLabel} #${item.page_id}` : baseLabel;
          return (
            <option
              key={k}
              value={k}
              title={[item.url, item.title].filter(Boolean).join(' · ') || displayLabel}
            >
              {displayLabel}
            </option>
          );
        })}
      </select>

      <button className="btn" onClick={onRefresh} title={t('topbar.refreshTitle')}>
        {t('topbar.refresh')}
      </button>

      <span className="topbar-sep" />

      <button
        className={`btn ${inspectMode ? 'btn-accent' : ''}`}
        disabled={!hasSession || busyAction !== null}
        onClick={onToggleInspect}
        title={t('topbar.inspectTitle')}
      >
        {inspectMode ? t('topbar.exitInspect') : t('topbar.inspect')}
      </button>

      <button
        className={`btn ${animPaused ? 'btn-warn' : ''}`}
        disabled={!hasSession || busyAction !== null}
        onClick={onToggleAnimations}
        title={t('topbar.animTitle')}
      >
        {animPaused ? t('topbar.resumeAnim') : t('topbar.pauseAnim')}
      </button>

      <button
        className={`btn ${jsState === 'paused' ? 'btn-danger' : jsState === 'arming' ? 'btn-warn' : ''}`}
        disabled={!hasSession || busyAction !== null}
        onClick={onToggleJs}
        title={t('topbar.jsTitle')}
      >
        {jsState === 'paused'
          ? t('topbar.resumeJs')
          : jsState === 'arming'
            ? t('topbar.armingJs')
            : t('topbar.pauseJs')}
      </button>

      <button
        className={`btn ${bothFrozen ? 'btn-danger' : 'btn-accent'}`}
        disabled={!hasSession || busyAction !== null}
        onClick={onToggleBoth}
        title={t('topbar.bothTitle')}
      >
        {bothFrozen ? t('topbar.resumeAll') : t('topbar.freezeAll')}
      </button>

      <span className="topbar-spacer" />

      <span className="domain-pill" title={t('topbar.domainsTitle')}>
        <span className={`dot ${connected ? 'dot-ok' : 'dot-off'}`} />
        <span>
          {domains.length ? domains.join(' ') : t('topbar.noDomains')}
          {!domains.includes('Network') ? ` | ${t('topbar.netOff')}` : ''}
          {!domains.includes('Debugger') ? ` ${t('topbar.dbgOff')}` : ''}
          {memMB ? ` | ${t('topbar.heap', { size: memMB })}` : ''}
        </span>
      </span>

      <button className="btn" onClick={onToggleDevicePane}>
        {showDevicePane ? t('topbar.hideDevicePane') : t('topbar.showDevicePane')}
      </button>

      <select
        className="topbar-lang-select"
        aria-label={t('topbar.switchLanguage')}
        title={t('topbar.switchLanguage')}
        value={currentLang}
        onChange={(e) => {
          const val = normalizeLang((e.target as HTMLSelectElement).value);
          if (val) void changeAppLanguage(val);
        }}
      >
        <option value="zh-CN">{t('topbar.langZh')}</option>
        <option value="en">{t('topbar.langEn')}</option>
      </select>
    </header>
  );
}
