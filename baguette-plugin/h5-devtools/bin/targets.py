#!/usr/bin/env python3
"""Baguette plugin helper shared via local copy in each stdlib script."""

import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

_OPAQUE_ID_RE = re.compile(
    r"^(?:\d+|[0-9a-f]{8,}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$",
    re.IGNORECASE,
)


def extract_page_name(url: str) -> str:
    trimmed = (url or "").strip()
    if not trimmed:
        return ""
    if trimmed == "about:blank":
        return "about:blank"

    try:
        parsed = urllib.parse.urlparse(trimmed)
        path_segs = [urllib.parse.unquote(s) for s in parsed.path.split("/") if s]
        if path_segs:
            last = path_segs[-1]
            if _OPAQUE_ID_RE.match(last) and len(path_segs) > 1:
                return f"{path_segs[-2]}/{last}"
            return last

        if parsed.fragment:
            frag_path = parsed.fragment.lstrip("#").split("?", 1)[0]
            frag_segs = [urllib.parse.unquote(s) for s in frag_path.split("/") if s]
            if frag_segs:
                last = frag_segs[-1]
                if _OPAQUE_ID_RE.match(last) and len(frag_segs) > 1:
                    return f"{frag_segs[-2]}/{last}"
                return last

        return parsed.netloc or trimmed
    except Exception:
        clean = trimmed.split("?", 1)[0].split("#", 1)[0]
        segs = [s for s in clean.split("/") if s]
        return urllib.parse.unquote(segs[-1]) if segs else trimmed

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
    with urllib.request.urlopen(req, timeout=8) as resp:
        return json.loads(resp.read().decode("utf-8"))


def resolve_udid() -> str:
    udid = os.environ.get("BAGUETTE_UDID", "").strip()
    if udid:
        return udid
    try:
        devs = http_json("GET", "/api/devices").get("devices") or []
        if devs:
            return devs[0]["udid"]
    except Exception:
        pass
    return ""


def main() -> None:
    args = read_stdin_args()
    udid = resolve_udid()
    if not udid:
        answer(False, message="未发现目标设备 UDID，请先聚焦设备或启动 ios-h5-devtools 守护进程")

    opened_msg = None
    if args.get("open") and args.get("appId") and args.get("pageId") is not None:
        qs = urllib.parse.urlencode(
            {"udid": udid, "appId": args["appId"], "pageId": args["pageId"]}
        )
        wb_url = f"{DAEMON_URL}/?{qs}"
        try:
            subprocess.Popen(
                ["open", wb_url],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            opened_msg = f"已在浏览器打开工作台: {wb_url}"
        except Exception as exc:
            opened_msg = f"打开浏览器失败 ({exc})，请手动访问: {wb_url}"

    try:
        data = http_json("GET", f"/api/devices/{urllib.parse.quote(udid)}/targets")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        answer(False, message=f"获取 H5 页面失败: {detail}")
    except Exception as exc:
        answer(
            True,
            rows=[
                {
                    "title": "ios-h5-devtools 守护进程未运行",
                    "subtitle": f"请先运行 ./start.sh 启动服务 ({DAEMON_URL}): {exc}",
                    "severity": "warn",
                }
            ],
        )

    targets = data.get("targets") or []
    rows = []
    if opened_msg:
        rows.append({"title": opened_msg, "severity": "info"})

    if not targets:
        rows.append(
            {
                "title": "未发现可调试的 WKWebView 页面",
                "subtitle": "请确认 App 已设置 webView.isInspectable = true 并打开了 H5 页面",
                "severity": "warn",
            }
        )
        answer(True, rows=rows)

    for t in targets:
        url_val = str(t.get("url") or "")
        page_name = extract_page_name(url_val)
        raw_title = str(t.get("title") or "").strip()
        app_name = str(t.get("app_name") or "").strip()
        has_distinct_title = bool(raw_title) and raw_title.lower() not in {
            app_name.lower(),
            page_name.lower(),
        }
        if page_name and has_distinct_title:
            title = f"{page_name} · {raw_title}"
        elif page_name:
            title = page_name
        elif has_distinct_title:
            title = raw_title
        else:
            title = f"Page #{t.get('page_id')}"

        subtitle = f"{app_name} · {url_val} (点击打开 DevTools 工作台)"
        rows.append(
            {
                "title": title,
                "subtitle": subtitle,
                "severity": "info",
                "run": "targets",
                "args": {
                    "open": True,
                    "appId": t.get("app_id"),
                    "pageId": t.get("page_id"),
                },
            }
        )
    answer(True, rows=rows)


if __name__ == "__main__":
    main()
