import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useTranslation } from 'react-i18next';
import {
  buildAnimationGroups,
  clearTrackedAnimations,
  computeDisplayTimeMs,
  computeRulerTicks,
  formatMs,
  installAnimationAgent,
  releaseAnimationTargetObjects,
  replayAnimations,
  resolveAnimationTargetNodeId,
  scanAnimations,
  seekAnimations,
  setAllAnimationsPaused,
  setAnimationCapturing,
  setAnimationsPaused,
  setGlobalPlaybackRate,
  updateAnimationTiming,
} from '../lib/animationAgent';
import { WIPClient } from '../lib/rpc';
import {
  AnimationGroup,
  AnimationSnapshot,
  AnimationType,
  DebuggerPauseState,
  GroupedAnimation,
} from '../lib/types';
import { SplitResizer, useResizableWidth } from './SplitResizer';

interface AnimationsPanelProps {
  client: WIPClient;
  jsState: DebuggerPauseState;
  globalAnimationsPaused: boolean;
  onResumeGlobalFreeze: () => void;
  onInspectNode: (nodeId: number) => void;
  onStatusBadgeChange?: (badge: string | null) => void;
}

const SPEED_PRESETS = [0.1, 0.25, 0.5, 1, 2] as const;
const FRAME_MS = 1000 / 60;

const HIGHLIGHT_CONFIG = {
  showInfo: true,
  contentColor: { r: 111, g: 168, b: 220, a: 0.66 },
  paddingColor: { r: 147, g: 196, b: 125, a: 0.55 },
  borderColor: { r: 255, g: 229, b: 153, a: 0.66 },
  marginColor: { r: 246, g: 178, b: 107, a: 0.66 },
};

const TYPE_CLASS: Record<AnimationType, string> = {
  CSSAnimation: 'css',
  CSSTransition: 'transition',
  WebAnimation: 'waapi',
};

const DEFAULT_SNAPSHOT: AnimationSnapshot = {
  rate: 1,
  allPaused: false,
  capturing: true,
  now: 0,
  animations: [],
};

function computeGroupPlayhead(group: AnimationGroup): number {
  const refAnim =
    group.animations.find((a) => a.playState === 'running') || group.animations[0];
  if (!refAnim) return 0;
  const raw = refAnim.groupOffsetMs + computeDisplayTimeMs(refAnim);
  return Math.max(0, Math.min(group.durationMs, raw));
}

function formatKeyframeSummary(props: Record<string, string>): string {
  const entries = Object.entries(props);
  if (!entries.length) return '-';
  return entries.map(([k, v]) => `${k}: ${v}`).join('; ');
}

