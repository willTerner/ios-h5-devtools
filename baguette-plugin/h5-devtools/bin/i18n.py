#!/usr/bin/env python3
"""Stdlib-only localization and HTTP helpers for Baguette h5-devtools plugin scripts."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import urllib.request
from typing import Any, Optional

DAEMON_URL = os.environ.get("IOS_H5_DEVTOOLS_URL", "http://127.0.0.1:9333").rstrip("/")
_APPLE_LANG_RE = re.compile(r'"([^"]+)"|([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)*)')

MESSAGES: dict[str, dict[str, str]] = {
    "zh-CN": {
        "targets.missing_udid": "未发现目标设备 UDID，请先聚焦设备或启动 ios-h5-devtools 守护进程",
        "targets.opened": "已在浏览器打开工作台: {url}",
        "targets.open_failed": "打开浏览器失败 ({err})，请手动访问: {url}",
        "targets.fetch_failed": "获取 H5 页面失败: {detail}",
        "targets.daemon_down_title": "ios-h5-devtools 守护进程未运行",
        "targets.daemon_down_subtitle": "请先运行 ./start.sh 启动服务 ({url}): {err}",
        "targets.no_pages_title": "未发现可调试的 WKWebView 页面",
        "targets.no_pages_subtitle": "请确认 App 已设置 webView.isInspectable = true 并打开了 H5 页面",
        "targets.page_fallback": "Page #{page_id}",
        "targets.row_subtitle": "{app_name} · {url} (点击打开 DevTools 工作台)",
        "targets.row_subtitle_no_app": "{url} (点击打开 DevTools 工作台)",
        "controls.missing_udid": "未检测到设备 UDID",
        "controls.daemon_down_title": "ios-h5-devtools 守护进程未连接",
        "controls.daemon_down_subtitle": "请先运行 ./start.sh ({url}): {err}",
        "controls.no_pages_title": "当前设备没有可调试的 H5 页面",
        "controls.no_pages_subtitle": "请先在测试 App 内打开一个 isInspectable=true 的 WKWebView",
        "controls.action_blocked": "操作受阻",
        "controls.action_failed": "操作失败",
        "controls.target_title": "Target: {app_id} / Page #{page_id}",
        "controls.target_subtitle": "勾选开关后点击底部 Apply 生效",
        "controls.anim_title": "暂停动画 (CSS / WAAPI / rAF / Video / SVG)",
        "controls.anim_frozen": "当前已冻结",
        "controls.anim_running": "当前运行中",
        "controls.js_title": "暂停 JS 执行 (Debugger.pause)",
        "controls.js_state": "状态: {state}",
        "controls.inspect_title": "元素审查高亮模式 (DOM Inspect)",
        "controls.inspect_on": "触碰手机屏幕高亮元素",
        "controls.inspect_off": "未开启",
        "console.missing_udid": "未检测到设备 UDID",
        "console.prompt_title": "输入 JS 表达式并点击 Eval",
        "console.prompt_subtitle": "示例: document.title / location.href / document.querySelectorAll('*').length",
        "console.no_pages": "当前设备无可用 WKWebView 页面",
        "console.eval_error": "Eval 错误",
        "console.exec_failed": "执行失败: {err}",
        "console.copy_subtitle": "= {rendered} (点击复制结果)",
    },
    "en": {
        "targets.missing_udid": "Target device UDID not found. Focus a device or start the ios-h5-devtools daemon.",
        "targets.opened": "Opened workbench in browser: {url}",
        "targets.open_failed": "Failed to open browser ({err}); open manually: {url}",
        "targets.fetch_failed": "Failed to fetch H5 pages: {detail}",
        "targets.daemon_down_title": "ios-h5-devtools daemon is not running",
        "targets.daemon_down_subtitle": "Start the service with ./start.sh ({url}): {err}",
        "targets.no_pages_title": "No inspectable WKWebView pages found",
        "targets.no_pages_subtitle": "Ensure the app sets webView.isInspectable = true and has an H5 page open",
        "targets.page_fallback": "Page #{page_id}",
        "targets.row_subtitle": "{app_name} · {url} (Click to open DevTools workbench)",
        "targets.row_subtitle_no_app": "{url} (Click to open DevTools workbench)",
        "controls.missing_udid": "Device UDID not detected",
        "controls.daemon_down_title": "ios-h5-devtools daemon disconnected",
        "controls.daemon_down_subtitle": "Run ./start.sh first ({url}): {err}",
        "controls.no_pages_title": "No debuggable H5 pages on this device",
        "controls.no_pages_subtitle": "Open a WKWebView with isInspectable=true in the target app",
        "controls.action_blocked": "Action blocked",
        "controls.action_failed": "Action failed",
        "controls.target_title": "Target: {app_id} / Page #{page_id}",
        "controls.target_subtitle": "Toggle switches and click Apply below",
        "controls.anim_title": "Pause Animations (CSS / WAAPI / rAF / Video / SVG)",
        "controls.anim_frozen": "Frozen",
        "controls.anim_running": "Running",
        "controls.js_title": "Pause JS Execution (Debugger.pause)",
        "controls.js_state": "State: {state}",
        "controls.inspect_title": "DOM Inspect Highlight Mode",
        "controls.inspect_on": "Tap screen on device to highlight element",
        "controls.inspect_off": "Off",
        "console.missing_udid": "Device UDID not detected",
        "console.prompt_title": "Enter a JS expression and click Eval",
        "console.prompt_subtitle": "Examples: document.title / location.href / document.querySelectorAll('*').length",
        "console.no_pages": "No available WKWebView pages on this device",
        "console.eval_error": "Eval Error",
        "console.exec_failed": "Execution failed: {err}",
        "console.copy_subtitle": "= {rendered} (Click to copy)",
    },
}


def normalize_lang(raw: Optional[str]) -> Optional[str]:
    """Normalize a locale string to 'zh-CN' or 'en', or None if unrecognized."""
    if not raw or not isinstance(raw, str):
        return None
    cleaned = raw.strip().split(".", 1)[0].replace("_", "-").lower()
    if not cleaned or cleaned in ("c", "posix"):
        return None
    if cleaned.startswith("zh"):
        return "zh-CN"
    if cleaned.startswith("en"):
        return "en"
    return None


def _query_daemon_lang(daemon_url: str) -> Optional[str]:
    try:
        req = urllib.request.Request(f"{daemon_url}/api/language", method="GET")
        with urllib.request.urlopen(req, timeout=0.6) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        if isinstance(data, dict):
            return normalize_lang(data.get("lang"))
    except Exception:
        pass
    return None


def _read_macos_preferred_lang() -> Optional[str]:
    if sys.platform != "darwin":
        return None
    try:
        out = subprocess.check_output(
            ["defaults", "read", "-g", "AppleLanguages"],
            text=True,
            stderr=subprocess.DEVNULL,
            timeout=0.5,
        )
        for match in _APPLE_LANG_RE.finditer(out):
            candidate = match.group(1) or match.group(2)
            norm = normalize_lang(candidate)
            if norm:
                return norm
    except Exception:
        pass
    return None


def detect_lang(
    daemon_url: str = DAEMON_URL,
    payload: Optional[dict[str, Any]] = None,
    args: Optional[dict[str, Any]] = None,
) -> str:
    """Resolve plugin output language via env, stdin payload, daemon preference, locale, or macOS settings."""
    env_lang = normalize_lang(os.environ.get("IOS_H5_DEVTOOLS_LANG"))
    if env_lang:
        return env_lang

    for container in (args, payload):
        if isinstance(container, dict):
            for key in ("lang", "locale"):
                norm = normalize_lang(container.get(key))
                if norm:
                    return norm

    daemon_lang = _query_daemon_lang(daemon_url)
    if daemon_lang:
        return daemon_lang

    for var in ("LC_ALL", "LC_MESSAGES", "LANG"):
        norm = normalize_lang(os.environ.get(var))
        if norm:
            return norm

    macos_lang = _read_macos_preferred_lang()
    if macos_lang:
        return macos_lang

    return "en"


def tr(lang: str, key: str, **kwargs: Any) -> str:
    """Format a localized plugin string for the given language."""
    effective = normalize_lang(lang) or "en"
    table = MESSAGES.get(effective) or MESSAGES["en"]
    template = table.get(key) or MESSAGES["en"].get(key) or key
    if kwargs:
        return template.format(**kwargs)
    return template


def answer(ok: bool, rows: Optional[list[dict[str, Any]]] = None, message: Optional[str] = None) -> None:
    """Write a Baguette plugin JSON response to stdout and exit 0."""
    out: dict[str, Any] = {"ok": ok, "rows": rows or []}
    if message:
        out["message"] = message
    json.dump(out, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    sys.exit(0)


def read_stdin_payload() -> tuple[dict[str, Any], dict[str, Any]]:
    """Read stdin JSON payload once and return (payload, args)."""
    try:
        payload = json.load(sys.stdin)
        if isinstance(payload, dict):
            raw_args = payload.get("args")
            return payload, raw_args if isinstance(raw_args, dict) else {}
    except Exception:
        pass
    return {}, {}


def http_json(
    method: str,
    path: str,
    body: Optional[dict[str, Any]] = None,
    *,
    lang: str = "en",
    timeout: float = 10.0,
    daemon_url: str = DAEMON_URL,
) -> dict[str, Any]:
    """Perform an HTTP JSON request to the ios-h5-devtools daemon with X-Language header."""
    url = f"{daemon_url}{path}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers: dict[str, str] = {"X-Language": lang}
    if data:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def resolve_udid(lang: str = "en", daemon_url: str = DAEMON_URL) -> str:
    """Resolve target device UDID from BAGUETTE_UDID or the daemon's /api/devices."""
    udid = os.environ.get("BAGUETTE_UDID", "").strip()
    if udid:
        return udid
    try:
        devs = http_json("GET", "/api/devices", lang=lang, timeout=8.0, daemon_url=daemon_url).get("devices") or []
        if devs:
            return str(devs[0]["udid"])
    except Exception:
        pass
    return ""
