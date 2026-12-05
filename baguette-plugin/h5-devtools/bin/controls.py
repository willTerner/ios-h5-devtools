#!/usr/bin/env python3
"""Baguette Freeze Controls panel: toggle Pause Animations / Pause JS / Inspect Mode."""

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


def find_target_session(udid: str):
    sessions = http_json("GET", "/api/sessions").get("sessions") or []
    for s in sessions:
        if s.get("udid") == udid:
            return s, (s["app_id"], s["page_id"])
    targets = http_json("GET", f"/api/devices/{urllib.parse.quote(udid)}/targets").get("targets") or []
    if not targets:
        return None, None
    t = targets[0]
    return None, (t["app_id"], t["page_id"])


def main() -> None:
    args = read_stdin_args()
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

    try:
        session, target_pair = find_target_session(udid)
    except Exception as exc:
        answer(
            True,
            rows=[
                {
                    "title": "ios-h5-devtools 守护进程未连接",
                    "subtitle": f"请先运行 ./start.sh ({DAEMON_URL}): {exc}",
                    "severity": "warn",
                }
            ],
        )
        return

    if not target_pair:
        answer(
            True,
            rows=[
                {
                    "title": "当前设备没有可调试的 H5 页面",
                    "subtitle": "请先在测试 App 内打开一个 isInspectable=true 的 WKWebView",
                    "severity": "warn",
                }
            ],
        )
        return

    app_id, page_id = target_pair
    note_row = None

    if "toggles" in args:
        picked = set(args.get("toggles") or [])
        want_anim = "animations" in picked
        want_js = "js" in picked
        want_inspect = "inspect" in picked

        cur_anim = bool(session.get("animations_paused")) if session else False
        cur_js = (session.get("js_state") in ("paused", "arming")) if session else False

        body: dict = {"inspect": want_inspect}
        if want_anim != cur_anim and want_js != cur_js and want_anim == want_js:
            body["both"] = want_anim
        else:
            if want_anim != cur_anim:
                body["animations"] = want_anim
                if cur_js and not want_js:
                    body["js"] = False
            if want_js != cur_js:
                body["js"] = want_js

        try:
            path = f"/api/sessions/{urllib.parse.quote(udid)}/{urllib.parse.quote(app_id)}/{page_id}/freeze"
            session = http_json("POST", path, body)
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            note_row = {"title": "操作受阻", "subtitle": detail, "severity": "error"}
        except Exception as exc:
            note_row = {"title": "操作失败", "subtitle": str(exc), "severity": "error"}

    anim_on = bool(session and session.get("animations_paused"))
    js_on = bool(session and session.get("js_state") in ("paused", "arming"))
    inspect_on = bool(session and session.get("inspect_mode"))

    rows = []
    if note_row:
        rows.append(note_row)

    rows.extend(
        [
            {
                "title": f"Target: {app_id} / Page #{page_id}",
                "subtitle": "勾选开关后点击底部 Apply 生效",
                "severity": "info",
            },
            {
                "title": "暂停动画 (CSS / WAAPI / rAF / Video / SVG)",
                "subtitle": "当前已冻结" if anim_on else "当前运行中",
                "severity": "warn" if anim_on else "info",
                "state": "on" if anim_on else "off",
                "value": "animations",
            },
            {
                "title": "暂停 JS 执行 (Debugger.pause)",
                "subtitle": f"状态: {session.get('js_state', 'idle')}" if session else "状态: idle",
                "severity": "error" if js_on else "info",
                "state": "on" if js_on else "off",
                "value": "js",
            },
            {
                "title": "元素审查高亮模式 (DOM Inspect)",
                "subtitle": "触碰手机屏幕高亮元素" if inspect_on else "未开启",
                "severity": "info",
                "state": "on" if inspect_on else "off",
                "value": "inspect",
            },
        ]
    )
    answer(True, rows=rows)


if __name__ == "__main__":
    main()
