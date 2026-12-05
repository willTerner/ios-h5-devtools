"""Native WebKit Inspector Protocol (WIP) session abstraction and real-device driver."""

from __future__ import annotations

import asyncio
import contextlib
import itertools
import json
import logging
import uuid
from abc import ABC, abstractmethod
from collections.abc import Callable
from typing import Any, Optional

from .freeze_controller import FreezeController

logger = logging.getLogger(__name__)

# WebKit-only noisy layout notifications that don't help UI and can flood WebSocket
_NOISY_EVENTS = frozenset({
    "CSS.nodeLayoutFlagsChanged",
    "DOM.willDestroyDOMNode",
    "Page.defaultUserPreferencesDidChange",
})

# iOS 26/27.2 late-reply watchdog intervals (mirrors pymobiledevice3 CdpTarget workaround)
_REPLY_WAKE_TICK = 0.1
_REPLY_WAKE_INTERVAL = 0.25
_REPLY_WAKE_MAX_AGE = 15.0
_IDLE_POLL_INTERVAL = 0.002

_FLAT_WIRE_IDS = itertools.count(0x40000000)
_OUTER_WIRE_IDS = itertools.count(1)


class WIPError(RuntimeError):
    """Protocol error returned by WebKit or session transport."""


class BaseWIPSession(ABC):
    """Shared interface for both real-device WIP sessions and the offline mock session."""

    def __init__(self, udid: str, app_id: str, page_id: int) -> None:
        self.udid = udid
        self.app_id = app_id
        self.page_id = page_id
        self.enabled_domains: set[str] = set()
        self.animations_paused: bool = False
        self.js_state: str = "idle"  # 'idle' | 'arming' | 'paused'
        self.inspect_mode: bool = False
        self.connected: bool = False
        self._subscribers: set[Callable[[dict[str, Any]], Any]] = set()
        self.freeze = FreezeController(self)

    def state_dict(self) -> dict[str, Any]:
        return {
            "udid": self.udid,
            "app_id": self.app_id,
            "page_id": self.page_id,
            "enabled_domains": sorted(self.enabled_domains),
            "animations_paused": self.animations_paused,
            "js_state": self.js_state,
            "inspect_mode": self.inspect_mode,
            "connected": self.connected,
        }

    def subscribe(self, callback: Callable[[dict[str, Any]], Any]) -> Callable[[], None]:
        self._subscribers.add(callback)

        def _unsub() -> None:
            self._subscribers.discard(callback)

        return _unsub

    async def broadcast(self, event: dict[str, Any]) -> None:
        for cb in list(self._subscribers):
            try:
                res = cb(event)
                if asyncio.iscoroutine(res):
                    await res
            except Exception:
                logger.debug("Subscriber failed during event broadcast", exc_info=True)

    async def emit_state(self) -> None:
        await self.broadcast({"method": "H5DT.sessionState", "params": self.state_dict()})

    @abstractmethod
    async def connect(self) -> None:
        ...

    @abstractmethod
    async def close(self) -> None:
        ...

    @abstractmethod
    async def call(
        self, method: str, params: Optional[dict[str, Any]] = None, timeout: float = 12.0
    ) -> dict[str, Any]:
        ...

    async def ensure_domain(
        self, domain: str, params: Optional[dict[str, Any]] = None
    ) -> None:
        if domain in self.enabled_domains:
            return
        if domain == "DOM":
            # WebKit has no DOM.enable; calling DOM.getDocument activates DOM tracking.
            await self.call("DOM.getDocument", {"depth": 1})
            self.enabled_domains.add("DOM")
            await self.emit_state()
            return
        await self.call(f"{domain}.enable", params or {})

    async def handle_domain_lifecycle(self, method: str, params: dict[str, Any]) -> Optional[dict[str, Any]]:
        """Update tracked domain & debugger/animation state; returns immediate result if virtualized."""
        if method == "DOM.enable":
            if "DOM" not in self.enabled_domains:
                self.enabled_domains.add("DOM")
                await self.emit_state()
            return {}
        return None

    async def on_call_succeeded(self, method: str) -> None:
        domain, _, verb = method.partition(".")
        changed = False
        if verb == "enable" and domain not in self.enabled_domains:
            self.enabled_domains.add(domain)
            changed = True
            if domain == "Debugger":
                # WebKit disables breakpoints & debugger statements on Debugger.enable by default.
                try:
                    await self.call("Debugger.setBreakpointsActive", {"active": True})
                    await self.call("Debugger.setPauseOnDebuggerStatements", {"enabled": True})
                except Exception:
                    logger.debug("Post-Debugger.enable quirks setup failed", exc_info=True)
            elif domain == "Runtime":
                # Enable Inspector domain best-effort so Console inspect() events arrive.
                try:
                    await self.call("Inspector.enable", {})
                except Exception:
                    pass
        elif verb == "disable" and domain in self.enabled_domains:
            self.enabled_domains.discard(domain)
            if domain == "Debugger":
                self.js_state = "idle"
            changed = True
        elif method == "DOM.getDocument" and "DOM" not in self.enabled_domains:
            self.enabled_domains.add("DOM")
            changed = True
        elif method == "Debugger.resume":
            self.js_state = "idle"
            changed = True

        if changed:
            await self.emit_state()

    async def process_inbound_event(self, event: dict[str, Any]) -> None:
        method = event.get("method", "")
        if method in _NOISY_EVENTS:
            return
        if method == "Debugger.paused":
            self.js_state = "paused"
            await self.emit_state()
        elif method == "Debugger.resumed":
            self.js_state = "idle"
            await self.emit_state()
        elif method == "Animation.animationCreated" and self.animations_paused:
            anim = (event.get("params") or {}).get("animation") or {}
            anim_id = anim.get("animationId")
            if anim_id:
                asyncio.create_task(self._pause_single_animation(anim_id))
        elif method in ("Inspector.inspect", "DOM.inspect", "DOM.inspectNodeRequested"):
            logger.info("Inspect pick event received: %s", method)
            if self.inspect_mode:
                self.inspect_mode = False
                await self.emit_state()
        await self.broadcast(event)

    async def _pause_single_animation(self, animation_id: str) -> None:
        resolved = False
        try:
            res = await self.call(
                "Animation.resolveAnimation",
                {"animationId": animation_id, "objectGroup": "h5dt-freeze"},
                timeout=3.0,
            )
            obj_id = ((res.get("object") or {}).get("objectId")) if isinstance(res, dict) else None
            if obj_id:
                resolved = True
                await self.call(
                    "Runtime.callFunctionOn",
                    {
                        "objectId": obj_id,
                        "functionDeclaration": "function(){try{this.pause();}catch(_){}}",
                        "returnByValue": True,
                    },
                    timeout=3.0,
                )
        except Exception:
            pass
        finally:
            if resolved:
                try:
                    await self.call(
                        "Runtime.releaseObjectGroup",
                        {"objectGroup": "h5dt-freeze"},
                        timeout=3.0,
                    )
                except Exception:
                    pass


