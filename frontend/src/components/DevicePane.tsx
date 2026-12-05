import { useEffect, useRef, useState } from 'preact/hooks';
import { useTranslation } from 'react-i18next';
import { WIPClient } from '../lib/rpc';

interface BaguetteDevice {
  id: string;
  name: string;
  platform?: string;
  state?: string;
  abilities?: string[];
}

interface BaguetteStatus {
  reachable: boolean;
  origin: string;
  devices: BaguetteDevice[];
  error?: string;
}

interface DevicePaneProps {
  activeUdid: string;
  width?: number;
  client?: WIPClient | null;
  connected?: boolean;
  jsPaused?: boolean;
  activeUrl?: string;
  onReloadTargets?: () => void;
  onClose: () => void;
}

interface QueryParamRow {
  id: number;
  key: string;
  value: string;
}

function parseQueryParams(rawUrl: string, nextId: () => number): QueryParamRow[] {
  try {
    const u = new URL(rawUrl.trim());
    const rows: QueryParamRow[] = [];
    u.searchParams.forEach((value, key) => {
      rows.push({ id: nextId(), key, value });
    });
    return rows;
  } catch {
    return [];
  }
}

function applyQueryParams(rawUrl: string, rows: QueryParamRow[]): string {
  try {
    const u = new URL(rawUrl.trim());
    const nextParams = new URLSearchParams();
    for (const row of rows) {
      const k = row.key.trim();
      if (!k) continue;
      nextParams.append(k, row.value);
    }
    const qs = nextParams.toString();
    u.search = qs ? `?${qs}` : '';
    return u.toString();
  } catch {
    return rawUrl;
  }
}

const DRAG_THRESHOLD_PX = 8;
const MOVE_FLUSH_MS = 16;
const WHEEL_IDLE_MS = 120;
const PINCH_SPREAD_PT = 80;
const BOTTOM_EDGE_NORM = 0.93;
const TOP_EDGE_NORM = 0.07;
const DEFAULT_SCREEN_SIZE = { width: 393, height: 852 };

type Point = { x: number; y: number };
type EdgeZone = 'bottom' | 'top';

function classifyEdge(yNorm: number): EdgeZone | null {
  if (yNorm >= BOTTOM_EDGE_NORM) return 'bottom';
  if (yNorm <= TOP_EDGE_NORM) return 'top';
  return null;
}

type PointerGestureState =
  | {
      mode: 'pending';
      pointerId: number;
      startClientX: number;
      startClientY: number;
      startPt: Point;
    }
  | {
      mode: 'drag-stream';
      pointerId: number;
      lastMoveMs: number;
      lastPt: Point;
    }
  | {
      mode: 'edge-stream';
      pointerId: number;
      edge: EdgeZone;
      lastPt: Point;
    };

type WheelGestureState =
  | { kind: 'pan'; pt: Point; idleTimer: number | null }
  | {
      kind: 'pinch';
      centre: Point;
      f1: Point;
      f2: Point;
      scale: number;
      idleTimer: number | null;
    };

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function roundPt(v: number): number {
  return Math.round(v * 10) / 10;
}

function clientToPointOnRect(
  clientX: number,
  clientY: number,
  rect: DOMRect,
  size: { width: number; height: number },
): Point {
  const xNorm = rect.width ? clamp((clientX - rect.left) / rect.width, 0, 1) : 0;
  const yNorm = rect.height ? clamp((clientY - rect.top) / rect.height, 0, 1) : 0;
  return {
    x: roundPt(xNorm * size.width),
    y: roundPt(yNorm * size.height),
  };
}

