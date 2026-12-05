import { WIPClient } from './rpc';
import {
  AnimationGroup,
  AnimationSnapshot,
  GroupedAnimation,
  TrackedAnimation,
} from './types';

// Each install chunk MUST remain strictly < 3.5 KB UTF-8 to avoid iOS usbmux >8 KB stalls.
const ANIM_CHUNK_CORE = String.raw`/*__h5dtAnim:chunk*/(() => {
const W = window;
if (W.__h5dtAnim) {
  if (W.__h5dtAnim.v === 2) { W.__h5dtAnim._bind(); return { ok: true }; }
  if (W.__h5dtAnim.destroy) try { W.__h5dtAnim.destroy(); } catch (_) {}
}
const n = (v) => (typeof v === 'number' ? (Number.isFinite(v) ? v : null) : v && Number.isFinite(v.value) ? v.value : null);
const docs = () => {
  const out = [];
  const walk = (d) => {
    if (!d || out.includes(d)) return;
    out.push(d);
    const ifs = d.querySelectorAll ? d.querySelectorAll('iframe') : [];
    for (let i = 0; i < ifs.length; i++) { try { if (ifs[i].contentDocument) walk(ifs[i].contentDocument); } catch (_) {} }
  };
  walk(document);
  return out;
};
const setR = (a, r) => {
  try {
    if (a.playState === 'running' && typeof a.updatePlaybackRate === 'function') a.updatePlaybackRate(r);
    else a.playbackRate = r;
  } catch (_) { try { a.playbackRate = r; } catch (_) {} }
};
const G = {
  v: 0, scanned: false, seq: 1, rate: 1, allPaused: false, capturing: true,
  map: new Map(), wm: new WeakMap(), sk: new WeakSet(), oa: null, b: false,
  _n: n, _docs: docs, _setR: setR,
  _ev(ev) {
    if (!G.capturing) return;
    const t = ev && ev.target;
    const list = t && t.getAnimations ? t.getAnimations() : [];
    for (const a of list) { G.sk.delete(a); G._reg(a, false); }
  },
  _bind() {
    if (G.b) return;
    G.b = true;
    for (const k of ['animationstart', 'transitionrun', 'transitionstart']) document.addEventListener(k, G._ev, true);
    if (!G.oa && Element.prototype.animate) {
      G.oa = Element.prototype.animate;
      Element.prototype.animate = function(...args) {
        const a = G.oa.apply(this, args);
        if (G.capturing && a) { G.sk.delete(a); G._reg(a, false); }
        return a;
      };
    }
  },
  _reg(a, ini) {
    let e = G.wm.get(a);
    if (e) return e;
    if (G.map.size >= 200) {
      for (const [id, x] of G.map) {
        const el = x.t || (x.a.effect && x.a.effect.target);
        if (!el || !el.isConnected || x.a.playState === 'finished') {
          G.map.delete(id);
          G.wm.delete(x.a);
          if (G.map.size < 200) break;
        }
      }
      if (G.map.size >= 200) {
        const fk = G.map.keys().next().value;
        const fx = G.map.get(fk);
        if (fx) G.wm.delete(fx.a);
        G.map.delete(fk);
      }
    }
    const id = 'a' + G.seq++;
    const br = n(a.playbackRate);
    const base = br && br !== 0 ? br : 1;
    e = { id, a, base, tr: base * G.rate, at: performance.now(), ini: !!ini, t: (a.effect && a.effect.target) || null };
    G.wm.set(a, e);
    G.map.set(id, e);
    if (G.rate !== 1) setR(a, e.tr);
    if (G.allPaused && a.playState !== 'paused') { try { a.pause(); } catch (_) {} }
    return e;
  },
  getTarget(id) {
    const e = G.map.get(id);
    return e ? (e.t || (e.a.effect && e.a.effect.target) || null) : null;
  },
  destroy() {
    if (G.b) {
      for (const k of ['animationstart', 'transitionrun', 'transitionstart']) document.removeEventListener(k, G._ev, true);
      G.b = false;
    }
    if (G.oa) { Element.prototype.animate = G.oa; G.oa = null; }
    if (G.rate !== 1) for (const e of G.map.values()) setR(e.a, e.base);
    G.map.clear();
    delete W.__h5dtAnim;
    return { ok: true };
  }
};
W.__h5dtAnim = G;
return { ok: true };
})()`;

