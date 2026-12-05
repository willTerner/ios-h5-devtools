#!/usr/bin/env python3
"""Baguette H5 Console panel: evaluate JS in the active iPhone WKWebView."""

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

DAEMON_URL = os.environ.get("IOS_H5_DEVTOOLS_URL", "http://127.0.0.1:9333").rstrip("/")


def answer(ok: bool, rows=None, message=None) -> None:
    out = {"ok": ok, "rows": rows or []}
    if message:
        out["message"] = message
    json.dump(out, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    sys.exit(0)


def read_stdin_args() -> dict:
    try:
        payload = json.load(sys.stdin)
        if isinstance(payload, dict):
            return payload.get("args") or {}
    except Exception:
        pass
    return {}


def http_json(method: str, path: str, body=None):
    url = f"{DAEMON_URL}{path}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"} if data else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode("utf-8"))


def find_target(udid: str):
    sessions = http_json("GET", "/api/sessions").get("sessions") or []
    for s in sessions:
        if s.get("udid") == udid:
            return s["app_id"], s["page_id"]
    targets = http_json("GET", f"/api/devices/{urllib.parse.quote(udid)}/targets").get("targets") or []
    if targets:
        return targets[0]["app_id"], targets[0]["page_id"]
    return None


def main() -> None:
    args = read_stdin_args()
    expr = str(args.get("expr") or "").strip()
    udid = os.environ.get("BAGUETTE_UDID", "").strip()
    if not udid:
        try:
            devs = http_json("GET", "/api/devices").get("devices") or []
            if devs:
                udid = devs[0]["udid"]
        except Exception:
            pass

    if not udid:
        answer(False, message="未检测到设备 UDID")

    if not expr:
        answer(
            True,
            rows=[
                {
                    "title": "输入 JS 表达式并点击 Eval",
                    "subtitle": "示例: document.title / location.href / document.querySelectorAll('*').length",
                    "severity": "info",
                    "copy": "document.title",
                }
            ],
        )

    try:
        pair = find_target(udid)
        if not pair:
            answer(False, message="当前设备无可用 WKWebView 页面")
        app_id, page_id = pair
        path = f"/api/sessions/{urllib.parse.quote(udid)}/{urllib.parse.quote(app_id)}/{page_id}/eval"
        res = http_json("POST", path, {"expression": expr, "returnByValue": True})
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        answer(True, rows=[{"title": "Eval 错误", "subtitle": detail, "severity": "error", "copy": detail}])
        return
    except Exception as exc:
        answer(False, message=f"执行失败: {exc}")
        return

    obj = res.get("result") or {}
    if "value" in obj:
        rendered = json.dumps(obj["value"], ensure_ascii=False)
    else:
        rendered = str(obj.get("description") or obj.get("type") or "undefined")

    severity = "error" if res.get("wasThrown") or obj.get("subtype") == "error" else "info"
    answer(
        True,
        rows=[
            {
                "title": f"> {expr}",
                "subtitle": f"= {rendered} (点击复制结果)",
                "severity": severity,
                "copy": rendered,
            }
        ],
    )


if __name__ == "__main__":
    main()
