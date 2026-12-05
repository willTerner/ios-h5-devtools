#!/usr/bin/env python3
"""Baguette Freeze Controls panel: toggle Pause Animations / Pause JS / Inspect Mode."""

from __future__ import annotations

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


def find_target_session(udid: str, lang: str):
    sessions = http_json("GET", "/api/sessions", lang=lang).get("sessions") or []
    for s in sessions:
        if s.get("udid") == udid:
            return s, (s["app_id"], s["page_id"])
    targets = (
        http_json("GET", f"/api/devices/{urllib.parse.quote(udid)}/targets", lang=lang).get("targets")
        or []
    )
    if not targets:
        return None, None
    t = targets[0]
    return None, (t["app_id"], t["page_id"])


def main() -> None:
    payload, args = read_stdin_payload()
    lang = detect_lang(DAEMON_URL, payload=payload, args=args)
    udid = resolve_udid(lang=lang)

    if not udid:
        answer(False, message=tr(lang, "controls.missing_udid"))

    try:
        session, target_pair = find_target_session(udid, lang=lang)
    except Exception as exc:
        answer(
            True,
            rows=[
                {
                    "title": tr(lang, "controls.daemon_down_title"),
                    "subtitle": tr(lang, "controls.daemon_down_subtitle", url=DAEMON_URL, err=exc),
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
                    "title": tr(lang, "controls.no_pages_title"),
                    "subtitle": tr(lang, "controls.no_pages_subtitle"),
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
            session = http_json("POST", path, body, lang=lang)
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            note_row = {
                "title": tr(lang, "controls.action_blocked"),
                "subtitle": detail,
                "severity": "error",
            }
        except Exception as exc:
            note_row = {
                "title": tr(lang, "controls.action_failed"),
                "subtitle": str(exc),
                "severity": "error",
            }

    anim_on = bool(session and session.get("animations_paused"))
    js_on = bool(session and session.get("js_state") in ("paused", "arming"))
    inspect_on = bool(session and session.get("inspect_mode"))

    rows = []
    if note_row:
        rows.append(note_row)

    js_state = session.get("js_state", "idle") if session else "idle"
    rows.extend(
        [
            {
                "title": tr(lang, "controls.target_title", app_id=app_id, page_id=page_id),
                "subtitle": tr(lang, "controls.target_subtitle"),
                "severity": "info",
            },
            {
                "title": tr(lang, "controls.anim_title"),
                "subtitle": tr(lang, "controls.anim_frozen" if anim_on else "controls.anim_running"),
                "severity": "warn" if anim_on else "info",
                "state": "on" if anim_on else "off",
                "value": "animations",
            },
            {
                "title": tr(lang, "controls.js_title"),
                "subtitle": tr(lang, "controls.js_state", state=js_state),
                "severity": "error" if js_on else "info",
                "state": "on" if js_on else "off",
                "value": "js",
            },
            {
                "title": tr(lang, "controls.inspect_title"),
                "subtitle": tr(lang, "controls.inspect_on" if inspect_on else "controls.inspect_off"),
                "severity": "info",
                "state": "on" if inspect_on else "off",
                "value": "inspect",
            },
        ]
    )
    answer(True, rows=rows)


if __name__ == "__main__":
    main()