class RealWIPSession(BaseWIPSession):
    """Speaks native WebKit Inspector Protocol directly over pymobiledevice3's WebinspectorService."""

    def __init__(
        self,
        inspector: Any,
        app: Any,
        page: Any,
        *,
        on_disconnect: Optional[Callable[[], Any]] = None,
    ) -> None:
        super().__init__(
            udid=getattr(inspector.lockdown, "udid", ""),
            app_id=app.id_,
            page_id=page.id_,
        )
        self.inspector = inspector
        self.app = app
        self.page = page
        self._on_disconnect = on_disconnect
        self.session_id = str(uuid.uuid4()).upper()
        self.target_id: Optional[str] = None
        self._is_flat = str(getattr(getattr(page, "type_", ""), "value", "")) == "WIRTypeJavaScript"
        self._inner_msg_id = itertools.count(1)
        self._internal_nudge_id = itertools.count(1)
        self._pending: dict[int, tuple[asyncio.Future[dict[str, Any]], float]] = {}
        self._flat_pending: dict[int, int] = {}
        self._flat_ignored: set[int] = set()
        self._pump_task: Optional[asyncio.Task[None]] = None
        self._wake_task: Optional[asyncio.Task[None]] = None
        self._bg_tasks: set[asyncio.Task[Any]] = set()
        self._closed = False

    def _spawn_bg(self, coro: Any) -> asyncio.Task[Any]:
        task = asyncio.create_task(coro)
        self._bg_tasks.add(task)
        task.add_done_callback(self._bg_tasks.discard)
        return task

    async def connect(self) -> None:
        if self.connected:
            return
        await self.inspector.setup_inspector_socket(self.session_id, self.app.id_, self.page.id_)
        if not self._is_flat:
            events = self.inspector.session_events(self.session_id)
            deadline = asyncio.get_running_loop().time() + 15.0
            while asyncio.get_running_loop().time() < deadline:
                if events:
                    ev = events.popleft()
                    if ev.get("method") == "Target.targetCreated":
                        info = (ev.get("params") or {}).get("targetInfo") or {}
                        if info.get("type", "page") == "page" and not info.get("isProvisional", False):
                            self.target_id = info.get("targetId")
                            break
                await asyncio.sleep(_IDLE_POLL_INTERVAL)
            if not self.target_id:
                await self.inspector.teardown_inspector_socket(self.session_id, self.app.id_, self.page.id_)
                raise WIPError(
                    "Timed out waiting for WebKit inspection target (check if another Safari Web Inspector is attached)"
                )

        self.connected = True
        self._pump_task = asyncio.create_task(self._pump_loop(), name=f"wip-pump-{self.session_id[:8]}")
        # Complete WebKit frontend initialization handshake on page targets.
        try:
            await self._send_raw_to_target("Inspector.initialized", {}, track_id=False)
        except Exception:
            pass
        await self.emit_state()

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        self.connected = False
        if "Runtime" in self.enabled_domains:
            with contextlib.suppress(Exception):
                await asyncio.wait_for(
                    self.call("Runtime.releaseObjectGroup", {"objectGroup": "console"}, timeout=1.0),
                    timeout=1.2,
                )
        for task in (self._pump_task, self._wake_task, *list(self._bg_tasks)):
            if task and not task.done():
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task
        for req_id, (fut, _) in list(self._pending.items()):
            if not fut.done():
                fut.set_exception(WIPError("Session closed"))
            self._pending.pop(req_id, None)
        await self._drain_wir_results()
        with contextlib.suppress(Exception):
            await self.inspector.teardown_inspector_socket(self.session_id, self.app.id_, self.page.id_)
        await self.emit_state()

    async def call(
        self, method: str, params: Optional[dict[str, Any]] = None, timeout: float = 12.0
    ) -> dict[str, Any]:
        if not self.connected or self._closed:
            raise WIPError("WIP session is not connected")
        params = dict(params or {})

        # Virtualize DOM.enable since WebKit has no DOM.enable method
        virtual = await self.handle_domain_lifecycle(method, params)
        if virtual is not None:
            return virtual

        # Keep Network.enable clean of Chrome-only parameters
        if method == "Network.enable":
            params = {}

        req_id = next(self._inner_msg_id)
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[dict[str, Any]] = loop.create_future()
        self._pending[req_id] = (fut, loop.time())

        if self._wake_task is None or self._wake_task.done():
            self._wake_task = asyncio.create_task(self._wake_late_replies())

        try:
            await self._send_raw_to_target(method, params, req_id=req_id, track_id=True)
            result = await asyncio.wait_for(fut, timeout=timeout)
        except asyncio.TimeoutError as exc:
            self._pending.pop(req_id, None)
            raise WIPError(f"WIP command timed out: {method}") from exc
        except BaseException:
            self._pending.pop(req_id, None)
            raise

        await self.on_call_succeeded(method)
        return result

    async def _send_raw_to_target(
        self,
        method: str,
        params: dict[str, Any],
        *,
        req_id: Optional[int] = None,
        track_id: bool = True,
    ) -> None:
        inner: dict[str, Any] = {"method": method, "params": params}
        if req_id is not None:
            inner["id"] = req_id
        elif track_id:
            inner["id"] = next(self._inner_msg_id)
        else:
            inner["id"] = -next(self._internal_nudge_id)

        if self._is_flat or self.target_id is None:
            wire = dict(inner)
            wire_id = next(_FLAT_WIRE_IDS)
            if track_id and "id" in inner:
                self._flat_pending[wire_id] = inner["id"]
            else:
                self._flat_ignored.add(wire_id)
            wire["id"] = wire_id
            await self.inspector.send_socket_data(self.session_id, self.app.id_, self.page.id_, wire)
            return

        outer_id = next(_OUTER_WIRE_IDS) % 0x3FFFFFFF or 1
        await self.inspector.send_socket_data(
            self.session_id,
            self.app.id_,
            self.page.id_,
            {
                "id": outer_id,
                "method": "Target.sendMessageToTarget",
                "params": {
                    "targetId": self.target_id,
                    "message": json.dumps(inner),
                },
            },
        )

    async def _nudge_target(self) -> None:
        if not self.connected or self._closed:
            return
        try:
            if "Debugger" in self.enabled_domains:
                await self._send_raw_to_target(
                    "Debugger.setBreakpointsActive", {"active": True}, req_id=0x7F000001, track_id=False
                )
            else:
                await self._send_raw_to_target(
                    "Inspector.enable", {}, req_id=0x7F000002, track_id=False
                )
        except Exception:
            pass

    async def _wake_late_replies(self) -> None:
        try:
            while self._pending and self.connected and not self._closed:
                await asyncio.sleep(_REPLY_WAKE_TICK)
                now = asyncio.get_running_loop().time()
                for req_id, (fut, sent_at) in list(self._pending.items()):
                    if fut.done() or now - sent_at > _REPLY_WAKE_MAX_AGE:
                        continue
                    if now - sent_at >= _REPLY_WAKE_INTERVAL:
                        await self._nudge_target()
                        break
        except asyncio.CancelledError:
            return

    async def _drain_wir_results(self) -> None:
        results: dict[int, Any] = self.inspector.wir_message_results
        for wire_id in list(results.keys()):
            if wire_id in self._flat_pending:
                orig_id = self._flat_pending.pop(wire_id)
                msg = results.pop(wire_id)
                msg["id"] = orig_id
                self._resolve_message(msg)
            elif wire_id in self._flat_ignored:
                self._flat_ignored.discard(wire_id)
                results.pop(wire_id, None)
            elif wire_id < 0x40000000:
                results.pop(wire_id, None)

    async def _pump_loop(self) -> None:
        try:
            while not self._closed:
                if not getattr(self.inspector, "is_connected", True):
                    self.connected = False
                    await self.broadcast({"method": "H5DT.disconnected", "params": {"reason": "Device connection lost"}})
                    if self._on_disconnect:
                        self._on_disconnect()
                    return

                await self._drain_wir_results()

                events = self.inspector.session_events(self.session_id)
                while events:
                    ev = events.popleft()
                    await self._handle_session_event(ev)

                await self._drain_wir_results()
                await asyncio.sleep(_IDLE_POLL_INTERVAL)
        except asyncio.CancelledError:
            return
        except Exception:
            logger.exception("Error in RealWIPSession pump loop")
            self.connected = False
            await self.broadcast({"method": "H5DT.disconnected", "params": {"reason": "Session pump error"}})

    async def _handle_session_event(self, ev: dict[str, Any]) -> None:
        method = ev.get("method", "")
        if method == "Target.dispatchMessageFromTarget":
            raw = (ev.get("params") or {}).get("message", "{}")
            try:
                inner = json.loads(raw) if isinstance(raw, str) else raw
            except ValueError:
                return
            if "id" in inner:
                self._resolve_message(inner)
            else:
                await self.process_inbound_event(inner)
            return

        if method == "Target.targetCreated":
            info = (ev.get("params") or {}).get("targetInfo") or {}
            if info.get("type", "page") == "page" and not info.get("isProvisional", False):
                new_tid = info.get("targetId")
                if new_tid and new_tid != self.target_id:
                    self.target_id = new_tid
                    self._spawn_bg(self._replay_domains())
            return

        if method == "Target.didCommitProvisionalTarget":
            new_tid = (ev.get("params") or {}).get("newTargetId")
            if new_tid and new_tid != self.target_id:
                self.target_id = new_tid
                self._spawn_bg(self._replay_domains())
            return

        if method == "Target.targetDestroyed":
            destroyed_id = (ev.get("params") or {}).get("targetId")
            if destroyed_id == self.target_id:
                for req_id, (fut, _) in list(self._pending.items()):
                    if not fut.done():
                        fut.set_exception(WIPError("Inspected target navigated or closed"))
                    self._pending.pop(req_id, None)
                await self.process_inbound_event({"method": "DOM.documentUpdated", "params": {}})
            return

        if "id" in ev:
            self._resolve_message(ev)
        else:
            await self.process_inbound_event(ev)

    def _resolve_message(self, msg: dict[str, Any]) -> None:
        req_id = msg.get("id")
        if req_id is None:
            return
        item = self._pending.pop(req_id, None)
        if item is None:
            return
        fut, _ = item
        if fut.done():
            return
        if "error" in msg and msg["error"]:
            err = msg["error"]
            message = err.get("message") if isinstance(err, dict) else str(err)
            if isinstance(message, str) and message.endswith("domain already enabled"):
                fut.set_result({})
                return
            fut.set_exception(WIPError(message or str(err)))
        else:
            fut.set_result(msg.get("result") or {})

    async def _replay_domains(self) -> None:
        """Re-enable active domains after a cross-site provisional target commit."""
        domains = sorted(self.enabled_domains)
        self.enabled_domains.clear()
        for domain in domains:
            try:
                await self.ensure_domain(domain)
            except Exception:
                logger.debug("Failed to replay domain %s after target commit", domain, exc_info=True)
        await self.emit_state()
