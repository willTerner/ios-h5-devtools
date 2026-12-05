from __future__ import annotations

import json

from fastapi.testclient import TestClient

from app.main import create_app


def _ws_call(ws, req_id: int, method: str, params: dict | None = None) -> dict:
    ws.send_text(json.dumps({"id": req_id, "method": method, "params": params or {}}))
    while True:
        msg = json.loads(ws.receive_text())
        if msg.get("id") == req_id:
            return msg


def test_rest_endpoints_and_ws_five_domains() -> None:
    app = create_app(mock_mode=True)
    with TestClient(app) as client:
        health = client.get("/api/health")
        assert health.status_code == 200
        assert health.json()["mock_mode"] is True

        devices = client.get("/api/devices")
        assert devices.status_code == 200
        dev_list = devices.json()["devices"]
        assert dev_list[0]["udid"] == "MOCK-IPHONE-27-2"

        targets = client.get("/api/devices/MOCK-IPHONE-27-2/targets")
        assert targets.status_code == 200
        t_list = targets.json()["targets"]
        assert len(t_list) == 2
        app_id = t_list[0]["app_id"]
        page_id = t_list[0]["page_id"]

        bag = client.get("/api/baguette/status")
        assert bag.status_code == 200
        assert "reachable" in bag.json()

        with client.websocket_connect(f"/ws/inspect/MOCK-IPHONE-27-2/{app_id}/{page_id}") as ws:
            init_ev = json.loads(ws.receive_text())
            assert init_ev["method"] == "H5DT.sessionState"
            assert init_ev["params"]["enabled_domains"] == []

            # 1. Elements (DOM)
            doc_resp = _ws_call(ws, 1, "DOM.getDocument", {"depth": 2})
            assert doc_resp["result"]["root"]["nodeId"] == 1
            attr_resp = _ws_call(
                ws, 2, "DOM.setAttributeValue", {"nodeId": 10, "name": "data-test", "value": "ok"}
            )
            assert "error" not in attr_resp

            # 2. Styles (CSS)
            _ws_call(ws, 3, "CSS.enable")
            matched = _ws_call(ws, 4, "CSS.getMatchedStylesForNode", {"nodeId": 10})
            assert len(matched["result"]["matchedCSSRules"]) == 1
            edit_css = _ws_call(
                ws,
                5,
                "CSS.setStyleText",
                {"styleId": {"styleSheetId": "inline-10", "ordinal": 0}, "text": "width: 96px;"},
            )
            assert "width: 96px;" in edit_css["result"]["style"]["cssText"]

            # 3. Network (lazy)
            _ws_call(ws, 6, "Network.enable")
            body_resp = _ws_call(ws, 7, "Network.getResponseBody", {"requestId": "req-1"})
            assert "SKU-2026" in body_resp["result"]["body"]

            # 4. Console & Runtime
            _ws_call(ws, 8, "Console.enable")
            _ws_call(ws, 9, "Runtime.enable")
            eval_resp = _ws_call(ws, 10, "Runtime.evaluate", {"expression": "appState"})
            oid = eval_resp["result"]["result"]["objectId"]
            props_resp = _ws_call(ws, 11, "Runtime.getProperties", {"objectId": oid})
            names = [p["name"] for p in props_resp["result"]["properties"]]
            assert "version" in names

            # 5. Sources (Debugger)
            _ws_call(ws, 12, "Debugger.enable")
            src_resp = _ws_call(ws, 13, "Debugger.getScriptSource", {"scriptId": "script-2"})
            assert "tickAnimation" in src_resp["result"]["scriptSource"]

        # Freeze & Eval REST endpoints
        freeze_resp = client.post(
            f"/api/sessions/MOCK-IPHONE-27-2/{app_id}/{page_id}/freeze",
            json={"both": True},
        )
        assert freeze_resp.status_code == 200
        assert freeze_resp.json()["animations_paused"] is True
        assert freeze_resp.json()["js_state"] == "paused"

        # Conflict check while JS paused
        conflict = client.post(
            f"/api/sessions/MOCK-IPHONE-27-2/{app_id}/{page_id}/freeze",
            json={"animations": False},
        )
        assert conflict.status_code == 409

        unfreeze_resp = client.post(
            f"/api/sessions/MOCK-IPHONE-27-2/{app_id}/{page_id}/freeze",
            json={"both": False},
        )
        assert unfreeze_resp.status_code == 200
        assert unfreeze_resp.json()["animations_paused"] is False
        assert unfreeze_resp.json()["js_state"] == "idle"

        eval_http = client.post(
            f"/api/sessions/MOCK-IPHONE-27-2/{app_id}/{page_id}/eval",
            json={"expression": "document.title", "returnByValue": True},
        )
        assert eval_http.status_code == 200
        assert eval_http.json()["result"]["value"] == "H5 Animation & Store Demo"
