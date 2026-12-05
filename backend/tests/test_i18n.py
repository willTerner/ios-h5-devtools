from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.i18n import normalize_lang, parse_accept_language, resolve_lang, t
from app.main import create_app
from app.wip_session import WIPError

REPO_ROOT = Path(__file__).resolve().parents[2]
PLUGIN_BIN_DIR = REPO_ROOT / "baguette-plugin" / "h5-devtools" / "bin"


def test_i18n_normalization_and_resolution() -> None:
    assert normalize_lang("en") == "en"
    assert normalize_lang("en-US") == "en"
    assert normalize_lang("zh") == "zh-CN"
    assert normalize_lang("zh_Hans") == "zh-CN"
    assert normalize_lang("zh-CN") == "zh-CN"
    assert normalize_lang("fr-FR") is None

    assert parse_accept_language("fr-FR,fr;q=0.9,zh-CN;q=0.8,en;q=0.7") == "zh-CN"
    assert parse_accept_language("zh-CN;q=0.5,en-US;q=0.9") == "en"

    assert resolve_lang(x_lang="zh-TW", configured_lang="en", accept_language="en") == "zh-CN"
    assert resolve_lang(x_lang=None, configured_lang="zh", accept_language="en") == "zh-CN"
    assert resolve_lang(x_lang=None, configured_lang=None, accept_language="zh-CN,en;q=0.8") == "zh-CN"
    assert resolve_lang(x_lang=None, configured_lang=None, accept_language="fr") == "en"


def test_language_endpoints_and_default_lang() -> None:
    app_en = create_app(mock_mode=True, default_lang="en")
    with TestClient(app_en) as client:
        assert client.get("/api/health").json()["lang"] == "en"
        lang_resp = client.get("/api/language")
        assert lang_resp.status_code == 200
        assert lang_resp.json() == {"ok": True, "lang": "en", "supported": ["zh-CN", "en"]}

        upd = client.put("/api/language", json={"lang": "zh-Hans"})
        assert upd.status_code == 200
        assert upd.json() == {"ok": True, "lang": "zh-CN"}
        assert client.get("/api/health").json()["lang"] == "zh-CN"

        bad = client.put("/api/language", json={"lang": "fr"}, headers={"X-Language": "en"})
        assert bad.status_code == 400
        assert "Unsupported language" in bad.json()["detail"]

        bad_zh = client.put("/api/language", json={"lang": "fr"}, headers={"X-Language": "zh-CN"})
        assert bad_zh.status_code == 400
        assert "不支持的语言" in bad_zh.json()["detail"]

    app_zh = create_app(mock_mode=True, default_lang="zh-CN")
    with TestClient(app_zh) as client:
        assert client.get("/api/language").json()["lang"] == "zh-CN"


def test_freeze_conflict_localization_headers_and_preference() -> None:
    app = create_app(mock_mode=True)
    with TestClient(app) as client:
        target = client.get("/api/devices/MOCK-IPHONE-27-2/targets").json()["targets"][0]
        app_id = target["app_id"]
        page_id = target["page_id"]
        freeze_url = f"/api/sessions/MOCK-IPHONE-27-2/{app_id}/{page_id}/freeze"

        assert client.post(freeze_url, json={"js": True}).status_code == 200

        en_conflict = client.post(
            freeze_url,
            json={"animations": True},
            headers={"X-Language": "en"},
        )
        assert en_conflict.status_code == 409
        assert en_conflict.json()["detail"] == t("freeze_conflict", lang="en")

        zh_conflict = client.post(
            freeze_url,
            json={"animations": True},
            headers={"X-Language": "zh-CN"},
        )
        assert zh_conflict.status_code == 409
        assert zh_conflict.json()["detail"] == t("freeze_conflict", lang="zh-CN")

        accept_zh = client.post(
            freeze_url,
            json={"animations": True},
            headers={"Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"},
        )
        assert accept_zh.status_code == 409
        assert accept_zh.json()["detail"] == t("freeze_conflict", lang="zh-CN")

        assert client.put("/api/language", json={"lang": "zh-CN"}).status_code == 200
        pref_zh = client.post(freeze_url, json={"animations": True})
        assert pref_zh.status_code == 409
        assert pref_zh.json()["detail"] == t("freeze_conflict", lang="zh-CN")