const ANIM_CHUNK_SERIALIZER = String.raw`/*__h5dtAnim:chunk*/(() => {
const G = window.__h5dtAnim;
if (!G) return { ok: false };
const n = G._n;
G._ser = (e) => {
  const a = e.a, f = a.effect;
  const tm = f && f.getTiming ? f.getTiming() : {};
  const ct = f && f.getComputedTiming ? f.getComputedTiming() : {};
  const ri = ct.iterations !== undefined ? ct.iterations : tm.iterations;
  const inf = typeof ri === 'number' && !Number.isFinite(ri);
  const el = (f && f.target) || e.t;
  if (el) e.t = el;
  const tag = el && el.tagName ? el.tagName.toLowerCase() : 'node';
  const eid = el && el.id ? String(el.id) : '';
  const cr = el ? (typeof el.className === 'string' ? el.className : (el.getAttribute && el.getAttribute('class') || '')) : '';
  const cn = a.constructor ? a.constructor.name : '';
  const tp = cn === 'CSSAnimation' || cn === 'CSSTransition' ? cn : 'WebAnimation';
  const nm = tp === 'CSSAnimation' ? (a.animationName || a.id || 'css-animation') : tp === 'CSSTransition' ? (a.transitionProperty || a.id || 'transition') : (a.id || 'animation');
  const kf = f && f.getKeyframes ? f.getKeyframes().slice(0, 24).map((k) => {
    const p = {}; let c = 0;
    for (const x of Object.keys(k)) {
      if (x === 'offset' || x === 'computedOffset' || x === 'easing' || x === 'composite') continue;
      if (c++ >= 8) break;
      const v = String(k[x]);
      p[x] = v.length > 120 ? v.slice(0, 117) + '...' : v;
    }
    return { offset: n(k.computedOffset) ?? n(k.offset) ?? 0, easing: String(k.easing || 'linear'), props: p };
  }) : [];
  const pr = G.rate !== 1 ? e.tr : (n(a.playbackRate) ?? e.tr ?? 1);
  return {
    id: e.id, name: String(nm), type: tp, playState: String(a.playState || 'idle'),
    playbackRate: Number(pr.toFixed(4)), baseRate: e.base,
    delay: n(ct.delay) ?? n(tm.delay) ?? 0, endDelay: n(ct.endDelay) ?? n(tm.endDelay) ?? 0,
    duration: n(ct.duration) ?? n(tm.duration) ?? 0, iterations: inf ? 'Infinity' : (n(ri) ?? 1), isInfinite: inf,
    direction: String(ct.direction || tm.direction || 'normal'), easing: String(ct.easing || tm.easing || 'linear'),
    fill: String(ct.fill || tm.fill || 'none'),
    startTime: n(a.startTime), currentTime: n(a.currentTime), progress: n(ct.progress),
    currentIteration: n(ct.currentIteration), timelineTime: n(a.timeline && a.timeline.currentTime),
    capturedAt: e.at, initial: e.ini,
    targetTag: tag, targetId: eid, targetClass: cr.trim(),
    pseudo: (f && f.pseudoElement) || '',
    targetConnected: !!(el && el.isConnected), keyframes: kf
  };
};
G.scan = (force) => {
  const isFirst = !G.scanned;
  G.scanned = true;
  if (force) G.sk = new WeakSet();
  for (const d of G._docs()) {
    try {
      const list = d.getAnimations ? d.getAnimations({ subtree: true }) : [];
      for (const a of list) {
        if (force || !G.sk || !G.sk.has(a)) G._reg(a, isFirst || !G.capturing);
      }
    } catch (_) {}
  }
  const animations = [];
  for (const e of G.map.values()) { try { animations.push(G._ser(e)); } catch (_) {} }
  return { rate: G.rate, allPaused: G.allPaused, capturing: G.capturing, now: performance.now(), animations };
};
return { ok: true };
})()`;

