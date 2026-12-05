"""Lightweight backend internationalization helpers for user-facing errors and hints."""

from __future__ import annotations

from contextvars import ContextVar, Token
from typing import Any, Optional

SUPPORTED_LANGS: tuple[str, ...] = ("zh-CN", "en")

_current_lang: ContextVar[str] = ContextVar("current_lang", default="en")

MESSAGES: dict[str, dict[str, str]] = {
    "zh-CN": {
        "device_trust_hint": "请解锁 iPhone 并点击「信任此电脑」，确保已开启开发者模式",
        "web_inspector_disabled": (
            "iPhone 未开启 Web 检查器：请在手机「设置 -> App -> Safari 浏览器 -> 高级」中开启「Web 检查器」"
        ),
        "web_inspector_connect_failed": (
            "无法连接设备 {udid} 的 com.apple.webinspector ({err}). "
            "请确认：1) 手机已解锁并信任电脑；2) 已开启开发者模式与 Safari 高级->Web检查器；"
            "3) 若 iOS 27.2 仍需 RemoteXPC 隧道，请运行 sudo backend/.venv/bin/pymobiledevice3 remote tunneld"
        ),
        "simulator_socket_not_found": (
            "未找到模拟器 {udid} 的 WebInspector Unix Socket (RWI_LISTEN_SOCKET)。"
            "请确认模拟器已完全启动完成，且可在模拟器 设置 -> Safari 浏览器 -> 高级 中开启 Web 检查器。"
        ),
        "freeze_conflict": "JS 当前处于暂停状态，无法切换动画冻结；请先恢复 JS 或使用「同时冻结」",
        "unsupported_language": "不支持的语言: {value}（可选值: zh-CN, en）",
    },
    "en": {
        "device_trust_hint": (
            "Unlock your iPhone, tap 'Trust This Computer', and make sure Developer Mode is enabled."
        ),
        "web_inspector_disabled": (
            "Web Inspector is disabled on iPhone: enable it in Settings -> Apps -> Safari -> Advanced -> Web Inspector."
        ),
        "web_inspector_connect_failed": (
            "Failed to connect to com.apple.webinspector on device {udid} ({err}). "
            "Verify: 1) device is unlocked and trusts this Mac; "
            "2) Developer Mode and Safari -> Advanced -> Web Inspector are enabled; "
            "3) if iOS 27.2 requires a RemoteXPC tunnel, run: sudo backend/.venv/bin/pymobiledevice3 remote tunneld"
        ),
        "simulator_socket_not_found": (
            "Could not find WebInspector Unix Socket (RWI_LISTEN_SOCKET) for simulator {udid}. "
            "Make sure the simulator is fully booted and Web Inspector is enabled in Settings -> Safari -> Advanced."
        ),
        "freeze_conflict": "JS execution is currently paused; resume JS first or use Freeze All",
        "unsupported_language": "Unsupported language: {value} (expected one of: zh-CN, en)",
    },
}


def normalize_lang(raw: Optional[str]) -> Optional[str]:
    """Normalize a BCP-47 / locale tag to a supported locale ('zh-CN' or 'en')."""
    if not raw:
        return None
    cleaned = raw.strip().split(".", 1)[0].replace("_", "-").lower()
    if not cleaned:
        return None
    if cleaned.startswith("zh"):
        return "zh-CN"
    if cleaned.startswith("en"):
        return "en"
    return None


def parse_accept_language(header: Optional[str]) -> Optional[str]:
    """Extract the highest-precedence supported locale from an Accept-Language header."""
    if not header:
        return None
    candidates: list[tuple[float, int, str]] = []
    for idx, part in enumerate(header.split(",")):
        item = part.strip()
        if not item:
            continue
        tag, *params = [seg.strip() for seg in item.split(";")]
        q = 1.0
        for p in params:
            if p.startswith("q="):
                try:
                    q = float(p[2:])
                except ValueError:
                    q = 0.0
        norm = normalize_lang(tag)
        if norm and q > 0:
            candidates.append((q, -idx, norm))
    if not candidates:
        return None
    candidates.sort(reverse=True)
    return candidates[0][2]


def resolve_lang(
    x_lang: Optional[str] = None,
    configured_lang: Optional[str] = None,
    accept_language: Optional[str] = None,
    fallback: str = "en",
) -> str:
    """Resolve effective request/session locale from explicit header, server config, or Accept-Language."""
    return (
        normalize_lang(x_lang)
        or normalize_lang(configured_lang)
        or parse_accept_language(accept_language)
        or normalize_lang(fallback)
        or "en"
    )


def set_current_lang(lang: str) -> Token[str]:
    """Bind the effective locale for the current async execution context."""
    return _current_lang.set(normalize_lang(lang) or "en")


def reset_current_lang(token: Token[str]) -> None:
    """Restore the previous execution context locale."""
    _current_lang.reset(token)


def get_current_lang() -> str:
    """Return the locale bound to the current async execution context."""
    return _current_lang.get()


def t(key: str, lang: Optional[str] = None, **kwargs: Any) -> str:
    """Format a localized backend message using the given or context-bound locale."""
    effective = normalize_lang(lang) or get_current_lang()
    table = MESSAGES.get(effective) or MESSAGES["en"]
    template = table.get(key) or MESSAGES["en"].get(key) or key
    if kwargs:
        return template.format(**kwargs)
    return template
