"""Realistic offline mock WIP session for automated tests and local UI preview."""

from __future__ import annotations

import copy
import json
import re
import time
from typing import Any, Optional

from .wip_session import BaseWIPSession, WIPError

MOCK_DEVICE_INFO: dict[str, Any] = {
    "udid": "MOCK-IPHONE-27-2",
    "name": "iPhone 17 Pro (Mock)",
    "device_class": "iPhone",
    "ios_version": "27.2",
    "connection_type": "mock",
    "ready": True,
}

MOCK_TARGETS: list[dict[str, Any]] = [
    {
        "udid": "MOCK-IPHONE-27-2",
        "app_id": "PID:4821",
        "app_name": "TestApp (Debug)",
        "bundle_id": "com.example.TestApp",
        "page_id": 1,
        "title": "H5 Animation & Store Demo",
        "url": "https://h5.example.test/store?env=qa",
        "type": "WIRTypeWebPage",
    },
    {
        "udid": "MOCK-IPHONE-27-2",
        "app_id": "PID:4821",
        "app_name": "TestApp (Debug)",
        "bundle_id": "com.example.TestApp",
        "page_id": 2,
        "title": "Checkout WebView",
        "url": "https://h5.example.test/checkout",
        "type": "WIRTypeWebPage",
    },
]

_SAMPLE_APP_JS = """// https://h5.example.test/app.js
const appState = { version: '2.4.0', user: 'qa-tester', cartCount: 2 };

function addToCart(sku) {
  appState.cartCount += 1;
  fetch('/api/cart/sync', { method: 'POST', body: JSON.stringify({ sku }) });
  return appState.cartCount;
}

document.getElementById('buy-btn')?.addEventListener('click', () => {
  const total = addToCart('SKU-2026');
  console.log('Cart updated:', total);
});
"""

_SAMPLE_ANIM_JS = """// https://h5.example.test/anim.js
let frame = 0;
function renderHero(dt) {
  const progress = (frame % 120) / 120;
  const el = document.querySelector('.spinner');
  if (el) el.style.transform = `rotate(${progress * 360}deg)`;
}

function tickAnimation(ts) {
  frame += 1;
  renderHero(16.6);
  requestAnimationFrame(tickAnimation);
}
requestAnimationFrame(tickAnimation);
"""


def _parse_css_text(text: str) -> list[dict[str, Any]]:
    props: list[dict[str, Any]] = []
    for raw in text.split(";"):
        part = raw.strip()
        if not part or ":" not in part:
            continue
        name, _, val = part.partition(":")
        props.append(
            {
                "name": name.strip(),
                "value": val.strip(),
                "text": f"{name.strip()}: {val.strip()};",
                "parsedOk": True,
                "status": "active",
            }
        )
    return props


