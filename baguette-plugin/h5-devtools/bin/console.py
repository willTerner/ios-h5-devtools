#!/usr/bin/env python3
"""Baguette H5 Console panel: evaluate JS in the active iPhone WKWebView."""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from i18n import (
    DAEMON_URL,
    answer,
    detect_lang,
    http_json,
    read_stdin_payload,
    resolve_udid,
    tr,
)


def find_target(udid: str, lang: str):
    sessions = http_json("GET", "/api/sessions", lang=lang).get("sessions") or []
    for s in sessions:
        if s.get("udid") == udid:
            return s["app_id"], s["page_id"]
    targets = (
        http_json("GET", f"/api/devices/{urllib.parse.quote(udid)}/targets", lang=lang).get("targets")
        or []
    )
    if targets:
        return targets[0]["app_id"], targets[0]["page_id"]
    return None


def main() -> None:
    payload, args = read_stdin_payload()
    lang = detect_lang(DAEMON_URL, payload=payload, args=args)
    expr = str(args.get("expr") or "").strip()
    udid = resolve_udid(lang=lang)

    if not udid:
        answer(False, message=tr(lang, "console.missing_udid"))

    if not expr:
        answer(
            True,
            rows=[
                {
                    "title": tr(lang, "console.prompt_title"),
                    "subtitle": tr(lang, "console.prompt_subtitle"),
                    "severity": "info",
                    "copy": "document.title",
                }
            ],
        )

    try:
        pair = find_target(udid, lang=lang)
        if not pair:
            answer(False, message=tr(lang, "console.no_pages"))
        app_id, page_id = pair
        path = f"/api/sessions/{urllib.parse.quote(udid)}/{urllib.parse.quote(app_id)}/{page_id}/eval"
        res = http_json("POST", path, {"expression": expr, "returnByValue": True}, lang=lang)
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        answer(
            True,
            rows=[
                {
                    "title": tr(lang, "console.eval_error"),
                    "subtitle": detail,
                    "severity": "error",
                    "copy": detail,
                }
            ],
        )
        return
    except Exception as exc:
        answer(False, message=tr(lang, "console.exec_failed", err=exc))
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
                "subtitle": tr(lang, "console.copy_subtitle", rendered=rendered),
                "severity": severity,
                "copy": rendered,
            }
        ],
    )


if __name__ == "__main__":
    main()
