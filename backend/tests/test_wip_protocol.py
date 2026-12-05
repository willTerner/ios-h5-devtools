from __future__ import annotations

import json
from collections import deque
from types import SimpleNamespace
from typing import Any

import pytest

from app.wip_session import RealWIPSession


class FakeInspector:
    """In-memory mock of pymobiledevice3 WebinspectorService."""

    def __init__(self) -> None:
        self.lockdown = SimpleNamespace(udid="FAKE-UDID-27-2")
        self.is_connected = True
        self.wir_message_results: dict[int, Any] = {}
        self._events: dict[str, deque[dict[str, Any]]] = {}
        self.sent_packets: list[dict[str, Any]] = []
        self.teardown_called = False

    def session_events(self, session_id: str) -> deque[dict[str, Any]]:
        return self._events.setdefault(session_id, deque())

    async def setup_inspector_socket(self, session_id: str, app_id: str, page_id: int) -> None:
        self.session_events(session_id).append(
            {
                "method": "Target.targetCreated",
                "params": {"targetInfo": {"targetId": "page-1", "type": "page"}},
            }
        )

    async def teardown_inspector_socket(self, session_id: str, app_id: str, page_id: int) -> None:
        self.teardown_called = True

    async def send_socket_data(
        self, session_id: str, app_id: str, page_id: int, data: dict[str, Any]
    ) -> None:
        self.sent_packets.append(data)
        outer_id = data.get("id")
        if outer_id is not None:
            self.wir_message_results[outer_id] = {"id": outer_id, "result": {}}

        if data.get("method") != "Target.sendMessageToTarget":
            return

        target_id = data["params"]["targetId"]
        inner = json.loads(data["params"]["message"])
        method = inner["method"]
        req_id = inner["id"]

        if method == "Inspector.initialized":
            return

        if method == "Runtime.evaluate":
            reply = {"id": req_id, "result": {"result": {"type": "number", "value": 42}}}
        elif method == "DOM.getDocument":
            reply = {"id": req_id, "result": {"root": {"nodeId": 1, "nodeName": "#document"}}}
        elif method == "Animation.resolveAnimation":
            reply = {
                "id": req_id,
                "result": {
                    "object": {
                        "type": "object",
                        "className": "CSSAnimation",
                        "objectId": f"anim-obj-{inner.get('params', {}).get('animationId', '1')}",
                    }
                },
            }
        else:
            reply = {"id": req_id, "result": {}}

        self.session_events(session_id).append(
            {
                "method": "Target.dispatchMessageFromTarget",
                "params": {"targetId": target_id, "message": json.dumps(reply)},
            }
        )


@pytest.mark.asyncio
async def test_real_wip_session_multiplexing_and_lazy_domains() -> None:
    inspector = FakeInspector()
    app = SimpleNamespace(id_="PID:100")
    page = SimpleNamespace(id_=1, type_=SimpleNamespace(value="WIRTypeWebPage"))

    sess = RealWIPSession(inspector, app, page)
    await sess.connect()
    assert sess.target_id == "page-1"
    assert sess.enabled_domains == set()

    # DOM.enable is virtualized cleanly without throwing on WebKit
    assert await sess.call("DOM.enable", {}) == {}
    assert "DOM" in sess.enabled_domains
    assert "Network" not in sess.enabled_domains
    assert "Debugger" not in sess.enabled_domains

    # Debugger.enable automatically configures WebKit breakpoints & debugger statements
    await sess.ensure_domain("Debugger")
    sent_inner_methods = [
        json.loads(pkt["params"]["message"])["method"]
        for pkt in inspector.sent_packets
        if pkt.get("method") == "Target.sendMessageToTarget"
    ]
    assert "Debugger.enable" in sent_inner_methods
    assert "Debugger.setBreakpointsActive" in sent_inner_methods
    assert "Debugger.setPauseOnDebuggerStatements" in sent_inner_methods

    # Target.didCommitProvisionalTarget replays active domains without deadlocking _pump_loop
    inspector.session_events(sess.session_id).append(
        {
            "method": "Target.didCommitProvisionalTarget",
            "params": {"oldTargetId": "page-1", "newTargetId": "page-2"},
        }
    )
    res = await sess.call("Runtime.evaluate", {"expression": "21 * 2"})
    assert res["result"]["value"] == 42
    assert sess.target_id == "page-2"

    # Give background domain replay a tick to finish, then verify outer acks drained cleanly
    import asyncio
    await asyncio.sleep(0.02)
    assert len(inspector.wir_message_results) == 0

    await sess.close()
    assert inspector.teardown_called is True