class MockWIPSession(BaseWIPSession):
    """In-memory simulation of an iOS 27.2 WKWebView WIP session."""

    def __init__(self, udid: str, app_id: str, page_id: int) -> None:
        super().__init__(udid, app_id, page_id)
        self.call_history: list[str] = []
        self._page_title = "H5 Animation & Store Demo" if page_id == 1 else "Checkout WebView"
        self._page_url = (
            "https://h5.example.test/store?env=qa"
            if page_id == 1
            else "https://h5.example.test/checkout"
        )
        self._highlighted_node: Optional[int] = None
        self._breakpoints: dict[str, dict[str, Any]] = {}
        self._bp_seq = 1
        self._obj_seq = 1
        self._objects: dict[str, list[dict[str, Any]]] = {}
        self._paused_line = 12
        self._dom_root = self._build_initial_dom()
        self._styles_by_node = self._build_initial_styles()
        self._network_bodies = {
            "req-1": '{"items":[{"id":"SKU-2026","title":"Pro Earbuds","price":199}]}',
            "req-2": '{"ok":true,"cartCount":2,"currency":"CNY"}',
        }
        self._mock_anim_rate: float = 1.0
        self._mock_anim_all_paused: bool = False
        self._mock_anim_capturing: bool = True
        self._mock_anim_installed: bool = False
        self._mock_animations: list[dict[str, Any]] = self._build_initial_animations()

    def _build_initial_animations(self) -> list[dict[str, Any]]:
        return [
            {
                "id": "a1",
                "name": "spin",
                "type": "CSSAnimation",
                "playState": "running",
                "playbackRate": 1.0,
                "baseRate": 1.0,
                "delay": 0.0,
                "endDelay": 0.0,
                "duration": 1200.0,
                "iterations": "Infinity",
                "isInfinite": True,
                "direction": "normal",
                "easing": "linear",
                "fill": "none",
                "startTime": 1000.0,
                "currentTime": 360.0,
                "progress": 0.3,
                "currentIteration": 0,
                "timelineTime": 1360.0,
                "capturedAt": 1000.0,
                "initial": True,
                "targetNodeId": 10,
                "targetLabel": "div.spinner",
                "targetTag": "div",
                "targetId": "",
                "targetClass": "spinner",
                "targetConnected": True,
                "keyframes": [
                    {"offset": 0, "easing": "linear", "props": {"transform": "rotate(0deg)"}},
                    {"offset": 1, "easing": "linear", "props": {"transform": "rotate(360deg)"}},
                ],
            },
            {
                "id": "a2",
                "name": "transform",
                "type": "CSSTransition",
                "playState": "running",
                "playbackRate": 1.0,
                "baseRate": 1.0,
                "delay": 80.0,
                "endDelay": 0.0,
                "duration": 420.0,
                "iterations": 1,
                "isInfinite": False,
                "direction": "normal",
                "easing": "cubic-bezier(0.22, 1, 0.36, 1)",
                "fill": "both",
                "startTime": 1040.0,
                "currentTime": 210.0,
                "progress": 0.3095,
                "currentIteration": 0,
                "timelineTime": 1250.0,
                "capturedAt": 1040.0,
                "initial": False,
                "targetNodeId": 11,
                "targetLabel": "button#buy-btn.btn.primary",
                "targetTag": "button",
                "targetId": "buy-btn",
                "targetClass": "btn primary",
                "targetConnected": True,
                "keyframes": [
                    {
                        "offset": 0,
                        "easing": "cubic-bezier(0.22, 1, 0.36, 1)",
                        "props": {"transform": "translateY(8px)", "opacity": "0.6"},
                    },
                    {
                        "offset": 1,
                        "easing": "cubic-bezier(0.22, 1, 0.36, 1)",
                        "props": {"transform": "translateY(0px)", "opacity": "1"},
                    },
                ],
            },
            {
                "id": "a3",
                "name": "hero-enter",
                "type": "WebAnimation",
                "playState": "running",
                "playbackRate": 1.0,
                "baseRate": 1.0,
                "delay": 0.0,
                "endDelay": 0.0,
                "duration": 600.0,
                "iterations": 1,
                "isInfinite": False,
                "direction": "normal",
                "easing": "ease-out",
                "fill": "forwards",
                "startTime": 1000.0,
                "currentTime": 300.0,
                "progress": 0.5,
                "currentIteration": 0,
                "timelineTime": 1300.0,
                "capturedAt": 1000.0,
                "initial": False,
                "targetNodeId": 7,
                "targetLabel": "main#app.hero",
                "targetTag": "main",
                "targetId": "app",
                "targetClass": "hero",
                "targetConnected": True,
                "keyframes": [
                    {
                        "offset": 0,
                        "easing": "ease-out",
                        "props": {"opacity": "0", "transform": "scale(0.96)"},
                    },
                    {
                        "offset": 0.6,
                        "easing": "ease-out",
                        "props": {"opacity": "0.9", "transform": "scale(1.01)"},
                    },
                    {
                        "offset": 1,
                        "easing": "ease-out",
                        "props": {"opacity": "1", "transform": "scale(1)"},
                    },
                ],
            },
        ]

    def _mock_anim_snapshot(self) -> dict[str, Any]:
        anims = []
        for a in self._mock_animations:
            item = copy.deepcopy(a)
            item.pop("targetNodeId", None)
            anims.append(item)
        return {
            "rate": self._mock_anim_rate,
            "allPaused": self._mock_anim_all_paused,
            "capturing": self._mock_anim_capturing,
            "now": round(time.monotonic() * 1000.0, 2),
            "animations": anims,
        }

    def _recompute_mock_progress(self, anim: dict[str, Any]) -> None:
        dur = float(anim.get("duration") or 0.0)
        delay = float(anim.get("delay") or 0.0)
        ct = anim.get("currentTime")
        if ct is None or dur <= 0:
            anim["progress"] = 0.0
            anim["currentIteration"] = 0
            return
        local = float(ct) - delay
        if local < 0:
            anim["progress"] = 0.0
            anim["currentIteration"] = 0
            return
        if anim.get("isInfinite"):
            iters = int(local // dur)
            anim["currentIteration"] = iters
            anim["progress"] = (local % dur) / dur
        else:
            max_iters = float(anim.get("iterations") or 1)
            total = dur * max_iters
            clamped = min(local, total)
            if clamped >= total and total > 0:
                anim["currentIteration"] = max(0, int(max_iters) - 1)
                anim["progress"] = 1.0
            else:
                anim["currentIteration"] = int(clamped // dur)
                anim["progress"] = (clamped % dur) / dur

    def _build_initial_dom(self) -> dict[str, Any]:
        return {
            "nodeId": 1,
            "nodeType": 9,
            "nodeName": "#document",
            "childNodeCount": 1,
            "children": [
                {
                    "nodeId": 2,
                    "nodeType": 1,
                    "nodeName": "HTML",
                    "localName": "html",
                    "attributes": ["lang", "zh-CN"],
                    "childNodeCount": 2,
                    "children": [
                        {
                            "nodeId": 3,
                            "nodeType": 1,
                            "nodeName": "HEAD",
                            "localName": "head",
                            "attributes": [],
                            "childNodeCount": 1,
                            "children": [
                                {
                                    "nodeId": 4,
                                    "nodeType": 1,
                                    "nodeName": "TITLE",
                                    "localName": "title",
                                    "attributes": [],
                                    "childNodeCount": 1,
                                    "children": [
                                        {
                                            "nodeId": 5,
                                            "nodeType": 3,
                                            "nodeName": "#text",
                                            "nodeValue": self._page_title,
                                        }
                                    ],
                                }
                            ],
                        },
                        {
                            "nodeId": 6,
                            "nodeType": 1,
                            "nodeName": "BODY",
                            "localName": "body",
                            "attributes": ["class", "theme-dark"],
                            "childNodeCount": 1,
                            "children": [
                                {
                                    "nodeId": 7,
                                    "nodeType": 1,
                                    "nodeName": "MAIN",
                                    "localName": "main",
                                    "attributes": ["id", "app", "class", "hero"],
                                    "childNodeCount": 3,
                                    "children": [
                                        {
                                            "nodeId": 8,
                                            "nodeType": 1,
                                            "nodeName": "H1",
                                            "localName": "h1",
                                            "attributes": ["class", "title"],
                                            "childNodeCount": 1,
                                            "children": [
                                                {
                                                    "nodeId": 9,
                                                    "nodeType": 3,
                                                    "nodeName": "#text",
                                                    "nodeValue": self._page_title,
                                                }
                                            ],
                                        },
                                        {
                                            "nodeId": 10,
                                            "nodeType": 1,
                                            "nodeName": "DIV",
                                            "localName": "div",
                                            "attributes": [
                                                "class",
                                                "spinner",
                                                "style",
                                                "width: 48px; height: 48px; animation: spin 1.2s linear infinite;",
                                            ],
                                            "childNodeCount": 0,
                                            "children": [],
                                        },
                                        {
                                            "nodeId": 11,
                                            "nodeType": 1,
                                            "nodeName": "BUTTON",
                                            "localName": "button",
                                            "attributes": [
                                                "id",
                                                "buy-btn",
                                                "class",
                                                "btn primary",
                                                "style",
                                                "background-color: #0071e3; color: #ffffff;",
                                            ],
                                            "childNodeCount": 1,
                                            "children": [
                                                {
                                                    "nodeId": 12,
                                                    "nodeType": 3,
                                                    "nodeName": "#text",
                                                    "nodeValue": "立即购买 ¥199",
                                                }
                                            ],
                                        },
                                    ],
                                }
                            ],
                        },
                    ],
                }
            ],
        }

    def _build_initial_styles(self) -> dict[int, dict[str, Any]]:
        return {
            7: {
                "inline": "padding: 16px; display: flex; flex-direction: column; gap: 12px;",
                "rules": [
                    {
                        "selector": ".hero",
                        "styleSheetId": "ss-1",
                        "ordinal": 1,
                        "text": "background: #0f172a; color: #f8fafc; border-radius: 12px;",
                    }
                ],
            },
            10: {
                "inline": "width: 48px; height: 48px; animation: spin 1.2s linear infinite;",
                "rules": [
                    {
                        "selector": ".spinner",
                        "styleSheetId": "ss-1",
                        "ordinal": 2,
                        "text": "border: 3px solid #38bdf8; border-top-color: transparent; border-radius: 50%;",
                    }
                ],
            },
            11: {
                "inline": "background-color: #0071e3; color: #ffffff;",
                "rules": [
                    {
                        "selector": ".btn.primary",
                        "styleSheetId": "ss-1",
                        "ordinal": 3,
                        "text": "padding: 10px 18px; border-radius: 8px; font-weight: 600; border: none;",
                    }
                ],
            },
        }

    def _find_node(self, node_id: int, cur: Optional[dict[str, Any]] = None) -> Optional[dict[str, Any]]:
        cur = cur or self._dom_root
        if cur.get("nodeId") == node_id:
            return cur
        for child in cur.get("children") or []:
            found = self._find_node(node_id, child)
            if found is not None:
                return found
        return None

    def _find_parent_and_node(
        self, node_id: int, cur: Optional[dict[str, Any]] = None
    ) -> tuple[Optional[dict[str, Any]], Optional[dict[str, Any]]]:
        cur = cur or self._dom_root
        for child in cur.get("children") or []:
            if child.get("nodeId") == node_id:
                return cur, child
            p, n = self._find_parent_and_node(node_id, child)
            if n is not None:
                return p, n
        return None, None

    async def connect(self) -> None:
        self.connected = True
        await self.emit_state()

    async def close(self) -> None:
        self.connected = False
        await self.emit_state()

    async def call(
        self, method: str, params: Optional[dict[str, Any]] = None, timeout: float = 12.0
    ) -> dict[str, Any]:
        if not self.connected:
            raise WIPError("Mock session not connected")
        params = dict(params or {})
        self.call_history.append(method)

        virtual = await self.handle_domain_lifecycle(method, params)
        if virtual is not None:
            return virtual

        result = await self._dispatch(method, params)
        await self.on_call_succeeded(method)
        return result

    async def _dispatch(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        # Enable / Disable
        if method in {
            "CSS.enable",
            "CSS.disable",
            "Runtime.enable",
            "Runtime.disable",
            "Animation.disable",
            "Inspector.enable",
            "Debugger.disable",
            "Debugger.setBreakpointsActive",
            "Debugger.setPauseOnDebuggerStatements",
            "Debugger.setPauseOnExceptions",
            "Network.disable",
        }:
            return {}

        if method == "Animation.enable":
            await self.process_inbound_event(
                {
                    "method": "Animation.animationCreated",
                    "params": {
                        "animation": {
                            "animationId": "mock-anim-a1",
                            "cssAnimationName": "spin",
                        }
                    },
                }
            )
            return {}

        if method == "Animation.requestEffectTarget":
            aid = str(params.get("animationId", ""))
            short = aid.removeprefix("mock-anim-")
            match = next((a for a in self._mock_animations if a["id"] == short), None)
            if match is None:
                raise WIPError(f"Missing animation for given animationId: {aid}")
            return {"effectTarget": {"nodeId": int(match["targetNodeId"])}}

        if method == "Animation.resolveAnimation":
            aid = str(params.get("animationId", ""))
            short = aid.removeprefix("mock-anim-")
            match = next((a for a in self._mock_animations if a["id"] == short), None)
            if match is None:
                raise WIPError(f"Missing animation for given animationId: {aid}")
            return {
                "object": {
                    "type": "object",
                    "className": match["type"],
                    "description": match["type"],
                    "objectId": f"mock-anim-obj-{match['id']}",
                }
            }

        if method == "Runtime.callFunctionOn":
            return {"result": {"type": "undefined"}}

        if method == "DOM.getDocument":
            return {"root": copy.deepcopy(self._dom_root)}

        if method == "DOM.requestChildNodes":
            nid = int(params.get("nodeId", 1))
            node = self._find_node(nid)
            if node is not None:
                await self.process_inbound_event(
                    {
                        "method": "DOM.setChildNodes",
                        "params": {
                            "parentId": nid,
                            "nodes": copy.deepcopy(node.get("children") or []),
                        },
                    }
                )
            return {}

        if method == "DOM.setAttributeValue":
            nid = int(params["nodeId"])
            name = str(params["name"])
            value = str(params["value"])
            node = self._find_node(nid)
            if node is None:
                raise WIPError(f"Node {nid} not found")
            attrs = list(node.get("attributes") or [])
            updated = False
            for i in range(0, len(attrs), 2):
                if attrs[i] == name:
                    attrs[i + 1] = value
                    updated = True
                    break
            if not updated:
                attrs.extend([name, value])
            node["attributes"] = attrs
            if name == "style":
                self._styles_by_node.setdefault(nid, {"inline": "", "rules": []})["inline"] = value
            await self.process_inbound_event(
                {
                    "method": "DOM.attributeModified",
                    "params": {"nodeId": nid, "name": name, "value": value},
                }
            )
            return {}

        if method == "DOM.removeAttribute":
            nid = int(params["nodeId"])
            name = str(params["name"])
            node = self._find_node(nid)
            if node is None:
                raise WIPError(f"Node {nid} not found")
            attrs = list(node.get("attributes") or [])
            next_attrs: list[str] = []
            for i in range(0, len(attrs), 2):
                if attrs[i] != name:
                    next_attrs.extend([attrs[i], attrs[i + 1]])
            node["attributes"] = next_attrs
            if name == "style" and nid in self._styles_by_node:
                self._styles_by_node[nid]["inline"] = ""
            await self.process_inbound_event(
                {"method": "DOM.attributeRemoved", "params": {"nodeId": nid, "name": name}}
            )
            return {}

        if method == "DOM.removeNode":
            nid = int(params["nodeId"])
            parent, node = self._find_parent_and_node(nid)
            if parent and node:
                parent["children"] = [c for c in parent["children"] if c["nodeId"] != nid]
                parent["childNodeCount"] = len(parent["children"])
                await self.process_inbound_event(
                    {
                        "method": "DOM.childNodeRemoved",
                        "params": {"parentNodeId": parent["nodeId"], "nodeId": nid},
                    }
                )
            return {}

        if method == "DOM.highlightNode":
            self._highlighted_node = int(params.get("nodeId", 0))
            return {}

        if method == "DOM.hideHighlight":
            self._highlighted_node = None
            return {}

        if method == "DOM.setInspectModeEnabled":
            self.inspect_mode = bool(params.get("enabled", False))
            await self.emit_state()
            return {}

        if method == "DOM.resolveNode":
            nid = int(params["nodeId"])
            node = self._find_node(nid)
            if node is None:
                raise WIPError(f"Node {nid} not found")
            return {
                "object": {
                    "type": "object",
                    "subtype": "node",
                    "objectId": f"mock-node-{nid}",
                }
            }

        if method == "DOM.requestNode":
            object_id = str(params.get("objectId", ""))
            if not object_id.startswith("mock-node-"):
                raise WIPError(f"Unknown mock objectId: {object_id}")
            try:
                nid = int(object_id.removeprefix("mock-node-"))
            except ValueError as exc:
                raise WIPError(f"Invalid mock objectId: {object_id}") from exc
            if self._find_node(nid) is None:
                raise WIPError(f"Node {nid} not found")
            return {"nodeId": nid}

        if method == "CSS.getInlineStylesForNode":
            nid = int(params["nodeId"])
            entry = self._styles_by_node.get(nid, {"inline": ""})
            return {
                "inlineStyle": {
                    "styleId": {"styleSheetId": f"inline-{nid}", "ordinal": 0},
                    "cssText": entry["inline"],
                    "cssProperties": _parse_css_text(entry["inline"]),
                }
            }

        if method == "CSS.getMatchedStylesForNode":
            nid = int(params["nodeId"])
            entry = self._styles_by_node.get(nid, {"inline": "", "rules": []})
            matched = []
            for rule in entry.get("rules", []):
                matched.append(
                    {
                        "rule": {
                            "ruleId": {
                                "styleSheetId": rule["styleSheetId"],
                                "ordinal": rule["ordinal"],
                            },
                            "selectorList": {
                                "selectors": [{"text": rule["selector"]}],
                                "text": rule["selector"],
                            },
                            "origin": "regular",
                            "style": {
                                "styleId": {
                                    "styleSheetId": rule["styleSheetId"],
                                    "ordinal": rule["ordinal"],
                                },
                                "cssText": rule["text"],
                                "cssProperties": _parse_css_text(rule["text"]),
                            },
                        },
                        "matchingSelectors": [0],
                    }
                )
            return {"matchedCSSRules": matched, "inherited": []}

        if method == "CSS.getComputedStyleForNode":
            nid = int(params["nodeId"])
            node = self._find_node(nid)
            tag = (node or {}).get("localName", "div")
            computed = [
                {"name": "display", "value": "flex" if tag == "main" else "block"},
                {"name": "position", "value": "relative"},
                {"name": "width", "value": "375px" if tag == "main" else "48px"},
                {"name": "height", "value": "667px" if tag == "body" else "48px"},
                {"name": "margin-top", "value": "0px"},
                {"name": "margin-right", "value": "0px"},
                {"name": "margin-bottom", "value": "0px"},
                {"name": "margin-left", "value": "0px"},
                {"name": "padding-top", "value": "16px" if tag == "main" else "0px"},
                {"name": "padding-right", "value": "16px" if tag == "main" else "0px"},
                {"name": "padding-bottom", "value": "16px" if tag == "main" else "0px"},
                {"name": "padding-left", "value": "16px" if tag == "main" else "0px"},
                {"name": "border-top-width", "value": "0px"},
                {"name": "border-right-width", "value": "0px"},
                {"name": "border-bottom-width", "value": "0px"},
                {"name": "border-left-width", "value": "0px"},
                {"name": "color", "value": "rgb(248, 250, 252)"},
                {"name": "background-color", "value": "rgb(15, 23, 42)"},
            ]
            return {"computedStyle": computed}

        if method == "CSS.setStyleText":
            style_id = params.get("styleId") or {}
            ss_id = str(style_id.get("styleSheetId", ""))
            ordinal = int(style_id.get("ordinal", 0))
            text = str(params.get("text", ""))
            if ss_id.startswith("inline-"):
                nid = int(ss_id.split("-", 1)[1])
                self._styles_by_node.setdefault(nid, {"inline": "", "rules": []})["inline"] = text
            else:
                for entry in self._styles_by_node.values():
                    for r in entry.get("rules", []):
                        if r["styleSheetId"] == ss_id and r["ordinal"] == ordinal:
                            r["text"] = text
            return {
                "style": {
                    "styleId": style_id,
                    "cssText": text,
                    "cssProperties": _parse_css_text(text),
                }
            }

        if method == "Network.enable":
            now = time.time()
            sample_events = [
                {
                    "method": "Network.requestWillBeSent",
                    "params": {
                        "requestId": "req-1",
                        "documentURL": self._page_url,
                        "request": {
                            "url": "https://h5.example.test/api/products?tab=hot",
                            "method": "GET",
                            "headers": {"Accept": "application/json", "X-App-Ver": "2.4.0"},
                        },
                        "timestamp": now - 0.35,
                        "type": "Fetch",
                    },
                },
                {
                    "method": "Network.responseReceived",
                    "params": {
                        "requestId": "req-1",
                        "timestamp": now - 0.25,
                        "type": "Fetch",
                        "response": {
                            "url": "https://h5.example.test/api/products?tab=hot",
                            "status": 200,
                            "statusText": "OK",
                            "mimeType": "application/json",
                            "headers": {"Content-Type": "application/json", "Cache-Control": "max-age=60"},
                        },
                    },
                },
                {
                    "method": "Network.loadingFinished",
                    "params": {
                        "requestId": "req-1",
                        "timestamp": now - 0.24,
                        "metrics": {"responseBodyBytesReceived": 68},
                    },
                },
                {
                    "method": "Network.requestWillBeSent",
                    "params": {
                        "requestId": "req-2",
                        "documentURL": self._page_url,
                        "request": {
                            "url": "https://h5.example.test/api/cart/sync",
                            "method": "POST",
                            "headers": {"Content-Type": "application/json"},
                            "postData": '{"sku":"SKU-2026","qty":1}',
                        },
                        "timestamp": now - 0.12,
                        "type": "XHR",
                    },
                },
                {
                    "method": "Network.responseReceived",
                    "params": {
                        "requestId": "req-2",
                        "timestamp": now - 0.04,
                        "type": "XHR",
                        "response": {
                            "url": "https://h5.example.test/api/cart/sync",
                            "status": 200,
                            "statusText": "OK",
                            "mimeType": "application/json",
                            "headers": {"Content-Type": "application/json"},
                        },
                    },
                },
                {
                    "method": "Network.loadingFinished",
                    "params": {
                        "requestId": "req-2",
                        "timestamp": now - 0.03,
                        "metrics": {"responseBodyBytesReceived": 45},
                    },
                },
            ]
            for ev in sample_events:
                await self.process_inbound_event(ev)
            return {}

        if method == "Network.getResponseBody":
            req_id = str(params.get("requestId", ""))
            return {
                "body": self._network_bodies.get(req_id, '{"mock":true}'),
                "base64Encoded": False,
            }

        if method == "Console.enable":
            now = time.time()
            await self.process_inbound_event(
                {
                    "method": "Console.messageAdded",
                    "params": {
                        "message": {
                            "source": "console-api",
                            "level": "log",
                            "text": "[TestApp H5] WKWebView mounted (iOS 27.2 mock)",
                            "timestamp": now - 1.0,
                            "url": "https://h5.example.test/app.js",
                            "line": 14,
                        }
                    },
                }
            )
            await self.process_inbound_event(
                {
                    "method": "Console.messageAdded",
                    "params": {
                        "message": {
                            "source": "rendering",
                            "level": "warning",
                            "text": "CSS animation running on .spinner at 60fps",
                            "timestamp": now - 0.5,
                        }
                    },
                }
            )
            return {}

        if method == "Console.clearMessages":
            await self.process_inbound_event({"method": "Console.messagesCleared", "params": {}})
            return {}

        if method == "Runtime.evaluate":
            return self._eval_expression(str(params.get("expression", "")))

        if method == "Runtime.getProperties":
            oid = str(params.get("objectId", ""))
            return {"properties": self._objects.get(oid, [])}

        if method == "Runtime.releaseObjectGroup":
            self._objects.clear()
            return {}

        if method == "Debugger.enable":
            await self.process_inbound_event(
                {
                    "method": "Debugger.scriptParsed",
                    "params": {
                        "scriptId": "script-1",
                        "url": "https://h5.example.test/app.js",
                        "startLine": 0,
                        "startColumn": 0,
                        "endLine": 16,
                        "endColumn": 0,
                    },
                }
            )
            await self.process_inbound_event(
                {
                    "method": "Debugger.scriptParsed",
                    "params": {
                        "scriptId": "script-2",
                        "url": "https://h5.example.test/anim.js",
                        "startLine": 0,
                        "startColumn": 0,
                        "endLine": 14,
                        "endColumn": 0,
                    },
                }
            )
            return {}

        if method == "Debugger.pause":
            self._paused_line = 11
            await self._emit_paused("PauseOnNextStatement")
            return {}

        if method in {"Debugger.stepOver", "Debugger.stepInto", "Debugger.stepOut"}:
            self._paused_line = min(13, self._paused_line + 1)
            await self._emit_paused("other")
            return {}

        if method == "Debugger.resume":
            await self.process_inbound_event({"method": "Debugger.resumed", "params": {}})
            return {}

        if method == "Debugger.getScriptSource":
            sid = str(params.get("scriptId", ""))
            src = _SAMPLE_ANIM_JS if sid == "script-2" else _SAMPLE_APP_JS
            return {"scriptSource": src}

        if method == "Debugger.setBreakpointByUrl":
            bp_id = f"bp-{self._bp_seq}"
            self._bp_seq += 1
            url = str(params.get("url", ""))
            line = int(params.get("lineNumber", 0))
            sid = "script-2" if "anim.js" in url else "script-1"
            loc = {"scriptId": sid, "lineNumber": line, "columnNumber": 0}
            self._breakpoints[bp_id] = {"breakpointId": bp_id, "url": url, "lineNumber": line}
            return {"breakpointId": bp_id, "locations": [loc]}

        if method == "Debugger.removeBreakpoint":
            self._breakpoints.pop(str(params.get("breakpointId", "")), None)
            return {}

        if method == "Debugger.evaluateOnCallFrame":
            expr = str(params.get("expression", "")).strip()
            if expr == "frame":
                return {"result": {"type": "number", "value": 42, "description": "42"}}
            if expr == "dt":
                return {"result": {"type": "number", "value": 16.6, "description": "16.6"}}
            return self._eval_expression(expr)

        raise WIPError(f"Unsupported mock WIP method: {method}")

    async def _emit_paused(self, reason: str) -> None:
        scope_oid = f"obj-scope-{self._obj_seq}"
        self._obj_seq += 1
        self._objects[scope_oid] = [
            {"name": "ts", "value": {"type": "number", "value": 18420.5, "description": "18420.5"}},
            {"name": "frame", "value": {"type": "number", "value": 42, "description": "42"}},
            {"name": "dt", "value": {"type": "number", "value": 16.6, "description": "16.6"}},
        ]
        await self.process_inbound_event(
            {
                "method": "Debugger.paused",
                "params": {
                    "reason": reason,
                    "callFrames": [
                        {
                            "callFrameId": "cf-0",
                            "functionName": "tickAnimation",
                            "location": {
                                "scriptId": "script-2",
                                "lineNumber": self._paused_line,
                                "columnNumber": 2,
                            },
                            "url": "https://h5.example.test/anim.js",
                            "scopeChain": [
                                {
                                    "type": "local",
                                    "name": "tickAnimation",
                                    "object": {
                                        "type": "object",
                                        "className": "Object",
                                        "description": "Local",
                                        "objectId": scope_oid,
                                    },
                                }
                            ],
                        },
                        {
                            "callFrameId": "cf-1",
                            "functionName": "requestAnimationFrame",
                            "location": {"scriptId": "script-2", "lineNumber": 13, "columnNumber": 0},
                            "url": "https://h5.example.test/anim.js",
                            "scopeChain": [],
                        },
                    ],
                },
            }
        )

    def _eval_expression(self, expr: str) -> dict[str, Any]:
        clean = expr.strip()
        if "__h5dtAnim" in clean:
            if "Boolean(window.__h5dtAnim" in clean:
                return {"result": {"type": "boolean", "value": self._mock_anim_installed}}
            if "/*__h5dtAnim:chunk*/" in clean or "window.__h5dtAnim =" in clean or "window.__h5dtAnim=" in clean:
                self._mock_anim_installed = True
                return {"result": {"type": "object", "value": {"ok": True}}}
            if "._bind()" in clean:
                return {"result": {"type": "object", "value": {"ok": True}}}
            if ".getTarget(" in clean:
                m = re.search(r'\.getTarget\(\s*(["\'])(.*?)\1', clean)
                aid = m.group(2) if m else ""
                if not aid:
                    m2 = re.search(r"\.getTarget\(\s*json\b", clean)
                    _ = m2
                match = next((a for a in self._mock_animations if a["id"] == aid), None)
                if match is None:
                    return {"result": {"type": "object", "subtype": "null", "value": None}}
                return {
                    "result": {
                        "type": "object",
                        "subtype": "node",
                        "objectId": f"mock-node-{match['targetNodeId']}",
                    }
                }
            if ".destroy(" in clean:
                self._mock_anim_rate = 1.0
                self._mock_anim_all_paused = False
                self._mock_anim_installed = False
                for a in self._mock_animations:
                    a["playbackRate"] = a["baseRate"]
                    a["playState"] = "running"
                return {"result": {"type": "object", "value": {"ok": True}}}
            if ".clear(" in clean:
                self._mock_animations = []
                return {"result": {"type": "object", "value": self._mock_anim_snapshot()}}
            if ".setCapturing(" in clean:
                m = re.search(r"\.setCapturing\(\s*(true|false)\s*\)", clean)
                if m:
                    self._mock_anim_capturing = m.group(1) == "true"
                    if self._mock_anim_capturing and not self._mock_animations:
                        self._mock_animations = self._build_initial_animations()
                return {"result": {"type": "object", "value": self._mock_anim_snapshot()}}
            if ".setRate(" in clean:
                m = re.search(r"\.setRate\(\s*([+-]?\d+(?:\.\d+)?)\s*\)", clean)
                if m:
                    rate = max(0.01, min(10.0, float(m.group(1))))
                    self._mock_anim_rate = rate
                    for a in self._mock_animations:
                        a["playbackRate"] = round(float(a["baseRate"]) * rate, 4)
                return {"result": {"type": "object", "value": self._mock_anim_snapshot()}}
            if ".setAllPaused(" in clean:
                m = re.search(r"\.setAllPaused\(\s*(true|false)\s*\)", clean)
                if m:
                    paused = m.group(1) == "true"
                    self._mock_anim_all_paused = paused
                    for a in self._mock_animations:
                        a["playState"] = "paused" if paused else "running"
                return {"result": {"type": "object", "value": self._mock_anim_snapshot()}}
            if ".setPaused(" in clean:
                m = re.search(r"\.setPaused\(\s*(\[.*?\])\s*,\s*(true|false)\s*\)", clean)
                if m:
                    ids = set(json.loads(m.group(1)))
                    paused = m.group(2) == "true"
                    for a in self._mock_animations:
                        if a["id"] in ids:
                            a["playState"] = "paused" if paused else "running"
                    self._mock_anim_all_paused = bool(self._mock_animations) and all(
                        a["playState"] == "paused" for a in self._mock_animations
                    )
                return {"result": {"type": "object", "value": self._mock_anim_snapshot()}}
            if ".seek(" in clean:
                m = re.search(r"\.seek\(\s*(\[\[.*?\]\]|\[\])\s*\)", clean)
                if m:
                    pairs = json.loads(m.group(1))
                    by_id = {a["id"]: a for a in self._mock_animations}
                    for pair in pairs:
                        if isinstance(pair, list) and len(pair) == 2 and pair[0] in by_id:
                            target = by_id[pair[0]]
                            target["playState"] = "paused"
                            target["currentTime"] = float(pair[1])
                            self._recompute_mock_progress(target)
                    self._mock_anim_all_paused = bool(self._mock_animations) and all(
                        a["playState"] == "paused" for a in self._mock_animations
                    )
                return {"result": {"type": "object", "value": self._mock_anim_snapshot()}}
            if ".replay(" in clean:
                m = re.search(r"\.replay\(\s*(\[\[.*?\]\]|\[\])\s*\)", clean)
                if m:
                    pairs = json.loads(m.group(1))
                    by_id = {a["id"]: a for a in self._mock_animations}
                    for pair in pairs:
                        if isinstance(pair, list) and len(pair) == 2 and pair[0] in by_id:
                            target = by_id[pair[0]]
                            target["playState"] = "running"
                            target["currentTime"] = max(0.0, float(pair[1]))
                            target["playbackRate"] = round(
                                float(target["baseRate"]) * self._mock_anim_rate, 4
                            )
                            self._recompute_mock_progress(target)
                    self._mock_anim_all_paused = False
                return {"result": {"type": "object", "value": self._mock_anim_snapshot()}}
            if ".updateTiming(" in clean:
                m = re.search(
                    r'\.updateTiming\(\s*(["\'])(.*?)\1\s*,\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*\)',
                    clean,
                )
                if m:
                    aid, delay, dur = m.group(2), float(m.group(3)), max(0.0, float(m.group(4)))
                    for a in self._mock_animations:
                        if a["id"] == aid:
                            a["delay"] = delay
                            a["duration"] = dur
                            self._recompute_mock_progress(a)
                return {"result": {"type": "object", "value": self._mock_anim_snapshot()}}
            if ".scan(" in clean:
                if ".scan(false)" not in clean and not self._mock_animations:
                    self._mock_animations = self._build_initial_animations()
                return {"result": {"type": "object", "value": self._mock_anim_snapshot()}}
            return {"result": {"type": "object", "value": self._mock_anim_snapshot()}}

        if "__h5dtFreeze" in clean:
            if "G.frozen = true" in clean or "animationsPaused" in clean:
                return {
                    "result": {
                        "type": "object",
                        "value": {
                            "frozen": True,
                            "animationsPaused": 3,
                            "videosPaused": 1,
                            "svgsPaused": 1,
                            "rafHooked": True,
                        },
                    }
                }
            return {
                "result": {
                    "type": "object",
                    "value": {
                        "frozen": False,
                        "animationsResumed": 3,
                        "rafFlushed": 2,
                    },
                }
            }
        if clean == "document.title":
            return {"result": {"type": "string", "value": self._page_title}}
        if clean == "location.href":
            return {"result": {"type": "string", "value": self._page_url}}
        if clean == "1+1" or clean == "1 + 1":
            return {"result": {"type": "number", "value": 2, "description": "2"}}
        if clean in {"appState", "window.appState"}:
            oid = f"obj-{self._obj_seq}"
            self._obj_seq += 1
            self._objects[oid] = [
                {"name": "version", "value": {"type": "string", "value": "2.4.0"}},
                {"name": "user", "value": {"type": "string", "value": "qa-tester"}},
                {"name": "cartCount", "value": {"type": "number", "value": 2, "description": "2"}},
            ]
            return {
                "result": {
                    "type": "object",
                    "className": "Object",
                    "description": "Object",
                    "objectId": oid,
                }
            }
        if clean.startswith("throw "):
            return {
                "wasThrown": True,
                "result": {
                    "type": "object",
                    "subtype": "error",
                    "className": "Error",
                    "description": f"Error: {clean[6:]}",
                },
            }
        return {"result": {"type": "string", "value": f"[mock eval] {clean}"}}