const ANIM_CHUNK_CONTROLS = String.raw`/*__h5dtAnim:chunk*/(() => {
const G = window.__h5dtAnim;
if (!G) return { ok: false };
const setR = G._setR;
G.setRate = (r) => {
  G.rate = Math.max(0.01, Math.min(10, Number(r) || 1));
  for (const e of G.map.values()) { e.tr = e.base * G.rate; setR(e.a, e.tr); }
  for (const d of G._docs()) {
    try {
      for (const a of d.getAnimations({ subtree: true })) {
        const e = G._reg(a, false);
        e.tr = e.base * G.rate;
        setR(a, e.tr);
      }
    } catch (_) {}
  }
  return G.scan();
};
G.setAllPaused = (p) => {
  G.allPaused = !!p;
  for (const e of G.map.values()) { try { G.allPaused ? e.a.pause() : e.a.play(); } catch (_) {} }
  return G.scan();
};
G.setPaused = (ids, p) => {
  for (const id of ids || []) {
    const e = G.map.get(id);
    if (e) { try { p ? e.a.pause() : e.a.play(); } catch (_) {} }
  }
  G.allPaused = G.map.size > 0 && Array.from(G.map.values()).every((x) => x.a.playState === 'paused');
  return G.scan();
};
G.seek = (pairs) => {
  for (const [id, ms] of pairs || []) {
    const e = G.map.get(id);
    if (!e) continue;
    try { e.a.pause(); } catch (_) {}
    try { e.a.currentTime = ms; } catch (_) { try { e.a.currentTime = Math.max(0, ms); } catch (_) {} }
  }
  G.allPaused = G.map.size > 0 && Array.from(G.map.values()).every((x) => x.a.playState === 'paused');
  return G.scan();
};
G.replay = (pairs) => {
  G.allPaused = false;
  for (const [id, ms] of pairs || []) {
    const e = G.map.get(id);
    if (!e) continue;
    try { e.a.currentTime = ms; } catch (_) { try { e.a.currentTime = Math.max(0, ms); } catch (_) {} }
    e.tr = e.base * G.rate;
    setR(e.a, e.tr);
    try { e.a.play(); } catch (_) {}
  }
  return G.scan();
};
G.updateTiming = (id, delay, dur) => {
  const e = G.map.get(id);
  if (e && e.a.effect && e.a.effect.updateTiming) {
    try { e.a.effect.updateTiming({ delay: Number(delay), duration: Math.max(0, Number(dur)) }); } catch (_) {}
  }
  return G.scan();
};
G.setCapturing = (f) => {
  G.capturing = !!f;
  return G.scan(G.capturing);
};
G.clear = () => {
  G.map.clear();
  G.wm = new WeakMap();
  G.sk = new WeakSet();
  for (const d of G._docs()) {
    try {
      for (const a of (d.getAnimations ? d.getAnimations({ subtree: true }) : [])) G.sk.add(a);
    } catch (_) {}
  }
  return { rate: G.rate, allPaused: G.allPaused, capturing: G.capturing, now: performance.now(), animations: [] };
};
G._bind();
G.v = 2;
return { ok: true };
})()`;

export const ANIM_INSTALL_CHUNKS: readonly string[] = [
  ANIM_CHUNK_CORE,
  ANIM_CHUNK_SERIALIZER,
  ANIM_CHUNK_CONTROLS,
];

const AGENT_OBJECT_GROUP = 'anim-targets';

type RawTrackedAnim = TrackedAnimation & { pseudo?: string };