@pytest.mark.asyncio
async def test_inspect_mode_enables_inspector_and_resets_on_pick() -> None:
    import asyncio

    inspector = FakeInspector()
    app = SimpleNamespace(id_="PID:100")
    page = SimpleNamespace(id_=1, type_=SimpleNamespace(value="WIRTypeWebPage"))

    sess = RealWIPSession(inspector, app, page)
    await sess.connect()

    seen: list[dict[str, Any]] = []
    unsub = sess.subscribe(lambda ev: seen.append(ev))

    res = await sess.freeze.set_inspect_mode(True)
    assert res == {"inspect_mode": True}
    assert sess.inspect_mode is True
    assert "DOM" in sess.enabled_domains
    assert "Inspector" in sess.enabled_domains

    sent_inner_methods = [
        json.loads(pkt["params"]["message"])["method"]
        for pkt in inspector.sent_packets
        if pkt.get("method") == "Target.sendMessageToTarget"
    ]
    assert "Inspector.enable" in sent_inner_methods
    assert "DOM.setInspectModeEnabled" in sent_inner_methods

    inspector.session_events(sess.session_id).append(
        {
            "method": "Target.dispatchMessageFromTarget",
            "params": {
                "targetId": "page-1",
                "message": json.dumps(
                    {
                        "method": "Inspector.inspect",
                        "params": {
                            "object": {
                                "type": "object",
                                "subtype": "node",
                                "objectId": "obj-1",
                            },
                            "hints": {},
                        },
                    }
                ),
            },
        }
    )

    for _ in range(50):
        if not sess.inspect_mode and any(ev.get("method") == "Inspector.inspect" for ev in seen):
            break
        await asyncio.sleep(0.01)

    assert sess.inspect_mode is False
    inspect_evs = [ev for ev in seen if ev.get("method") == "Inspector.inspect"]
    assert len(inspect_evs) == 1
    assert inspect_evs[0]["params"]["object"]["objectId"] == "obj-1"

    state_evs = [ev for ev in seen if ev.get("method") == "H5DT.sessionState"]
    assert state_evs and state_evs[-1]["params"]["inspect_mode"] is False

    unsub()
    await sess.close()


@pytest.mark.asyncio
async def test_pause_single_animation_uses_resolve_animation_not_set_paused() -> None:
    import asyncio

    inspector = FakeInspector()
    app = SimpleNamespace(id_="PID:100")
    page = SimpleNamespace(id_=1, type_=SimpleNamespace(value="WIRTypeWebPage"))

    sess = RealWIPSession(inspector, app, page)
    await sess.connect()

    sess.animations_paused = True
    inspector.session_events(sess.session_id).append(
        {
            "method": "Target.dispatchMessageFromTarget",
            "params": {
                "targetId": "page-1",
                "message": json.dumps(
                    {
                        "method": "Animation.animationCreated",
                        "params": {"animation": {"animationId": "anim-42", "cssAnimationName": "spin"}},
                    }
                ),
            },
        }
    )

    for _ in range(50):
        sent_methods = [
            json.loads(pkt["params"]["message"])["method"]
            for pkt in inspector.sent_packets
            if pkt.get("method") == "Target.sendMessageToTarget"
        ]
        if "Runtime.releaseObjectGroup" in sent_methods:
            break
        await asyncio.sleep(0.01)

    sent_packets = [
        json.loads(pkt["params"]["message"])
        for pkt in inspector.sent_packets
        if pkt.get("method") == "Target.sendMessageToTarget"
    ]
    sent_methods = [pkt["method"] for pkt in sent_packets]
    assert "Animation.resolveAnimation" in sent_methods
    assert "Runtime.callFunctionOn" in sent_methods
    assert "Runtime.releaseObjectGroup" in sent_methods
    assert "Animation.setPaused" not in sent_methods

    call_fn = next(pkt for pkt in sent_packets if pkt["method"] == "Runtime.callFunctionOn")
    assert call_fn["params"]["objectId"] == "anim-obj-anim-42"
    assert "this.pause()" in call_fn["params"]["functionDeclaration"]

    await sess.close()