def test_ws_inspect_query_lang_localization() -> None:
    app = create_app(mock_mode=True, default_lang="en")

    async def fail_with_localized_error(_udid: str, _app_id: str, _page_id: int):
        raise WIPError(t("web_inspector_disabled"))

    with patch.object(app.state.device_manager, "get_or_create_session", side_effect=fail_with_localized_error):
        with TestClient(app) as client:
            with client.websocket_connect("/ws/inspect/DEV-1/PID:1/1?lang=zh-CN") as ws_zh:
                ev_zh = json.loads(ws_zh.receive_text())
                assert ev_zh["method"] == "H5DT.error"
                assert ev_zh["params"]["message"] == t("web_inspector_disabled", lang="zh-CN")

            with client.websocket_connect("/ws/inspect/DEV-1/PID:1/1?lang=en") as ws_en:
                ev_en = json.loads(ws_en.receive_text())
                assert ev_en["method"] == "H5DT.error"
                assert ev_en["params"]["message"] == t("web_inspector_disabled", lang="en")


def _run_plugin_script(
    script_name: str,
    *,
    env_overrides: dict[str, str],
    stdin_payload: dict | None = None,
) -> dict:
    env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "HOME": os.environ.get("HOME", "/tmp"),
        "BAGUETTE_UDID": "MOCK-IPHONE-27-2",
        **env_overrides,
    }
    proc = subprocess.run(
        ["/usr/bin/python3", str(PLUGIN_BIN_DIR / script_name)],
        input=json.dumps(stdin_payload or {"args": {}}),
        text=True,
        capture_output=True,
        env=env,
        timeout=8,
        check=True,
    )
    return json.loads(proc.stdout)


def test_baguette_plugin_scripts_bilingual_daemon_down() -> None:
    # Unreachable local port exercises offline error banners cleanly under /usr/bin/python3 (3.9.6)
    base_env = {"IOS_H5_DEVTOOLS_URL": "http://127.0.0.1:1"}

    targets_en = _run_plugin_script(
        "targets.py",
        env_overrides={**base_env, "IOS_H5_DEVTOOLS_LANG": "en"},
    )
    assert targets_en["ok"] is True
    assert targets_en["rows"][0]["title"] == "ios-h5-devtools daemon is not running"

    targets_zh = _run_plugin_script(
        "targets.py",
        env_overrides={**base_env, "IOS_H5_DEVTOOLS_LANG": "zh-CN"},
    )
    assert targets_zh["ok"] is True
    assert targets_zh["rows"][0]["title"] == "ios-h5-devtools 守护进程未运行"

    controls_en = _run_plugin_script(
        "controls.py",
        env_overrides={**base_env, "IOS_H5_DEVTOOLS_LANG": "en"},
    )
    assert controls_en["ok"] is True
    assert controls_en["rows"][0]["title"] == "ios-h5-devtools daemon disconnected"

    controls_zh = _run_plugin_script(
        "controls.py",
        env_overrides={**base_env, "IOS_H5_DEVTOOLS_LANG": "zh-CN"},
    )
    assert controls_zh["ok"] is True
    assert controls_zh["rows"][0]["title"] == "ios-h5-devtools 守护进程未连接"

    console_en = _run_plugin_script(
        "console.py",
        env_overrides={**base_env, "IOS_H5_DEVTOOLS_LANG": "en"},
    )
    assert console_en["ok"] is True
    assert console_en["rows"][0]["title"] == "Enter a JS expression and click Eval"

    console_zh = _run_plugin_script(
        "console.py",
        env_overrides={**base_env, "IOS_H5_DEVTOOLS_LANG": "zh-CN"},
    )
    assert console_zh["ok"] is True
    assert console_zh["rows"][0]["title"] == "输入 JS 表达式并点击 Eval"


