"""Composite H5 Animation Freezer and ordered JS Execution Pause controller."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from .wip_session import BaseWIPSession


# Strictly kept < 3.5 KB to avoid iOS usbmux >8 KB Runtime.evaluate socket stalls.
FREEZE_ANIMATIONS_JS = r"""(() => {
const S = '__h5dt_freeze_style';
const CSS_TXT = '*,*::before,*::after{animation-play-state:paused!important;transition-delay:-999999s!important;}';
const G = window.__h5dtFreeze || (window.__h5dtFreeze = {
  frozen: false, anims: [], videos: [], svgs: [], styles: [],
  origRAF: null, origCAF: null, rafId: 1, rafQ: new Map()
});
if (G.frozen) {
  return { frozen: true, animationsPaused: G.anims.length, videosPaused: G.videos.length, svgsPaused: G.svgs.length, rafHooked: !!G.origRAF };
}
const docs = [], roots = [];
function collect(doc) {
  if (!doc || docs.includes(doc)) return;
  docs.push(doc);
  if (doc.head || doc.documentElement) roots.push(doc.head || doc.documentElement);
  const all = doc.querySelectorAll ? doc.querySelectorAll('*') : [];
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (el.shadowRoot) roots.push(el.shadowRoot);
    if (el.tagName === 'IFRAME') {
      try { if (el.contentDocument) collect(el.contentDocument); } catch (_) {}
    }
  }
}
collect(document);
G.anims = []; G.videos = []; G.svgs = []; G.styles = [];
for (const r of roots) {
  try {
    if (!r.querySelector('#' + S)) {
      const st = (r.ownerDocument || document).createElement('style');
      st.id = S; st.textContent = CSS_TXT; r.appendChild(st); G.styles.push(st);
    }
  } catch (_) {}
}
for (const d of docs) {
  try {
    const list = d.getAnimations ? d.getAnimations({ subtree: true }) : [];
    for (const a of list) {
      if (a.playState === 'running') { try { a.pause(); G.anims.push(a); } catch (_) {} }
    }
  } catch (_) {}
  try {
    for (const v of d.querySelectorAll('video')) {
      if (!v.paused && !v.ended) { try { v.pause(); G.videos.push(v); } catch (_) {} }
    }
  } catch (_) {}
  try {
    for (const svg of d.querySelectorAll('svg')) {
      if (typeof svg.pauseAnimations === 'function' && (!svg.animationsPaused || !svg.animationsPaused())) {
        try { svg.pauseAnimations(); G.svgs.push(svg); } catch (_) {}
      }
    }
  } catch (_) {}
}
if (!G.origRAF && typeof window.requestAnimationFrame === 'function') {
  G.origRAF = window.requestAnimationFrame.bind(window);
  G.origCAF = window.cancelAnimationFrame ? window.cancelAnimationFrame.bind(window) : () => {};
  window.requestAnimationFrame = (cb) => { const id = G.rafId++; G.rafQ.set(id, cb); return id; };
  window.cancelAnimationFrame = (id) => { G.rafQ.delete(id); };
}
G.frozen = true;
return { frozen: true, animationsPaused: G.anims.length, videosPaused: G.videos.length, svgsPaused: G.svgs.length, rafHooked: !!G.origRAF };
})()"""

UNFREEZE_ANIMATIONS_JS = r"""(() => {
const G = window.__h5dtFreeze;
if (!G) return { frozen: false, animationsResumed: 0, rafFlushed: 0 };
for (const st of G.styles || []) { try { st.remove(); } catch (_) {} }
G.styles = [];
let res = 0;
for (const a of G.anims || []) { try { a.play(); res++; } catch (_) {} }
G.anims = [];
for (const v of G.videos || []) { try { const p = v.play(); if (p && p.catch) p.catch(() => {}); } catch (_) {} }
G.videos = [];
for (const svg of G.svgs || []) { try { if (typeof svg.unpauseAnimations === 'function') svg.unpauseAnimations(); } catch (_) {} }
G.svgs = [];
let flushed = 0;
if (G.origRAF) {
  const rAF = G.origRAF;
  window.requestAnimationFrame = rAF;
  if (G.origCAF) window.cancelAnimationFrame = G.origCAF;
  G.origRAF = null; G.origCAF = null;
  const queued = Array.from(G.rafQ.values());
  G.rafQ.clear();
  for (const cb of queued) { try { rAF(cb); flushed++; } catch (_) {} }
}
G.frozen = false;
return { frozen: false, animationsResumed: res, rafFlushed: flushed };
})()"""

assert len(FREEZE_ANIMATIONS_JS.encode("utf-8")) < 3500
assert len(UNFREEZE_ANIMATIONS_JS.encode("utf-8")) < 3500


DEFAULT_HIGHLIGHT_CONFIG: dict[str, Any] = {
    "showInfo": True,
    "contentColor": {"r": 111, "g": 168, "b": 220, "a": 0.66},
    "paddingColor": {"r": 147, "g": 196, "b": 125, "a": 0.55},
    "borderColor": {"r": 255, "g": 229, "b": 153, "a": 0.66},
    "marginColor": {"r": 246, "g": 178, "b": 107, "a": 0.66},
}


class FreezeConflictError(RuntimeError):
    """Raised when attempting an operation incompatible with current JS pause state."""


class FreezeController:
    """Coordinates animation freezing, JS execution pausing, and DOM inspect mode."""

    def __init__(self, session: "BaseWIPSession") -> None:
        self.session = session

    async def set_animations_paused(
        self, paused: bool, *, force: bool = False
    ) -> dict[str, Any]:
        if self.session.js_state == "paused":
            if not force:
                raise FreezeConflictError(
                    "JS execution is currently paused; resume JS first or use Freeze Both"
                )
            # Force mode: briefly resume -> freeze/unfreeze -> re-pause
            await self.set_js_paused(False)
            detail = await self._apply_animation_freeze(paused)
            await self.set_js_paused(True)
            return detail
        return await self._apply_animation_freeze(paused)

    async def _apply_animation_freeze(self, paused: bool) -> dict[str, Any]:
        await self.session.ensure_domain("Runtime")
        # Best-effort enable Animation domain so new compositor animations during frozen state
        # can also be observed/paused where supported by iOS WebKit.
        if paused:
            try:
                await self.session.ensure_domain("Animation")
            except Exception:
                pass

        expr = FREEZE_ANIMATIONS_JS if paused else UNFREEZE_ANIMATIONS_JS
        eval_res = await self.session.call(
            "Runtime.evaluate",
            {
                "expression": expr,
                "returnByValue": True,
                "userGesture": True,
                "doNotPauseOnExceptionsAndMuteConsole": True,
            },
        )
        remote_obj = eval_res.get("result") or {}
        if eval_res.get("wasThrown") or remote_obj.get("subtype") == "error":
            desc = remote_obj.get("description") or "Animation freeze evaluation failed"
            raise RuntimeError(desc)

        detail: dict[str, Any]
        val = remote_obj.get("value")
        if isinstance(val, dict):
            detail = val
        elif isinstance(val, str):
            try:
                detail = json.loads(val)
            except ValueError:
                detail = {"frozen": paused}
        else:
            detail = {"frozen": paused}

        self.session.animations_paused = paused
        await self.session.emit_state()
        return detail

    async def set_js_paused(self, paused: bool) -> dict[str, Any]:
        if paused:
            await self.session.ensure_domain("Debugger")
            self.session.js_state = "arming"
            await self.session.emit_state()
            await self.session.call("Debugger.pause", {})
            return {"js_state": self.session.js_state}
        if "Debugger" in self.session.enabled_domains:
            await self.session.call("Debugger.resume", {})
        self.session.js_state = "idle"
        await self.session.emit_state()
        return {"js_state": self.session.js_state}

    async def set_both_frozen(self, frozen: bool) -> dict[str, Any]:
        """Strict ordering:
        - Freeze:   1) freeze animations (await completion) -> 2) Debugger.enable -> 3) Debugger.pause
        - Unfreeze: 1) Debugger.resume -> 2) unfreeze animations
        """
        if frozen:
            anim_detail = await self._apply_animation_freeze(True)
            js_detail = await self.set_js_paused(True)
            return {"animations": anim_detail, "js": js_detail}

        js_detail = await self.set_js_paused(False)
        anim_detail = await self._apply_animation_freeze(False)
        return {"animations": anim_detail, "js": js_detail}

    async def set_inspect_mode(self, enabled: bool) -> dict[str, Any]:
        if enabled:
            await self.session.ensure_domain("DOM")
            try:
                await self.session.ensure_domain("Inspector")
            except Exception:
                pass
            await self.session.call(
                "DOM.setInspectModeEnabled",
                {
                    "enabled": True,
                    "highlightConfig": DEFAULT_HIGHLIGHT_CONFIG,
                },
            )
        else:
            await self.session.call("DOM.setInspectModeEnabled", {"enabled": False})
        self.session.inspect_mode = enabled
        await self.session.emit_state()
        return {"inspect_mode": enabled}