export function DevicePane({
  activeUdid,
  width,
  client,
  connected,
  jsPaused,
  activeUrl,
  onReloadTargets,
  onClose,
}: DevicePaneProps) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<BaguetteStatus | null>(null);
  const [baguetteId, setBaguetteId] = useState<string>('');
  const [fps, setFps] = useState<number>(0);
  const [screenSize, setScreenSize] = useState<{ width: number; height: number } | null>(null);
  const [showUrlEditor, setShowUrlEditor] = useState(false);
  const [urlText, setUrlText] = useState('');
  const [queryRows, setQueryRows] = useState<QueryParamRow[]>([]);
  const [navBusy, setNavBusy] = useState(false);
  const [navError, setNavError] = useState<string | null>(null);
  const paramSeqRef = useRef(1);
  const reloadTargetsTimerRef = useRef<number | null>(null);
  const screenSizeRef = useRef<{ width: number; height: number } | null>(null);
  screenSizeRef.current = screenSize;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const pointerStateRef = useRef<PointerGestureState | null>(null);
  const finishWheelRef = useRef<(() => void) | null>(null);
  const gestureTimersRef = useRef<number[]>([]);
  const activeSyntheticEdgeRef = useRef<{ edge: EdgeZone; pt: Point } | null>(null);

  const nextParamId = () => paramSeqRef.current++;

  useEffect(() => {
    return () => {
      if (reloadTargetsTimerRef.current !== null) {
        window.clearTimeout(reloadTargetsTimerRef.current);
      }
    };
  }, []);

  const scheduleTargetsRefresh = (delayMs: number) => {
    if (!onReloadTargets) return;
    if (reloadTargetsTimerRef.current !== null) {
      window.clearTimeout(reloadTargetsTimerRef.current);
    }
    reloadTargetsTimerRef.current = window.setTimeout(() => {
      reloadTargetsTimerRef.current = null;
      onReloadTargets();
    }, delayMs);
  };

  const syncLiveUrl = async () => {
    setNavError(null);
    let href = activeUrl || '';
    if (client && connected && !jsPaused) {
      try {
        await client.ensureDomain('Runtime');
        const res = await client.call<{ result?: { value?: unknown } }>('Runtime.evaluate', {
          expression: 'location.href',
          returnByValue: true,
        });
        if (typeof res.result?.value === 'string' && res.result.value) {
          href = res.result.value;
        }
      } catch {
        // Keep activeUrl fallback if Runtime.evaluate is unavailable
      }
    }
    setUrlText(href);
    setQueryRows(parseQueryParams(href, nextParamId));
  };

  useEffect(() => {
    if (showUrlEditor) {
      void syncLiveUrl();
    }
  }, [showUrlEditor, activeUrl, client, connected]);

  const resumeIfPaused = async () => {
    if (jsPaused && client) {
      await client.call('Debugger.resume', {}).catch(() => {});
    }
  };

  const triggerReloadPage = async () => {
    if (!client || !connected || navBusy) return;
    setNavBusy(true);
    setNavError(null);
    try {
      await resumeIfPaused();
      try {
        await client.call('Page.reload', { ignoreCache: false });
      } catch {
        await client.ensureDomain('Runtime');
        await client.call('Runtime.evaluate', {
          expression: '(() => { setTimeout(() => location.reload(), 0); return true; })()',
          returnByValue: true,
          userGesture: true,
        });
      }
      scheduleTargetsRefresh(900);
    } catch (err) {
      setNavError(err instanceof Error ? err.message : String(err));
    } finally {
      setNavBusy(false);
    }
  };

  const triggerNavigateUrl = async (rawInput?: string) => {
    if (!client || !connected || navBusy) return;
    const target = (rawInput ?? urlText).trim();
    try {
      new URL(target);
    } catch {
      setNavError(t('device.invalidUrl'));
      return;
    }
    setNavBusy(true);
    setNavError(null);
    try {
      await resumeIfPaused();
      await client.ensureDomain('Runtime');
      await client.call('Runtime.evaluate', {
        expression: `(() => { const u = ${JSON.stringify(target)}; setTimeout(() => { if (location.href === u) location.reload(); else location.href = u; }, 0); return u; })()`,
        returnByValue: true,
        userGesture: true,
      });
      scheduleTargetsRefresh(1000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('Inspected target navigated or closed')) {
        setNavError(msg);
        return;
      }
      scheduleTargetsRefresh(1000);
    } finally {
      setNavBusy(false);
    }
  };

  const updateQueryRows = (nextRows: QueryParamRow[]) => {
    setQueryRows(nextRows);
    setUrlText((prev) => applyQueryParams(prev, nextRows));
  };

  const onUrlTextareaInput = (v: string) => {
    setUrlText(v);
    setNavError(null);
    try {
      new URL(v.trim());
      setQueryRows(parseQueryParams(v, nextParamId));
    } catch {
      // Wait until typed URL is valid before overwriting query rows
    }
  };

  const onParamKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void triggerNavigateUrl();
    } else if (e.key === 'Escape') {
      setShowUrlEditor(false);
    }
  };

  const getScreenSize = () => screenSizeRef.current || DEFAULT_SCREEN_SIZE;

  const sendGesture = (payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  };

  const sendTouch1 = (
    phase: 'down' | 'move' | 'up',
    pt: Point,
    size: { width: number; height: number },
    edge?: EdgeZone,
  ) => {
    sendGesture({
      type: `touch1-${phase}`,
      x: roundPt(pt.x),
      y: roundPt(pt.y),
      width: size.width,
      height: size.height,
      ...(edge ? { edge } : {}),
    });
  };

  const clearGestureTimers = () => {
    for (const id of gestureTimersRef.current) {
      window.clearTimeout(id);
    }
    gestureTimersRef.current = [];
    const cur = activeSyntheticEdgeRef.current;
    if (cur) {
      activeSyntheticEdgeRef.current = null;
      sendTouch1('up', cur.pt, getScreenSize(), cur.edge);
    }
  };

  const sendTouch2 = (
    phase: 'down' | 'move' | 'up',
    f1: Point,
    f2: Point,
    size: { width: number; height: number },
  ) => {
    sendGesture({
      type: `touch2-${phase}`,
      x1: roundPt(f1.x),
      y1: roundPt(f1.y),
      x2: roundPt(f2.x),
      y2: roundPt(f2.y),
      width: size.width,
      height: size.height,
    });
  };

  const probeBaguette = async () => {
    try {
      const res = await fetch('/api/baguette/status');
      const data = (await res.json()) as BaguetteStatus;
      setStatus(data);
      const readyDevices = (data.devices || []).filter(
        (d) => d.state === 'ready' && (!d.abilities || d.abilities.includes('screen')),
      );
      const match =
        readyDevices.find((d) => d.id === activeUdid) ||
        readyDevices.find((d) => d.platform === 'ios') ||
        readyDevices[0];
      if (match) {
        setBaguetteId((prev) => (prev && readyDevices.some((d) => d.id === prev) ? prev : match.id));
      } else {
        setBaguetteId('');
      }
    } catch (err) {
      setStatus({
        reachable: false,
        origin: 'http://127.0.0.1:8421',
        devices: [],
        error: String(err),
      });
    }
  };

  useEffect(() => {
    void probeBaguette();
  }, [activeUdid]);

  useEffect(() => {
    if (!baguetteId) return;
    let disposed = false;
    let decoding = false;
    let nextBytes: ArrayBuffer | null = null;
    let pendingBmp: ImageBitmap | null = null;
    let rafId = 0;
    let frameCount = 0;

    fetch(`/baguette-proxy/devices/${encodeURIComponent(baguetteId)}/definition.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((def) => {
        if (!disposed && def?.screen) {
          const sz = def.screen.points || def.screen.rect;
          if (sz?.width && sz?.height) {
            setScreenSize({ width: sz.width, height: sz.height });
          }
        }
      })
      .catch(() => {});

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${location.host}/baguette-proxy/devices/${encodeURIComponent(baguetteId)}/stream?format=mjpeg&version=v2`;
    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;

    const decode = (bytes: ArrayBuffer) => {
      decoding = true;
      createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }))
        .then((bmp) => {
          if (disposed) {
            bmp.close();
            return;
          }
          if (pendingBmp) pendingBmp.close();
          pendingBmp = bmp;
        })
        .catch(() => {})
        .finally(() => {
          decoding = false;
          if (nextBytes && !disposed) {
            const b = nextBytes;
            nextBytes = null;
            decode(b);
          }
        });
    };

    ws.onmessage = (ev) => {
      if (!(ev.data instanceof ArrayBuffer)) return;
      if (decoding) nextBytes = ev.data;
      else decode(ev.data);
    };

    const paint = () => {
      if (disposed) return;
      const canvas = canvasRef.current;
      if (pendingBmp && canvas) {
        const bmp = pendingBmp;
        pendingBmp = null;
        if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
          canvas.width = bmp.width;
          canvas.height = bmp.height;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(bmp, 0, 0);
          frameCount += 1;
        }
        bmp.close();
      }
      rafId = requestAnimationFrame(paint);
    };
    rafId = requestAnimationFrame(paint);

    const fpsTimer = window.setInterval(() => {
      setFps(frameCount);
      frameCount = 0;
    }, 1000);

    let wheelState: WheelGestureState | null = null;
    const finishWheel = () => {
      if (!wheelState) return;
      if (wheelState.idleTimer !== null) {
        window.clearTimeout(wheelState.idleTimer);
      }
      const size = getScreenSize();
      if (wheelState.kind === 'pan') {
        sendTouch1('up', wheelState.pt, size);
      } else {
        sendTouch2('up', wheelState.f1, wheelState.f2, size);
      }
      wheelState = null;
    };
    finishWheelRef.current = finishWheel;

    const anchorForCursor = (cursor: Point, size: { width: number; height: number }): Point => ({
      x: roundPt(clamp(cursor.x, 20, Math.max(20, size.width - 20))),
      y: roundPt(clamp(cursor.y, 64, Math.max(64, size.height - 64))),
    });

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      if (pointerStateRef.current) return;

      const size = getScreenSize();
      const lineScale = e.deltaMode === 1 ? 24 : e.deltaMode === 2 ? rect.height : 1;
      const dx = e.deltaX * lineScale;
      const dy = e.deltaY * lineScale;
      const wantKind: 'pan' | 'pinch' = e.ctrlKey ? 'pinch' : 'pan';
      const cursor = clientToPointOnRect(e.clientX, e.clientY, rect, size);

      if (wheelState && wheelState.kind !== wantKind) {
        finishWheel();
      }

      if (wantKind === 'pinch') {
        if (!wheelState || wheelState.kind !== 'pinch') {
          const f1 = { x: cursor.x + PINCH_SPREAD_PT, y: cursor.y };
          const f2 = { x: cursor.x - PINCH_SPREAD_PT, y: cursor.y };
          wheelState = { kind: 'pinch', centre: cursor, f1, f2, scale: 1, idleTimer: null };
          sendTouch2('down', f1, f2, size);
        }
        wheelState.scale = clamp(wheelState.scale * Math.exp(-dy / 200), 0.25, 6);
        const r = PINCH_SPREAD_PT * wheelState.scale;
        wheelState.f1 = { x: wheelState.centre.x + r, y: wheelState.centre.y };
        wheelState.f2 = { x: wheelState.centre.x - r, y: wheelState.centre.y };
        sendTouch2('move', wheelState.f1, wheelState.f2, size);
      } else {
        const shiftX = (-dx / rect.width) * size.width;
        const shiftY = (-dy / rect.height) * size.height;

        if (!wheelState || wheelState.kind !== 'pan') {
          const anchor = anchorForCursor(cursor, size);
          wheelState = { kind: 'pan', pt: anchor, idleTimer: null };
          sendTouch1('down', anchor, size);
        }

        let nextX = wheelState.pt.x + shiftX;
        let nextY = wheelState.pt.y + shiftY;
        const hitBounds =
          nextX <= 12 || nextX >= size.width - 12 || nextY <= 40 || nextY >= size.height - 40;
        if (hitBounds) {
          sendTouch1('up', wheelState.pt, size);
          const anchor = anchorForCursor(cursor, size);
          sendTouch1('down', anchor, size);
          nextX = clamp(anchor.x + shiftX, 12, Math.max(12, size.width - 12));
          nextY = clamp(anchor.y + shiftY, 40, Math.max(40, size.height - 40));
        }

        wheelState.pt = { x: roundPt(nextX), y: roundPt(nextY) };
        sendTouch1('move', wheelState.pt, size);
      }

      if (wheelState.idleTimer !== null) {
        window.clearTimeout(wheelState.idleTimer);
      }
      wheelState.idleTimer = window.setTimeout(finishWheel, WHEEL_IDLE_MS);
    };

    const canvasEl = canvasRef.current;
    canvasEl?.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      disposed = true;
      canvasEl?.removeEventListener('wheel', onWheel);
      finishWheel();
      finishWheelRef.current = null;
      clearGestureTimers();
      if (pointerStateRef.current?.mode === 'edge-stream') {
        sendTouch1('up', pointerStateRef.current.lastPt, getScreenSize(), pointerStateRef.current.edge);
      } else if (pointerStateRef.current?.mode === 'drag-stream') {
        sendTouch1('up', pointerStateRef.current.lastPt, getScreenSize());
      }
      pointerStateRef.current = null;
      window.clearInterval(fpsTimer);
      cancelAnimationFrame(rafId);
      if (pendingBmp) {
        pendingBmp.close();
        pendingBmp = null;
      }
      ws.close();
      if (wsRef.current === ws) wsRef.current = null;
    };
  }, [baguetteId]);

  const activeDevice = status?.devices.find((d) => d.id === baguetteId);
  const supportsButtons =
    !activeDevice?.abilities || activeDevice.abilities.includes('buttons');

  const runBottomEdgeGesture = ({
    endYRatio,
    dragSteps,
    stepMs,
    holdSteps,
    holdStepMs,
    easeOut,
  }: {
    endYRatio: number;
    dragSteps: number;
    stepMs: number;
    holdSteps: number;
    holdStepMs: number;
    easeOut: boolean;
  }) => {
    const size = getScreenSize();
    const x = roundPt(size.width / 2);
    const startY = roundPt(size.height * 0.98);
    const endY = roundPt(size.height * endYRatio);

    const startPt = { x, y: startY };
    activeSyntheticEdgeRef.current = { edge: 'bottom', pt: startPt };
    sendTouch1('down', startPt, size, 'bottom');

    for (let i = 1; i <= dragSteps; i++) {
      const t = i / dragSteps;
      const eased = easeOut ? 1 - (1 - t) * (1 - t) : t;
      const pt = { x, y: roundPt(startY + (endY - startY) * eased) };
      const tid = window.setTimeout(() => {
        activeSyntheticEdgeRef.current = { edge: 'bottom', pt };
        sendTouch1('move', pt, size, 'bottom');
      }, i * stepMs);
      gestureTimersRef.current.push(tid);
    }

    const dragDurationMs = dragSteps * stepMs;
    const endPt = { x, y: endY };
    for (let j = 1; j <= holdSteps; j++) {
      const tid = window.setTimeout(() => {
        activeSyntheticEdgeRef.current = { edge: 'bottom', pt: endPt };
        sendTouch1('move', endPt, size, 'bottom');
      }, dragDurationMs + j * holdStepMs);
      gestureTimersRef.current.push(tid);
    }

    const totalMs = dragDurationMs + holdSteps * holdStepMs + (holdSteps > 0 ? 0 : 12);
    const upTid = window.setTimeout(() => {
      activeSyntheticEdgeRef.current = null;
      sendTouch1('up', endPt, size, 'bottom');
      clearGestureTimers();
    }, totalMs);
    gestureTimersRef.current.push(upTid);
  };

  const triggerHome = () => {
    if (!baguetteId) return;
    finishWheelRef.current?.();
    clearGestureTimers();
    if (supportsButtons) {
      sendGesture({ type: 'button', button: 'home' });
      return;
    }
    runBottomEdgeGesture({
      endYRatio: 0.48,
      dragSteps: 8,
      stepMs: 18,
      holdSteps: 0,
      holdStepMs: 0,
      easeOut: false,
    });
  };

  const triggerAppSwitcher = () => {
    if (!baguetteId) return;
    finishWheelRef.current?.();
    clearGestureTimers();
    if (supportsButtons) {
      sendGesture({ type: 'button', button: 'app-switcher' });
      return;
    }
    runBottomEdgeGesture({
      endYRatio: 0.76,
      dragSteps: 14,
      stepMs: 22,
      holdSteps: 14,
      holdStepMs: 40,
      easeOut: true,
    });
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    finishWheelRef.current?.();
    clearGestureTimers();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    e.preventDefault();
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Pointer capture may fail in synthetic event tests
    }
    const size = getScreenSize();
    const startPt = clientToPointOnRect(e.clientX, e.clientY, rect, size);
    const yNorm = clamp((e.clientY - rect.top) / rect.height, 0, 1);
    const startEdge = classifyEdge(yNorm);
    if (startEdge) {
      pointerStateRef.current = {
        mode: 'edge-stream',
        pointerId: e.pointerId,
        edge: startEdge,
        lastPt: startPt,
      };
      sendTouch1('down', startPt, size, startEdge);
      return;
    }
    pointerStateRef.current = {
      mode: 'pending',
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPt,
    };
  };

  const onPointerMove = (e: PointerEvent) => {
    const st = pointerStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const size = getScreenSize();

    if (st.mode === 'edge-stream') {
      const pt = clientToPointOnRect(e.clientX, e.clientY, rect, size);
      st.lastPt = pt;
      sendTouch1('move', pt, size, st.edge);
      return;
    }

    if (st.mode === 'pending') {
      if (Math.hypot(e.clientX - st.startClientX, e.clientY - st.startClientY) < DRAG_THRESHOLD_PX) {
        return;
      }
      const pt = clientToPointOnRect(e.clientX, e.clientY, rect, size);
      sendTouch1('down', st.startPt, size);
      sendTouch1('move', pt, size);
      pointerStateRef.current = {
        mode: 'drag-stream',
        pointerId: e.pointerId,
        lastMoveMs: performance.now(),
        lastPt: pt,
      };
      return;
    }

    const now = performance.now();
    if (now - st.lastMoveMs < MOVE_FLUSH_MS) return;
    st.lastMoveMs = now;
    const pt = clientToPointOnRect(e.clientX, e.clientY, rect, size);
    st.lastPt = pt;
    sendTouch1('move', pt, size);
  };

  const finishPointer = (e: PointerEvent) => {
    const st = pointerStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    pointerStateRef.current = null;
    const canvas = canvasRef.current;
    if (canvas) {
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if capture was already released
      }
    }
    const size = getScreenSize();
    if (st.mode === 'edge-stream' || st.mode === 'drag-stream') {
      const rect = canvas?.getBoundingClientRect();
      const pt =
        rect && rect.width && rect.height
          ? clientToPointOnRect(e.clientX, e.clientY, rect, size)
          : st.lastPt;
      sendTouch1('up', pt, size, st.mode === 'edge-stream' ? st.edge : undefined);
      return;
    }
    if (e.type !== 'pointercancel') {
      sendGesture({
        type: 'tap',
        x: st.startPt.x,
        y: st.startPt.y,
        duration: 0.05,
        width: size.width,
        height: size.height,
      });
    }
  };

  return (
    <aside
      className="device-pane"
      style={width ? { width: `${width}px`, maxWidth: 'calc(100% - 360px)' } : undefined}
    >
      <div className="device-pane-head">
        <span style={{ fontWeight: 600 }}>{t('device.title')}</span>
        {status?.reachable && status.devices.length > 0 && (
          <select
            aria-label={t('device.deviceSelectAria')}
            className="input-sm"
            style={{ maxWidth: 135 }}
            value={baguetteId}
            onChange={(e) => setBaguetteId((e.target as HTMLSelectElement).value)}
          >
            {status.devices
              .filter((d) => d.state === 'ready')
              .map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
          </select>
        )}
        <span style={{ color: 'var(--text-dim)', fontFamily: 'var(--mono)', fontSize: 11 }}>
          {baguetteId ? `${fps}fps` : ''}
        </span>
        <button className="btn btn-sm" onClick={probeBaguette} title={t('device.reconnectTitle')}>
          ↻
        </button>
        <button className="btn btn-sm" onClick={onClose} title={t('device.collapseTitle')}>
          ✕
        </button>
      </div>

      <div className="device-stage">
        {baguetteId ? (
          <canvas
            ref={canvasRef}
            className="device-canvas"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={finishPointer}
            onPointerCancel={finishPointer}
            title={t('device.canvasTitle')}
          />
        ) : (
          <div className="device-empty">
            <div>{status?.reachable ? t('device.noReadyDevices') : t('device.serviceUnavailable')}</div>
            <code>baguette serve --plugin-dir .../baguette-plugin</code>
            <div style={{ fontSize: 11 }}>{t('device.startHint')}</div>
          </div>
        )}
      </div>

      {showUrlEditor && connected && (
        <div className="device-url-drawer">
          <div className="device-url-head">
            <span>{t('device.urlDrawerTitle')}</span>
            <span style={{ display: 'inline-flex', gap: 4 }}>
              <button
                className="btn btn-sm"
                onClick={() => void syncLiveUrl()}
                title={t('device.reloadLiveUrlTitle')}
              >
                ↻
              </button>
              <button
                className="btn btn-sm"
                onClick={() => setShowUrlEditor(false)}
                title={t('device.closeDrawerTitle')}
              >
                ✕
              </button>
            </span>
          </div>

          <textarea
            className="device-url-input"
            rows={2}
            placeholder="https://..."
            value={urlText}
            onInput={(e) => onUrlTextareaInput((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void triggerNavigateUrl();
              } else if (e.key === 'Escape') {
                setShowUrlEditor(false);
              }
            }}
          />

          <div className="device-params-head">
            <span>{t('device.queryParamsCount', { count: queryRows.length })}</span>
            <button
              className="btn btn-sm"
              onClick={() =>
                updateQueryRows([...queryRows, { id: nextParamId(), key: '', value: '' }])
              }
            >
              {t('device.addParam')}
            </button>
          </div>

          {queryRows.length > 0 && (
            <div className="device-params-list">
              {queryRows.map((row) => (
                <div className="device-param-row" key={row.id}>
                  <input
                    className="input-sm param-key"
                    placeholder={t('device.paramKeyPlaceholder')}
                    value={row.key}
                    onKeyDown={onParamKeyDown}
                    onInput={(e) => {
                      const val = (e.target as HTMLInputElement).value;
                      updateQueryRows(
                        queryRows.map((r) => (r.id === row.id ? { ...r, key: val } : r)),
                      );
                    }}
                  />
                  <span style={{ color: 'var(--text-dim)' }}>=</span>
                  <input
                    className="input-sm"
                    placeholder={t('device.paramValuePlaceholder')}
                    value={row.value}
                    onKeyDown={onParamKeyDown}
                    onInput={(e) => {
                      const val = (e.target as HTMLInputElement).value;
                      updateQueryRows(
                        queryRows.map((r) => (r.id === row.id ? { ...r, value: val } : r)),
                      );
                    }}
                  />
                  <button
                    className="btn btn-sm"
                    title={t('device.removeParamTitle')}
                    onClick={() => updateQueryRows(queryRows.filter((r) => r.id !== row.id))}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}

          {navError && <div className="device-url-err">{navError}</div>}

          <div className="device-url-actions">
            <button
              className="btn btn-sm btn-accent"
              disabled={navBusy}
              onClick={() => void triggerNavigateUrl()}
            >
              {navBusy ? t('device.navigating') : t('device.navigateGo')}
            </button>
          </div>
        </div>
      )}

      {(baguetteId || connected) && (
        <div className="device-pane-foot">
          {baguetteId && (
            <>
              <button className="btn btn-sm" onClick={triggerHome} title={t('device.homeTitle')}>
                {t('device.home')}
              </button>
              <button
                className="btn btn-sm"
                onClick={triggerAppSwitcher}
                title={t('device.appSwitcherTitle')}
              >
                {t('device.appSwitcher')}
              </button>
            </>
          )}
          {connected && (
            <>
              <button
                className="btn btn-sm"
                disabled={navBusy}
                onClick={() => void triggerReloadPage()}
                title={t('device.reloadPageTitle')}
              >
                {t('device.reloadPage')}
              </button>
              <button
                className={`btn btn-sm ${showUrlEditor ? 'btn-accent' : ''}`}
                onClick={() => setShowUrlEditor((v) => !v)}
                title={t('device.editUrlTitle')}
              >
                {t('device.editUrl')}
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
}