def _run_plugin_with_inmemory_daemon(
    module_name: str,
    daemon_lang: str,
    stdin_payload: dict | None = None,
) -> dict:
    """Invoke a plugin script in /usr/bin/python3 with urllib stubbed in-memory (sandbox-safe)."""
    runner = f"""
import io, json, sys, urllib.request
sys.path.insert(0, {str(PLUGIN_BIN_DIR)!r})

class _Resp:
    def __init__(self, payload):
        self._data = json.dumps(payload).encode("utf-8")
    def read(self):
        return self._data
    def __enter__(self):
        return self
    def __exit__(self, *args):
        return False

def _fake_urlopen(req, timeout=10):
    url = req.full_url if hasattr(req, "full_url") else str(req)
    if url.endswith("/api/language"):
        return _Resp({{"ok": True, "lang": {daemon_lang!r}, "supported": ["zh-CN", "en"]}})
    if url.endswith("/api/devices"):
        return _Resp({{"ok": True, "devices": [{{"udid": "MOCK-IPHONE-27-2"}}]}})
    if url.endswith("/targets"):
        return _Resp({{
            "ok": True,
            "targets": [{{
                "udid": "MOCK-IPHONE-27-2",
                "app_id": "PID:4821",
                "app_name": "Safari",
                "page_id": 1,
                "title": "Demo",
                "url": "https://example.com/store",
            }}],
        }})
    if url.endswith("/api/sessions"):
        return _Resp({{
            "ok": True,
            "sessions": [{{
                "udid": "MOCK-IPHONE-27-2",
                "app_id": "PID:4821",
                "page_id": 1,
                "animations_paused": False,
                "js_state": "idle",
                "inspect_mode": False,
            }}],
        }})
    if url.endswith("/eval"):
        return _Resp({{"ok": True, "result": {{"type": "string", "value": "Demo"}}}})
    raise AssertionError("Unexpected URL: " + url)

urllib.request.urlopen = _fake_urlopen
import {module_name}
{module_name}.main()
"""
    env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "HOME": os.environ.get("HOME", "/tmp"),
        "BAGUETTE_UDID": "MOCK-IPHONE-27-2",
    }
    proc = subprocess.run(
        ["/usr/bin/python3", "-c", runner],
        input=json.dumps(stdin_payload or {"args": {}}),
        text=True,
        capture_output=True,
        env=env,
        timeout=8,
        check=True,
    )
    return json.loads(proc.stdout)


def test_baguette_plugin_scripts_bilingual_with_mock_daemon() -> None:
    t_en = _run_plugin_with_inmemory_daemon("targets", "en")
    assert "Click to open DevTools workbench" in t_en["rows"][0]["subtitle"]

    c_en = _run_plugin_with_inmemory_daemon("controls", "en")
    titles_en = [r["title"] for r in c_en["rows"]]
    assert "Pause Animations (CSS / WAAPI / rAF / Video / SVG)" in titles_en
    assert "Pause JS Execution (Debugger.pause)" in titles_en

    ev_en = _run_plugin_with_inmemory_daemon(
        "console", "en", stdin_payload={"args": {"expr": "document.title"}}
    )
    assert "Click to copy" in ev_en["rows"][0]["subtitle"]

    t_zh = _run_plugin_with_inmemory_daemon("targets", "zh-CN")
    assert "点击打开 DevTools 工作台" in t_zh["rows"][0]["subtitle"]

    c_zh = _run_plugin_with_inmemory_daemon("controls", "zh-CN")
    titles_zh = [r["title"] for r in c_zh["rows"]]
    assert "暂停动画 (CSS / WAAPI / rAF / Video / SVG)" in titles_zh
    assert "暂停 JS 执行 (Debugger.pause)" in titles_zh

    ev_zh = _run_plugin_with_inmemory_daemon(
        "console", "zh-CN", stdin_payload={"args": {"expr": "document.title"}}
    )
    assert "点击复制结果" in ev_zh["rows"][0]["subtitle"]