export function AnimationsPanel(props: AnimationsPanelProps) {
  const {
    client,
    jsState,
    globalAnimationsPaused,
    onResumeGlobalFreeze,
    onInspectNode,
    onStatusBadgeChange,
  } = props;
  const { t } = useTranslation();

  const [snapshot, setSnapshot] = useState<AnimationSnapshot>(DEFAULT_SNAPSHOT);
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [selectedAnimId, setSelectedAnimId] = useState<string | null>(null);
  const [playheadMs, setPlayheadMs] = useState(0);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [filter, setFilter] = useState('');
  const [customRate, setCustomRate] = useState('1');
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [timingDrag, setTimingDrag] = useState<{
    animId: string;
    mode: 'delay' | 'duration';
    startX: number;
    origDelay: number;
    origDuration: number;
    previewDelay: number;
    previewDuration: number;
    trackWidth: number;
    pointerId: number;
  } | null>(null);
  const [editDelay, setEditDelay] = useState('0');
  const [editDuration, setEditDuration] = useState('0');

  const panelRef = useRef<HTMLDivElement | null>(null);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const targetNodeCacheRef = useRef<Map<string, number>>(new Map());
  const hoverTimerRef = useRef<number | null>(null);
  const scanDebounceRef = useRef<number | null>(null);
  const seekInFlightRef = useRef(false);
  const pendingSeekRef = useRef<{ pairs: [string, number][]; ms: number } | null>(null);
  const scrubbingRef = useRef(false);
  const scrubPointerIdRef = useRef<number | null>(null);
  const snapshotRef = useRef<AnimationSnapshot>(DEFAULT_SNAPSHOT);
  snapshotRef.current = snapshot;
  const playheadRef = useRef(0);
  playheadRef.current = playheadMs;

  const sidebarPane = useResizableWidth('ios-h5-devtools:anim-sidebar-w', 240, 160, 440);

  const groups = useMemo(() => buildAnimationGroups(snapshot.animations), [snapshot.animations]);

  const selectedGroup = useMemo(() => {
    if (!groups.length) return null;
    return groups.find((g) => g.id === selectedGroupId) || groups[0];
  }, [groups, selectedGroupId]);

  const filteredAnimations = useMemo(() => {
    if (!selectedGroup) return [];
    const q = filter.trim().toLowerCase();
    if (!q) return selectedGroup.animations;
    return selectedGroup.animations.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.targetLabel.toLowerCase().includes(q) ||
        a.type.toLowerCase().includes(q) ||
        a.playState.toLowerCase().includes(q),
    );
  }, [selectedGroup, filter]);

  const selectedAnim = useMemo(() => {
    if (!selectedGroup) return null;
    return (
      selectedGroup.animations.find((a) => a.id === selectedAnimId) ||
      filteredAnimations[0] ||
      selectedGroup.animations[0] ||
      null
    );
  }, [selectedGroup, selectedAnimId, filteredAnimations]);

  const hasRunningInGroup = Boolean(
    selectedGroup?.animations.some((a) => a.playState === 'running'),
  );
  const groupPaused = Boolean(
    selectedGroup &&
      selectedGroup.animations.length > 0 &&
      selectedGroup.animations.every((a) => a.playState === 'paused'),
  );

  const applySnapshot = (next: AnimationSnapshot, syncPlayhead = false) => {
    setSnapshot(next);
    if (syncPlayhead || Math.abs(next.rate - snapshotRef.current.rate) > 0.001) {
      setCustomRate(String(next.rate));
    }
    if (syncPlayhead) {
      const nextGroups = buildAnimationGroups(next.animations);
      const grp = nextGroups.find((g) => g.id === selectedGroupId) || nextGroups[0] || null;
      if (grp) {
        setPlayheadMs(computeGroupPlayhead(grp));
      } else {
        setPlayheadMs(0);
      }
    }
  };

  useEffect(() => {
    if (!onStatusBadgeChange) return;
    if (snapshot.allPaused) {
      onStatusBadgeChange(t('animations.badgePaused'));
    } else if (Math.abs(snapshot.rate - 1) > 0.001) {
      onStatusBadgeChange(`${Math.round(snapshot.rate * 100)}%`);
    } else {
      onStatusBadgeChange(null);
    }
  }, [snapshot.allPaused, snapshot.rate, t, onStatusBadgeChange]);

  useEffect(() => {
    if (!selectedGroup && selectedGroupId) {
      setSelectedGroupId('');
    } else if (selectedGroup && selectedGroup.id !== selectedGroupId) {
      setSelectedGroupId(selectedGroup.id);
      setPlayheadMs(computeGroupPlayhead(selectedGroup));
    }
  }, [selectedGroup, selectedGroupId]);

  useEffect(() => {
    if (!selectedAnim) {
      setEditDelay('0');
      setEditDuration('0');
      return;
    }
    setEditDelay(String(Math.round(selectedAnim.delay)));
    setEditDuration(String(Math.round(selectedAnim.duration)));
  }, [selectedAnim?.id, selectedAnim?.delay, selectedAnim?.duration]);

  const refreshScan = async (syncPlayhead = false, force = false) => {
    if (!mountedRef.current || jsState === 'paused') return;
    try {
      const next = await scanAnimations(client, force);
      if (mountedRef.current) {
        applySnapshot(next, syncPlayhead);
        setErrMsg(null);
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrMsg(err instanceof Error ? err.message : String(err));
      }
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    targetNodeCacheRef.current.clear();
    setSnapshot(DEFAULT_SNAPSHOT);
    setSelectedGroupId('');
    setSelectedAnimId(null);
    setPlayheadMs(0);
    setErrMsg(null);

    const scheduleScan = () => {
      if (scanDebounceRef.current) window.clearTimeout(scanDebounceRef.current);
      scanDebounceRef.current = window.setTimeout(() => {
        if (!mountedRef.current) return;
        const visible = panelRef.current?.offsetParent !== null;
        if (visible || snapshotRef.current.capturing) {
          void refreshScan(false);
        }
      }, 80);
    };

    const offCreated = client.on('Animation.animationCreated', scheduleScan);
    const offEffect = client.on('Animation.effectChanged', scheduleScan);
    const offName = client.on('Animation.nameChanged', scheduleScan);
    const offDestroyed = client.on('Animation.animationDestroyed', scheduleScan);
    const offDocUpd = client.on('DOM.documentUpdated', () => {
      targetNodeCacheRef.current.clear();
      if (!mountedRef.current) return;
      void (async () => {
        try {
          const prevRate = snapshotRef.current.rate;
          const prevPaused = snapshotRef.current.allPaused;
          await installAnimationAgent(client);
          if (Math.abs(prevRate - 1) > 0.001) {
            await setGlobalPlaybackRate(client, prevRate);
          }
          if (prevPaused) {
            await setAllAnimationsPaused(client, true);
          }
          await refreshScan(true, true);
        } catch (err) {
          if (mountedRef.current) {
            setErrMsg(err instanceof Error ? err.message : String(err));
          }
        }
      })();
    });

    void (async () => {
      try {
        await client.ensureDomain('Runtime');
        await client.ensureDomain('Animation').catch(() => {});
        await installAnimationAgent(client);
        await refreshScan(true, true);
      } catch (err) {
        if (mountedRef.current) {
          setErrMsg(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      mountedRef.current = false;
      offCreated();
      offEffect();
      offName();
      offDestroyed();
      offDocUpd();
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
      if (scanDebounceRef.current) window.clearTimeout(scanDebounceRef.current);
      void releaseAnimationTargetObjects(client);
      void client.call('DOM.hideHighlight', {}).catch(() => {});
      void client.disableDomain('Animation').catch(() => {});
      onStatusBadgeChange?.(null);
    };
  }, [client]);

  useEffect(() => {
    if (
      !selectedGroup ||
      !hasRunningInGroup ||
      isScrubbing ||
      snapshot.allPaused ||
      globalAnimationsPaused ||
      jsState === 'paused'
    ) {
      return;
    }

    let rafId = 0;
    let lastTs = performance.now();
    const allInfinite = selectedGroup.animations.every((a) => a.isInfinite);

    const tick = (now: number) => {
      const dt = Math.max(0, Math.min(100, now - lastTs));
      lastTs = now;
      if (panelRef.current?.offsetParent !== null && !scrubbingRef.current) {
        setPlayheadMs((prev) => {
          const next = prev + dt * snapshotRef.current.rate;
          if (allInfinite && selectedGroup.durationMs > 0) {
            return next % selectedGroup.durationMs;
          }
          return Math.min(selectedGroup.durationMs, next);
        });
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [
    client,
    selectedGroup?.id,
    selectedGroup?.durationMs,
    hasRunningInGroup,
    isScrubbing,
    snapshot.allPaused,
    globalAnimationsPaused,
    jsState,
  ]);

  useEffect(() => {
    if (jsState === 'paused' || (!snapshot.capturing && !hasRunningInGroup)) {
      return;
    }

    const pollTimer = window.setInterval(() => {
      if (
        panelRef.current?.offsetParent === null ||
        scrubbingRef.current ||
        seekInFlightRef.current
      ) {
        return;
      }
      void scanAnimations(client, false)
        .then((next) => {
          if (!mountedRef.current || scrubbingRef.current) return;
          applySnapshot(next, false);
          if (selectedGroup) {
            const nextGrp = buildAnimationGroups(next.animations).find(
              (g) => g.id === selectedGroup.id,
            );
            if (nextGrp) {
              const actual = computeGroupPlayhead(nextGrp);
              if (Math.abs(actual - playheadRef.current) > 120) {
                setPlayheadMs(actual);
              }
            }
          }
        })
        .catch(() => {});
    }, 750);

    return () => {
      window.clearInterval(pollTimer);
    };
  }, [client, snapshot.capturing, hasRunningInGroup, selectedGroup?.id, jsState]);

  const withAgentAction = async (fn: () => Promise<AnimationSnapshot>, syncPlayhead = false) => {
    if (jsState === 'paused') return;
    setBusy(true);
    setErrMsg(null);
    try {
      const next = await fn();
      if (mountedRef.current) applySnapshot(next, syncPlayhead);
    } catch (err) {
      if (mountedRef.current) setErrMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const computeSeekPairs = (group: AnimationGroup, ms: number): [string, number][] => {
    const clamped = Math.max(0, Math.min(group.durationMs, ms));
    return group.animations.map((a) => [
      a.id,
      Math.round((clamped - a.groupOffsetMs) * 100) / 100,
    ]);
  };

  const flushSeekQueue = async () => {
    if (seekInFlightRef.current || !pendingSeekRef.current) return;
    seekInFlightRef.current = true;
    try {
      while (pendingSeekRef.current && mountedRef.current) {
        const next = pendingSeekRef.current;
        pendingSeekRef.current = null;
        try {
          const snap = await seekAnimations(client, next.pairs);
          if (mountedRef.current) applySnapshot(snap, false);
        } catch (err) {
          if (mountedRef.current) {
            setErrMsg(err instanceof Error ? err.message : String(err));
          }
          break;
        }
      }
    } finally {
      seekInFlightRef.current = false;
    }
  };

  const enqueueSeek = (group: AnimationGroup, targetMs: number) => {
    if (jsState === 'paused') return;
    const clamped = Math.max(0, Math.min(group.durationMs, targetMs));
    setPlayheadMs(clamped);
    pendingSeekRef.current = { pairs: computeSeekPairs(group, clamped), ms: clamped };
    void flushSeekQueue();
  };

  const stepPlayhead = (deltaMs: number) => {
    if (!selectedGroup) return;
    enqueueSeek(selectedGroup, playheadMs + deltaMs);
  };

  const toggleGroupPlayPause = () => {
    if (!selectedGroup) return;
    const ids = selectedGroup.animations.map((a) => a.id);
    if (groupPaused) {
      const atEnd =
        !selectedGroup.hasInfinite && playheadMs >= selectedGroup.durationMs - 1;
      if (atEnd) {
        const pairs = computeSeekPairs(selectedGroup, 0);
        setPlayheadMs(0);
        void withAgentAction(() => replayAnimations(client, pairs), false);
      } else {
        void withAgentAction(() => setAnimationsPaused(client, ids, false), false);
      }
    } else {
      void withAgentAction(() => setAnimationsPaused(client, ids, true), false);
    }
  };

  const replayGroup = () => {
    if (!selectedGroup) return;
    const pairs = computeSeekPairs(selectedGroup, 0);
    setPlayheadMs(0);
    void withAgentAction(() => replayAnimations(client, pairs), false);
  };

  const applyCustomRate = (raw: string) => {
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) {
      setCustomRate(String(snapshot.rate));
      return;
    }
    const clamped = Math.max(0.05, Math.min(4, Math.round(num * 100) / 100));
    void withAgentAction(() => setGlobalPlaybackRate(client, clamped), false);
  };

  const getOrResolveNodeId = async (animId: string): Promise<number | null> => {
    const cached = targetNodeCacheRef.current.get(animId);
    if (cached) return cached;
    const nid = await resolveAnimationTargetNodeId(client, animId);
    if (nid) {
      targetNodeCacheRef.current.set(animId, nid);
    }
    return nid;
  };

  const highlightTarget = (animId: string) => {
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      void getOrResolveNodeId(animId)
        .then((nodeId) => {
          if (!nodeId || !mountedRef.current) return;
          return client.call('DOM.highlightNode', {
            nodeId,
            highlightConfig: HIGHLIGHT_CONFIG,
          });
        })
        .catch(() => {});
    }, 60);
  };

  const clearTargetHighlight = () => {
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    void client.call('DOM.hideHighlight', {}).catch(() => {});
  };

  const inspectTarget = (animId: string) => {
    void getOrResolveNodeId(animId)
      .then((nodeId) => {
        if (nodeId && mountedRef.current) {
          onInspectNode(nodeId);
        }
      })
      .catch((err) => {
        if (mountedRef.current) setErrMsg(err instanceof Error ? err.message : String(err));
      });
  };

  const commitInlineTiming = () => {
    if (!selectedAnim) return;
    const d = Number(editDelay);
    const u = Number(editDuration);
    if (!Number.isFinite(d) || !Number.isFinite(u)) return;
    const nextDelay = Math.max(0, Math.round(d));
    const nextDur = Math.max(0, Math.round(u));
    if (
      nextDelay === Math.round(selectedAnim.delay) &&
      nextDur === Math.round(selectedAnim.duration)
    ) {
      return;
    }
    void withAgentAction(
      () => updateAnimationTiming(client, selectedAnim.id, nextDelay, nextDur),
      false,
    );
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (panelRef.current?.offsetParent === null) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (!selectedGroup || jsState === 'paused') return;
      if (e.code === 'Space') {
        e.preventDefault();
        toggleGroupPlayPause();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepPlayhead(e.shiftKey ? -100 : -FRAME_MS);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepPlayhead(e.shiftKey ? 100 : FRAME_MS);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const clientXToGroupMs = (clientX: number, group: AnimationGroup): number => {
    const el = timelineRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * group.durationMs;
  };

  const onTimelinePointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || !selectedGroup || jsState === 'paused') return;
    e.preventDefault();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture error
    }
    scrubPointerIdRef.current = e.pointerId;
    scrubbingRef.current = true;
    setIsScrubbing(true);
    enqueueSeek(selectedGroup, clientXToGroupMs(e.clientX, selectedGroup));
  };

  const onTimelinePointerMove = (e: PointerEvent) => {
    if (!scrubbingRef.current || !selectedGroup) return;
    enqueueSeek(selectedGroup, clientXToGroupMs(e.clientX, selectedGroup));
  };

  const onTimelinePointerUp = (e: PointerEvent) => {
    if (!scrubbingRef.current) return;
    scrubbingRef.current = false;
    setIsScrubbing(false);
    if (scrubPointerIdRef.current !== null) {
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(scrubPointerIdRef.current);
      } catch {
        // Ignore
      }
      scrubPointerIdRef.current = null;
    }
    if (selectedGroup) {
      enqueueSeek(selectedGroup, clientXToGroupMs(e.clientX, selectedGroup));
    }
  };

  const startBarDrag = (
    e: PointerEvent,
    anim: GroupedAnimation,
    mode: 'delay' | 'duration',
  ) => {
    if (e.button !== 0 || jsState === 'paused') return;
    e.stopPropagation();
    e.preventDefault();
    setSelectedAnimId(anim.id);
    const trackWidth = timelineRef.current?.getBoundingClientRect().width || 300;
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    setTimingDrag({
      animId: anim.id,
      mode,
      startX: e.clientX,
      origDelay: anim.delay,
      origDuration: anim.duration,
      previewDelay: anim.delay,
      previewDuration: anim.duration,
      trackWidth,
      pointerId: e.pointerId,
    });
  };

  const moveBarDrag = (e: PointerEvent) => {
    if (!timingDrag || !selectedGroup) return;
    e.stopPropagation();
    const dx = e.clientX - timingDrag.startX;
    const deltaMs = (dx / Math.max(1, timingDrag.trackWidth)) * selectedGroup.durationMs;
    if (timingDrag.mode === 'delay') {
      const nextDelay = Math.max(0, Math.round(timingDrag.origDelay + deltaMs));
      setTimingDrag({ ...timingDrag, previewDelay: nextDelay });
    } else {
      const nextDur = Math.max(10, Math.round(timingDrag.origDuration + deltaMs));
      setTimingDrag({ ...timingDrag, previewDuration: nextDur });
    }
  };

  const endBarDrag = (e: PointerEvent) => {
    if (!timingDrag) return;
    e.stopPropagation();
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(timingDrag.pointerId);
    } catch {
      // Ignore
    }
    const { animId, origDelay, origDuration, previewDelay, previewDuration } = timingDrag;
    setTimingDrag(null);
    if (
      Math.round(previewDelay) !== Math.round(origDelay) ||
      Math.round(previewDuration) !== Math.round(origDuration)
    ) {
      void withAgentAction(
        () => updateAnimationTiming(client, animId, previewDelay, previewDuration),
        false,
      );
    }
  };

  const rulerTicks = useMemo(
    () => (selectedGroup ? computeRulerTicks(selectedGroup.durationMs) : []),
    [selectedGroup?.durationMs],
  );

  const playheadPct = selectedGroup
    ? Math.max(0, Math.min(100, (playheadMs / Math.max(1, selectedGroup.durationMs)) * 100))
    : 0;

  return (
    <div className="anim-panel" ref={panelRef}>
      <div className="subbar">
        <button
          className={`btn btn-sm ${snapshot.allPaused ? 'btn-warn' : ''}`}
          disabled={jsState === 'paused' || busy || snapshot.animations.length === 0}
          onClick={() =>
            void withAgentAction(
              () => setAllAnimationsPaused(client, !snapshot.allPaused),
              false,
            )
          }
          title={t('animations.pauseAllTitle')}
        >
          {snapshot.allPaused ? t('animations.resumeAll') : t('animations.pauseAll')}
        </button>

        <button
          className={`btn btn-sm ${snapshot.capturing ? 'btn-accent' : ''}`}
          disabled={jsState === 'paused' || busy}
          onClick={() =>
            void withAgentAction(
              () => setAnimationCapturing(client, !snapshot.capturing),
              false,
            )
          }
          title={t('animations.captureTitle')}
        >
          {snapshot.capturing ? t('animations.capturingOn') : t('animations.capturingOff')}
        </button>

        <button
          className="btn btn-sm"
          disabled={jsState === 'paused' || busy}
          onClick={() => void refreshScan(true, true)}
          title={t('animations.rescanTitle')}
        >
          {t('animations.rescan')}
        </button>

        <button
          className="btn btn-sm"
          disabled={jsState === 'paused' || busy || snapshot.animations.length === 0}
          onClick={() => void withAgentAction(() => clearTrackedAnimations(client), true)}
          title={t('animations.clearTitle')}
        >
          {t('animations.clear')}
        </button>

        <span className="topbar-sep" />

        <div className="anim-speed-group" role="group" aria-label={t('animations.speedLabel')}>
          <span className="anim-speed-label">{t('animations.speedLabel')}</span>
          {SPEED_PRESETS.map((rateVal) => {
            const active = Math.abs(snapshot.rate - rateVal) < 0.005;
            return (
              <button
                key={rateVal}
                className={`btn btn-sm ${active ? 'btn-accent' : ''}`}
                disabled={jsState === 'paused' || busy}
                onClick={() =>
                  void withAgentAction(() => setGlobalPlaybackRate(client, rateVal), false)
                }
              >
                {Math.round(rateVal * 100)}%
              </button>
            );
          })}
          <input
            className="input-sm anim-rate-input"
            type="number"
            min="0.05"
            max="4"
            step="0.05"
            aria-label={t('animations.customRateAria')}
            title={t('animations.customRateTitle')}
            value={customRate}
            disabled={jsState === 'paused' || busy}
            onInput={(e) => setCustomRate((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') applyCustomRate((e.target as HTMLInputElement).value);
            }}
            onBlur={(e) => applyCustomRate((e.target as HTMLInputElement).value)}
          />
          <span className="anim-rate-suffix">×</span>
        </div>

        <span className="topbar-spacer" />

        <input
          className="input-sm"
          style={{ width: 190 }}
          placeholder={t('animations.filterPlaceholder')}
          value={filter}
          onInput={(e) => setFilter((e.target as HTMLInputElement).value)}
        />
      </div>

      {jsState === 'paused' && (
        <div className="banner">{t('animations.jsPausedBanner')}</div>
      )}

      {globalAnimationsPaused && (
        <div className="banner">
          <span>{t('animations.globalFreezeBanner')}</span>
          <button className="btn btn-sm btn-warn" onClick={onResumeGlobalFreeze}>
            {t('animations.resumeGlobalFreeze')}
          </button>
        </div>
      )}

      {errMsg && (
        <div className="banner banner-err">
          <span>{errMsg}</span>
          <button className="btn btn-sm" onClick={() => setErrMsg(null)}>
            ✕
          </button>
        </div>
      )}

      {groups.length > 0 && (
        <div className="anim-groups-strip" role="listbox" aria-label={t('animations.groupsAria')}>
          {groups.map((grp) => {
            const active = selectedGroup?.id === grp.id;
            const previewTracks = grp.animations.slice(0, 5);
            return (
              <button
                key={grp.id}
                type="button"
                role="option"
                aria-selected={active}
                className={`anim-group-card ${active ? 'selected' : ''}`}
                onClick={() => {
                  setSelectedGroupId(grp.id);
                  setSelectedAnimId(grp.animations[0]?.id || null);
                  setPlayheadMs(computeGroupPlayhead(grp));
                }}
              >
                <div className="anim-group-mini">
                  {previewTracks.map((tr) => {
                    const leftPct = Math.min(
                      96,
                      ((tr.groupOffsetMs + tr.delay) / Math.max(1, grp.durationMs)) * 100,
                    );
                    const spanMs = tr.isInfinite
                      ? Math.max(tr.cycleMs, 100)
                      : tr.duration * (typeof tr.iterations === 'number' ? tr.iterations : 1);
                    const widthPct = Math.max(
                      4,
                      Math.min(100 - leftPct, (spanMs / Math.max(1, grp.durationMs)) * 100),
                    );
                    return (
                      <div key={tr.id} className="anim-group-mini-row">
                        <span
                          className={`anim-mini-bar anim-type-${TYPE_CLASS[tr.type]}`}
                          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        />
                      </div>
                    );
                  })}
                </div>
                <div className="anim-group-meta">
                  <span className="anim-group-name" title={grp.label}>
                    {grp.label}
                  </span>
                  <span className="anim-group-dur">
                    {grp.animations.length} · {formatMs(grp.durationMs)}
                    {grp.hasInfinite ? ' ∞' : ''}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {!selectedGroup ? (
        <div className="empty-state">
          <div>
            <strong>{t('animations.emptyTitle')}</strong>
          </div>
          <div style={{ marginTop: 6 }}>{t('animations.emptyHint')}</div>
          <div style={{ marginTop: 10 }}>
            <button
              className="btn btn-accent"
              disabled={jsState === 'paused' || busy}
              onClick={() => void refreshScan(true, true)}
            >
              {t('animations.rescan')}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="subbar anim-scrub-bar">
            <button
              className="btn btn-sm"
              disabled={jsState === 'paused' || busy}
              onClick={replayGroup}
              title={t('animations.replayTitle')}
            >
              {t('animations.replay')}
            </button>
            <button
              className={`btn btn-sm ${groupPaused ? 'btn-ok' : 'btn-warn'}`}
              disabled={jsState === 'paused' || busy}
              onClick={toggleGroupPlayPause}
              title={t('animations.playPauseGroupTitle')}
            >
              {groupPaused ? t('animations.playGroup') : t('animations.pauseGroup')}
            </button>
            <button
              className="btn btn-sm"
              disabled={jsState === 'paused'}
              onClick={() => enqueueSeek(selectedGroup, 0)}
              title={t('animations.jumpStartTitle')}
            >
              ⏮ 0ms
            </button>
            <button
              className="btn btn-sm"
              disabled={jsState === 'paused'}
              onClick={(e) => stepPlayhead(e.shiftKey ? -100 : -FRAME_MS)}
              title={t('animations.stepBackTitle')}
            >
              {t('animations.stepBack')}
            </button>
            <button
              className="btn btn-sm"
              disabled={jsState === 'paused'}
              onClick={(e) => stepPlayhead(e.shiftKey ? 100 : FRAME_MS)}
              title={t('animations.stepForwardTitle')}
            >
              {t('animations.stepForward')}
            </button>

            <input
              className="anim-range-scrubber"
              type="range"
              min={0}
              max={selectedGroup.durationMs}
              step={1}
              value={Math.round(playheadMs)}
              disabled={jsState === 'paused'}
              aria-label={t('animations.scrubberAria')}
              onPointerDown={() => {
                scrubbingRef.current = true;
                setIsScrubbing(true);
              }}
              onPointerUp={() => {
                scrubbingRef.current = false;
                setIsScrubbing(false);
              }}
              onPointerCancel={() => {
                scrubbingRef.current = false;
                setIsScrubbing(false);
              }}
              onInput={(e) => {
                const val = Number((e.target as HTMLInputElement).value);
                enqueueSeek(selectedGroup, val);
              }}
            />

            <span className="anim-time-readout">
              {formatMs(playheadMs)} / {formatMs(selectedGroup.durationMs)}
              {selectedGroup.hasInfinite ? ' ∞' : ''}
            </span>
            {Math.abs(snapshot.rate - 1) > 0.005 && (
              <span className="tab-badge">{Math.round(snapshot.rate * 100)}%</span>
            )}
          </div>

          <div className="split-h anim-timeline-split" ref={splitRef}>
            <div
              className="anim-sidebar"
              style={{ width: `${sidebarPane.width}px` }}
              onMouseLeave={clearTargetHighlight}
            >
              <div className="anim-ruler-spacer">
                <span>{t('animations.tracksHeading', { count: filteredAnimations.length })}</span>
              </div>
              {filteredAnimations.map((anim) => {
                const isSelected = selectedAnim?.id === anim.id;
                const isPaused = anim.playState === 'paused';
                return (
                  <div
                    key={anim.id}
                    className={`anim-track-meta ${isSelected ? 'selected' : ''}`}
                    onClick={() => setSelectedAnimId(anim.id)}
                    onMouseEnter={() => {
                      if (anim.targetConnected) highlightTarget(anim.id);
                    }}
                  >
                    <div className="anim-track-top">
                      <span className={`anim-type-dot anim-type-${TYPE_CLASS[anim.type]}`} />
                      <span className="anim-track-name" title={anim.name}>
                        {anim.name}
                      </span>
                      <span className="anim-type-tag">
                        {anim.type === 'CSSAnimation'
                          ? 'CSS'
                          : anim.type === 'CSSTransition'
                            ? 'Trans'
                            : 'WAAPI'}
                      </span>
                      <button
                        className="btn btn-sm anim-row-toggle"
                        disabled={jsState === 'paused' || busy}
                        title={isPaused ? t('animations.playTrack') : t('animations.pauseTrack')}
                        onClick={(e) => {
                          e.stopPropagation();
                          void withAgentAction(
                            () => setAnimationsPaused(client, [anim.id], !isPaused),
                            false,
                          );
                        }}
                      >
                        {isPaused ? '▶' : '⏸'}
                      </button>
                    </div>
                    <div className="anim-track-sub">
                      <button
                        type="button"
                        className="anim-target-link"
                        disabled={!anim.targetConnected}
                        title={
                          anim.targetConnected
                            ? t('animations.inspectNodeTitle', { target: anim.targetLabel })
                            : t('animations.detachedTarget')
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          inspectTarget(anim.id);
                        }}
                      >
                        {anim.targetLabel} ↗
                      </button>
                      {!anim.targetConnected && (
                        <span className="anim-detached-badge">{t('animations.detached')}</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <SplitResizer
              side="left"
              size={sidebarPane.width}
              min={160}
              max={440}
              containerRef={splitRef}
              minSiblingWidth={260}
              onChange={sidebarPane.setWidth}
              onCommit={sidebarPane.commitWidth}
              onReset={sidebarPane.resetWidth}
              ariaLabel={t('animations.sidebarResizerAria')}
            />

            <div className="anim-timeline-pane" ref={timelineRef}>
              <div
                className="anim-ruler"
                onPointerDown={onTimelinePointerDown}
                onPointerMove={onTimelinePointerMove}
                onPointerUp={onTimelinePointerUp}
                onPointerCancel={onTimelinePointerUp}
                title={t('animations.rulerScrubTitle')}
              >
                {rulerTicks.map((tick) => {
                  const pct = (tick / Math.max(1, selectedGroup.durationMs)) * 100;
                  return (
                    <div
                      key={tick}
                      className="anim-ruler-tick"
                      style={{ left: `${pct}%` }}
                    >
                      <span>{formatMs(tick)}</span>
                    </div>
                  );
                })}
              </div>

              <div className="anim-tracks-canvas">
                {rulerTicks.map((tick) => (
                  <div
                    key={`grid-${tick}`}
                    className="anim-grid-line"
                    style={{ left: `${(tick / Math.max(1, selectedGroup.durationMs)) * 100}%` }}
                  />
                ))}

                <div
                  className="anim-playhead"
                  style={{ left: `${playheadPct}%` }}
                  onPointerDown={onTimelinePointerDown}
                  onPointerMove={onTimelinePointerMove}
                  onPointerUp={onTimelinePointerUp}
                  onPointerCancel={onTimelinePointerUp}
                >
                  <div className="anim-playhead-handle" />
                </div>

                {filteredAnimations.map((anim) => {
                  const isSelected = selectedAnim?.id === anim.id;
                  const effDelay =
                    timingDrag?.animId === anim.id ? timingDrag.previewDelay : anim.delay;
                  const effDur =
                    timingDrag?.animId === anim.id ? timingDrag.previewDuration : anim.duration;
                  const groupDur = Math.max(1, selectedGroup.durationMs);

                  const offsetPct = (anim.groupOffsetMs / groupDur) * 100;
                  const delayPct = (Math.max(0, effDelay) / groupDur) * 100;
                  const activeLeftPct = ((anim.groupOffsetMs + Math.max(0, effDelay)) / groupDur) * 100;

                  const cycle =
                    anim.direction === 'alternate' || anim.direction === 'alternate-reverse'
                      ? effDur * 2
                      : effDur;
                  const activeSpanMs = anim.isInfinite
                    ? Math.max(cycle, 20)
                    : Math.max(0, effDur) *
                      (typeof anim.iterations === 'number' ? anim.iterations : 1);
                  const activeWidthPct = Math.max(
                    1.2,
                    Math.min(100 - activeLeftPct, (activeSpanMs / groupDur) * 100),
                  );
                  const endDelayPct =
                    anim.endDelay > 0
                      ? Math.min(100 - activeLeftPct - activeWidthPct, (anim.endDelay / groupDur) * 100)
                      : 0;

                  const finiteIters =
                    !anim.isInfinite && typeof anim.iterations === 'number' && anim.iterations > 1
                      ? Math.min(20, Math.floor(anim.iterations))
                      : 1;

                  return (
                    <div
                      key={anim.id}
                      className={`anim-track-row ${isSelected ? 'selected' : ''}`}
                      onClick={() => setSelectedAnimId(anim.id)}
                      onPointerDown={onTimelinePointerDown}
                      onPointerMove={onTimelinePointerMove}
                      onPointerUp={onTimelinePointerUp}
                      onPointerCancel={onTimelinePointerUp}
                    >
                      {effDelay > 0 && (
                        <div
                          className="anim-delay-bar"
                          style={{ left: `${offsetPct}%`, width: `${delayPct}%` }}
                          title={`delay: ${Math.round(effDelay)} ms`}
                        />
                      )}

                      <div
                        className={`anim-active-bar anim-type-${TYPE_CLASS[anim.type]} ${
                          anim.playState === 'paused' ? 'paused' : ''
                        } ${anim.isInfinite ? 'infinite' : ''}`}
                        style={{ left: `${activeLeftPct}%`, width: `${activeWidthPct}%` }}
                        onPointerDown={(e) => startBarDrag(e, anim, 'delay')}
                        onPointerMove={moveBarDrag}
                        onPointerUp={endBarDrag}
                        onPointerCancel={endBarDrag}
                        title={t('animations.barDragTitle', {
                          name: anim.name,
                          delay: Math.round(effDelay),
                          duration: Math.round(effDur),
                        })}
                      >
                        {finiteIters > 1 &&
                          Array.from({ length: finiteIters - 1 }).map((_, idx) => (
                            <span
                              key={idx}
                              className="anim-iter-sep"
                              style={{ left: `${((idx + 1) / finiteIters) * 100}%` }}
                            />
                          ))}

                        {anim.keyframes.map((kf, idx) => (
                          <span
                            key={idx}
                            className="anim-kf-diamond"
                            style={{ left: `${Math.max(0, Math.min(100, kf.offset * 100))}%` }}
                            title={`${Math.round(kf.offset * 100)}% (${kf.easing}): ${formatKeyframeSummary(kf.props)}`}
                          />
                        ))}

                        {anim.isInfinite && <span className="anim-inf-badge">∞</span>}

                        <span
                          className="anim-resize-handle"
                          onPointerDown={(e) => startBarDrag(e, anim, 'duration')}
                          onPointerMove={moveBarDrag}
                          onPointerUp={endBarDrag}
                          onPointerCancel={endBarDrag}
                          title={t('animations.resizeDurationTitle')}
                        />
                      </div>

                      {endDelayPct > 0 && (
                        <div
                          className="anim-delay-bar end"
                          style={{
                            left: `${activeLeftPct + activeWidthPct}%`,
                            width: `${endDelayPct}%`,
                          }}
                          title={`endDelay: ${Math.round(anim.endDelay)} ms`}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {selectedAnim && (
            <div className="anim-details-bar">
              <div className="anim-details-meta">
                <span className={`anim-type-dot anim-type-${TYPE_CLASS[selectedAnim.type]}`} />
                <strong>{selectedAnim.name}</strong>
                <span className="tab-badge">{selectedAnim.type}</span>
                <span className="tab-badge">{selectedAnim.playState}</span>
                <span>
                  {t('animations.detailRate')}: <code>{selectedAnim.playbackRate}×</code>
                </span>
                <span>
                  {t('animations.detailIterations')}:{' '}
                  <code>{selectedAnim.isInfinite ? '∞' : selectedAnim.iterations}</code>
                </span>
                <span>
                  {t('animations.detailDirection')}: <code>{selectedAnim.direction}</code>
                </span>
                <span>
                  {t('animations.detailEasing')}: <code>{selectedAnim.easing}</code>
                </span>
                <span>
                  {t('animations.detailFill')}: <code>{selectedAnim.fill}</code>
                </span>
                {selectedAnim.progress !== null && (
                  <span>
                    {t('animations.detailProgress')}:{' '}
                    <code>{Math.round(selectedAnim.progress * 100)}%</code>
                  </span>
                )}

                <label className="anim-timing-field">
                  <span>{t('animations.detailDelay')}</span>
                  <input
                    className="input-sm"
                    type="number"
                    min={0}
                    step={10}
                    value={editDelay}
                    disabled={jsState === 'paused' || busy}
                    onInput={(e) => setEditDelay((e.target as HTMLInputElement).value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitInlineTiming();
                    }}
                    onBlur={commitInlineTiming}
                  />
                  <span>ms</span>
                </label>

                <label className="anim-timing-field">
                  <span>{t('animations.detailDuration')}</span>
                  <input
                    className="input-sm"
                    type="number"
                    min={0}
                    step={10}
                    value={editDuration}
                    disabled={jsState === 'paused' || busy}
                    onInput={(e) => setEditDuration((e.target as HTMLInputElement).value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitInlineTiming();
                    }}
                    onBlur={commitInlineTiming}
                  />
                  <span>ms</span>
                </label>
              </div>

              {selectedAnim.keyframes.length > 0 && (
                <div className="anim-kf-strip">
                  {selectedAnim.keyframes.map((kf, idx) => (
                    <span
                      key={idx}
                      className="anim-kf-chip"
                      title={`${Math.round(kf.offset * 100)}% · ${kf.easing}\n${formatKeyframeSummary(kf.props)}`}
                    >
                      <b>{Math.round(kf.offset * 100)}%</b>{' '}
                      <span>{formatKeyframeSummary(kf.props)}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
