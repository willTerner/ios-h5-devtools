#!/usr/bin/env python3
"""Baguette H5 Pages panel: list inspectable WKWebView targets and open the workbench."""

from __future__ import annotations

import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from i18n import (
    DAEMON_URL,
    answer,
    detect_lang,
    http_json,
    normalize_lang,
    read_stdin_payload,
    resolve_udid,
    tr,
)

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


def main() -> None:
    payload, args = read_stdin_payload()
    lang = detect_lang(DAEMON_URL, payload=payload, args=args)
    udid = resolve_udid(lang=lang)
    if not udid:
        answer(False, message=tr(lang, "targets.missing_udid"))

    opened_msg = None
    if args.get("open") and args.get("appId") and args.get("pageId") is not None:
        query_params = {
            "udid": udid,
            "appId": args["appId"],
            "pageId": args["pageId"],
        }
        explicit_lang = normalize_lang(os.environ.get("IOS_H5_DEVTOOLS_LANG"))
        if explicit_lang:
            query_params["lang"] = explicit_lang
        qs = urllib.parse.urlencode(query_params)
        wb_url = f"{DAEMON_URL}/?{qs}"
        try:
            subprocess.Popen(
                ["open", wb_url],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            opened_msg = tr(lang, "targets.opened", url=wb_url)
        except Exception as exc:
            opened_msg = tr(lang, "targets.open_failed", err=exc, url=wb_url)

    try:
        data = http_json(
            "GET",
            f"/api/devices/{urllib.parse.quote(udid)}/targets",
            lang=lang,
            timeout=8.0,
        )
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        answer(False, message=tr(lang, "targets.fetch_failed", detail=detail))
    except Exception as exc:
        answer(
            True,
            rows=[
                {
                    "title": tr(lang, "targets.daemon_down_title"),
                    "subtitle": tr(lang, "targets.daemon_down_subtitle", url=DAEMON_URL, err=exc),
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
                "title": tr(lang, "targets.no_pages_title"),
                "subtitle": tr(lang, "targets.no_pages_subtitle"),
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
            title = tr(lang, "targets.page_fallback", page_id=t.get("page_id"))

        subtitle = (
            tr(lang, "targets.row_subtitle", app_name=app_name, url=url_val)
            if app_name
            else tr(lang, "targets.row_subtitle_no_app", url=url_val)
        )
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