function buildTargetLabel(a: RawTrackedAnim): string {
  if (a.targetLabel) return a.targetLabel;
  const tag = a.targetTag || 'node';
  const idPart = a.targetId ? `#${a.targetId}` : '';
  const clsPart = (a.targetClass || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((c) => `.${c}`)
    .join('');
  const pseudoPart = a.pseudo || '';
  return `${tag}${idPart}${clsPart}${pseudoPart}`;
}

function normalizeSnapshot(raw: AnimationSnapshot | undefined): AnimationSnapshot {
  const base = raw || {
    rate: 1,
    allPaused: false,
    capturing: true,
    now: performance.now(),
    animations: [],
  };
  return {
    rate: typeof base.rate === 'number' ? base.rate : 1,
    allPaused: Boolean(base.allPaused),
    capturing: base.capturing !== false,
    now: typeof base.now === 'number' ? base.now : performance.now(),
    animations: (base.animations || []).map((a) => {
      const item = a as RawTrackedAnim;
      return {
        ...item,
        targetLabel: buildTargetLabel(item),
      };
    }),
  };
}

function extractEvalError(res: { wasThrown?: boolean; result?: { description?: string } }): string | null {
  if (res.wasThrown) {
    return res.result?.description || 'Animation evaluation failed';
  }
  return null;
}

export async function installAnimationAgent(client: WIPClient): Promise<void> {
  await client.ensureDomain('Runtime');
  const checkRes = await client.call<{
    wasThrown?: boolean;
    result?: { value?: boolean; description?: string };
  }>('Runtime.evaluate', {
    expression: '(() => Boolean(window.__h5dtAnim && window.__h5dtAnim.v === 2))()',
    returnByValue: true,
    doNotPauseOnExceptionsAndMuteConsole: true,
  });
  const checkErr = extractEvalError(checkRes);
  if (checkErr) throw new Error(checkErr);

  if (checkRes.result?.value === true) {
    const bindRes = await client.call<{ wasThrown?: boolean; result?: { description?: string } }>(
      'Runtime.evaluate',
      {
        expression: '(() => window.__h5dtAnim._bind())()',
        returnByValue: true,
        doNotPauseOnExceptionsAndMuteConsole: true,
      },
    );
    const bindErr = extractEvalError(bindRes);
    if (bindErr) throw new Error(bindErr);
    return;
  }

  for (const chunk of ANIM_INSTALL_CHUNKS) {
    const res = await client.call<{ wasThrown?: boolean; result?: { description?: string } }>(
      'Runtime.evaluate',
      {
        expression: chunk,
        returnByValue: true,
        doNotPauseOnExceptionsAndMuteConsole: true,
      },
    );
    const err = extractEvalError(res);
    if (err) throw new Error(err);
  }
}

async function evalAnim<T>(client: WIPClient, callExpr: string): Promise<T> {
  await client.ensureDomain('Runtime');
  const wrapped = `(() => (window.__h5dtAnim && window.__h5dtAnim.v === 2) ? window.__h5dtAnim.${callExpr} : { __missing: true })()`;
  const run = () =>
    client.call<{
      wasThrown?: boolean;
      result?: { value?: T & { __missing?: boolean }; description?: string };
    }>('Runtime.evaluate', {
      expression: wrapped,
      returnByValue: true,
      doNotPauseOnExceptionsAndMuteConsole: true,
    });

  let res = await run();
  let err = extractEvalError(res);
  if (err) throw new Error(err);
  let val = res.result?.value;
  if (val && typeof val === 'object' && val.__missing) {
    await installAnimationAgent(client);
    res = await run();
    err = extractEvalError(res);
    if (err) throw new Error(err);
    val = res.result?.value;
  }
  return val as T;
}

export async function scanAnimations(client: WIPClient, force = false): Promise<AnimationSnapshot> {
  return normalizeSnapshot(
    await evalAnim<AnimationSnapshot>(client, force ? 'scan(true)' : 'scan(false)'),
  );
}

export async function setGlobalPlaybackRate(
  client: WIPClient,
  rate: number,
): Promise<AnimationSnapshot> {
  return normalizeSnapshot(
    await evalAnim<AnimationSnapshot>(client, `setRate(${JSON.stringify(rate)})`),
  );
}

export async function setAllAnimationsPaused(
  client: WIPClient,
  paused: boolean,
): Promise<AnimationSnapshot> {
  return normalizeSnapshot(
    await evalAnim<AnimationSnapshot>(client, `setAllPaused(${paused ? 'true' : 'false'})`),
  );
}

export async function setAnimationsPaused(
  client: WIPClient,
  ids: string[],
  paused: boolean,
): Promise<AnimationSnapshot> {
  return normalizeSnapshot(
    await evalAnim<AnimationSnapshot>(
      client,
      `setPaused(${JSON.stringify(ids)}, ${paused ? 'true' : 'false'})`,
    ),
  );
}

export async function seekAnimations(
  client: WIPClient,
  pairs: [string, number][],
): Promise<AnimationSnapshot> {
  return normalizeSnapshot(
    await evalAnim<AnimationSnapshot>(client, `seek(${JSON.stringify(pairs)})`),
  );
}

export async function replayAnimations(
  client: WIPClient,
  pairs: [string, number][],
): Promise<AnimationSnapshot> {
  return normalizeSnapshot(
    await evalAnim<AnimationSnapshot>(client, `replay(${JSON.stringify(pairs)})`),
  );
}

export async function updateAnimationTiming(
  client: WIPClient,
  id: string,
  delay: number,
  duration: number,
): Promise<AnimationSnapshot> {
  return normalizeSnapshot(
    await evalAnim<AnimationSnapshot>(
      client,
      `updateTiming(${JSON.stringify(id)}, ${JSON.stringify(delay)}, ${JSON.stringify(duration)})`,
    ),
  );
}

export async function setAnimationCapturing(
  client: WIPClient,
  capturing: boolean,
): Promise<AnimationSnapshot> {
  return normalizeSnapshot(
    await evalAnim<AnimationSnapshot>(client, `setCapturing(${capturing ? 'true' : 'false'})`),
  );
}

export async function clearTrackedAnimations(client: WIPClient): Promise<AnimationSnapshot> {
  return normalizeSnapshot(await evalAnim<AnimationSnapshot>(client, 'clear()'));
}

export async function destroyAnimationAgent(client: WIPClient): Promise<void> {
  await evalAnim<{ ok?: boolean }>(client, 'destroy()');
}

export async function resolveAnimationTargetNodeId(
  client: WIPClient,
  animationId: string,
): Promise<number | null> {
  await client.ensureDomain('Runtime');
  await client.ensureDomain('DOM');
  const expr = `(() => window.__h5dtAnim ? window.__h5dtAnim.getTarget(${JSON.stringify(animationId)}) : null)()`;
  const evalRes = await client.call<{
    wasThrown?: boolean;
    result?: { objectId?: string; subtype?: string };
  }>('Runtime.evaluate', {
    expression: expr,
    returnByValue: false,
    objectGroup: AGENT_OBJECT_GROUP,
    doNotPauseOnExceptionsAndMuteConsole: true,
  });
  const oid = evalRes.result?.objectId;
  if (!oid || evalRes.result?.subtype === 'null') return null;
  const reqRes = await client.call<{ nodeId?: number }>('DOM.requestNode', { objectId: oid });
  const nid = Number(reqRes.nodeId || 0);
  return nid > 0 ? nid : null;
}

export async function releaseAnimationTargetObjects(client: WIPClient): Promise<void> {
  if (!client.enabledDomains.has('Runtime')) return;
  await client
    .call('Runtime.releaseObjectGroup', { objectGroup: AGENT_OBJECT_GROUP })
    .catch(() => {});
}

export function computeCycleMs(anim: Pick<TrackedAnimation, 'duration' | 'direction'>): number {
  const dur = Math.max(0, anim.duration || 0);
  if (anim.direction === 'alternate' || anim.direction === 'alternate-reverse') {
    return dur * 2;
  }
  return dur;
}

export function computeDisplayTimeMs(anim: TrackedAnimation): number {
  const raw = anim.currentTime;
  if (raw === null || !Number.isFinite(raw)) return 0;
  if (!anim.isInfinite) {
    const iters = typeof anim.iterations === 'number' ? anim.iterations : 1;
    const total = Math.max(0, anim.delay + anim.duration * iters + anim.endDelay);
    return Math.max(0, Math.min(total, raw));
  }
  if (raw <= anim.delay) return Math.max(0, raw);
  const cycle = computeCycleMs(anim);
  if (cycle <= 0) return Math.max(0, anim.delay);
  const activeElapsed = (raw - anim.delay) % cycle;
  return anim.delay + activeElapsed;
}

function finalizeGroup(
  id: string,
  items: TrackedAnimation[],
  anchorStart: number,
  isInitial: boolean,
): AnimationGroup {
  const grouped: GroupedAnimation[] = items.map((anim) => {
    const cycleMs = computeCycleMs(anim);
    const iters = typeof anim.iterations === 'number' ? anim.iterations : 1;
    const span = anim.isInfinite
      ? anim.delay + Math.max(cycleMs, 100) + anim.endDelay
      : anim.delay + anim.duration * iters + anim.endDelay;
    const rawTime = anim.startTime ?? anim.capturedAt;
    const groupOffsetMs = isInitial ? 0 : Math.max(0, Math.round(rawTime - anchorStart));
    return {
      ...anim,
      groupOffsetMs,
      cycleMs,
      totalEndMs: groupOffsetMs + span,
    };
  });

  const durationMs = Math.max(100, ...grouped.map((g) => Math.ceil(g.totalEndMs)));
  const first = grouped[0];
  const label =
    grouped.length === 1
      ? `${first.name} (${first.targetLabel})`
      : `${first.name} +${grouped.length - 1}`;

  return {
    id,
    label,
    createdAt: Math.min(...items.map((i) => i.capturedAt)),
    anchorStartTime: anchorStart,
    isInitial,
    durationMs,
    hasInfinite: grouped.some((g) => g.isInfinite),
    animations: grouped,
  };
}

export function buildAnimationGroups(animations: TrackedAnimation[]): AnimationGroup[] {
  if (!animations.length) return [];

  const initialAnims = animations.filter((a) => a.initial);
  const dynamicAnims = animations.filter((a) => !a.initial);
  const groups: AnimationGroup[] = [];

  if (initialAnims.length > 0) {
    const anchor = Math.min(...initialAnims.map((a) => a.startTime ?? a.capturedAt));
    groups.push(finalizeGroup('group-initial', initialAnims, anchor, true));
  }

  const sorted = [...dynamicAnims].sort(
    (a, b) => (a.startTime ?? a.capturedAt) - (b.startTime ?? b.capturedAt),
  );

  let bucket: TrackedAnimation[] = [];
  let bucketAnchor = 0;
  let bucketLast = 0;
  let seq = 1;

  for (const anim of sorted) {
    const t = anim.startTime ?? anim.capturedAt;
    if (bucket.length === 0) {
      bucket = [anim];
      bucketAnchor = t;
      bucketLast = t;
    } else if (Math.abs(t - bucketLast) <= 250) {
      bucket.push(anim);
      bucketLast = Math.max(bucketLast, t);
    } else {
      groups.push(finalizeGroup(`group-${seq++}`, bucket, bucketAnchor, false));
      bucket = [anim];
      bucketAnchor = t;
      bucketLast = t;
    }
  }
  if (bucket.length > 0) {
    groups.push(finalizeGroup(`group-${seq++}`, bucket, bucketAnchor, false));
  }

  return groups;
}

export function computeRulerTicks(durationMs: number): number[] {
  const dur = Math.max(100, durationMs);
  const candidates = [25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 30000];
  let step = candidates[candidates.length - 1];
  for (const c of candidates) {
    if (dur / c <= 9) {
      step = c;
      break;
    }
  }
  const ticks: number[] = [];
  for (let t = 0; t <= dur; t += step) {
    ticks.push(t);
  }
  if (ticks[ticks.length - 1] < dur && dur - ticks[ticks.length - 1] > step * 0.35) {
    ticks.push(Math.round(dur));
  }
  return ticks;
}

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return '0 ms';
  if (Math.abs(ms) >= 1000) {
    return `${(ms / 1000).toFixed(2)} s`;
  }
  return `${Math.round(ms)} ms`;
}
