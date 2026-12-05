"""Real iOS device discovery (usbmux + tunneld RSD fallback) and live WIP session cache."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from typing import Any, Optional

from .config import settings
from .mock_session import MOCK_DEVICE_INFO, MOCK_TARGETS, MockWIPSession
from .simulator_inspector import (
    SimulatorWebinspectorService,
    list_booted_simulators,
    resolve_simulator_socket,
)
from .wip_session import BaseWIPSession, RealWIPSession, WIPError

logger = logging.getLogger(__name__)


class DeviceManager:
    """Manages iPhone device connections, WebinspectorService caching, and WIP sessions."""

    def __init__(self, *, mock_mode: Optional[bool] = None) -> None:
        self.mock_mode = settings.mock_mode if mock_mode is None else mock_mode
        self._inspectors: dict[str, Any] = {}
        self._providers: dict[str, Any] = {}
        self._simulator_udids: set[str] = set()
        self._sessions: dict[tuple[str, str, int], BaseWIPSession] = {}
        self._lock = asyncio.Lock()

    async def list_devices(self) -> list[dict[str, Any]]:
        if self.mock_mode:
            return [dict(MOCK_DEVICE_INFO)]

        from pymobiledevice3 import usbmux
        from pymobiledevice3.lockdown import create_using_usbmux
        from pymobiledevice3.tunneld.api import get_tunneld_devices

        devices_by_udid: dict[str, dict[str, Any]] = {}

        # 1. Discover usbmux devices (prefer USB if both USB and Network appear)
        try:
            mux_devices = await usbmux.list_devices()
        except Exception as exc:
            logger.warning("usbmux.list_devices failed: %s", exc)
            mux_devices = []

        seen_serials: dict[str, Any] = {}
        for dev in mux_devices:
            if dev.serial not in seen_serials or dev.is_usb:
                seen_serials[dev.serial] = dev

        for serial in seen_serials:
            info: dict[str, Any] = {
                "udid": serial,
                "name": f"iPhone ({serial[:8]})",
                "device_class": "iPhone",
                "ios_version": "",
                "connection_type": "usbmux",
                "ready": True,
            }
            try:
                lockdown = await asyncio.wait_for(
                    create_using_usbmux(serial=serial, autopair=False), timeout=3.5
                )
                try:
                    values = lockdown.all_values or {}
                    info["name"] = values.get("DeviceName") or info["name"]
                    info["device_class"] = values.get("DeviceClass") or "iPhone"
                    info["ios_version"] = values.get("ProductVersion") or ""
                finally:
                    await lockdown.close()
            except Exception as exc:
                info["ready"] = False
                info["error"] = str(exc)
                info["hint"] = "请解锁 iPhone 并点击「信任此电脑」，确保已开启开发者模式"
            devices_by_udid[serial] = info

        # 2. Discover tunneld RSD devices (iOS 17–27.2 RemoteXPC fallback / supplement)
        try:
            rsds = await asyncio.wait_for(get_tunneld_devices(), timeout=2.0)
            for rsd in rsds:
                try:
                    udid = getattr(rsd, "udid", "")
                    if not udid:
                        continue
                    existing = devices_by_udid.get(udid)
                    if existing and existing.get("ready"):
                        continue
                    devices_by_udid[udid] = {
                        "udid": udid,
                        "name": getattr(rsd, "name", None) or (existing or {}).get("name") or f"iPhone ({udid[:8]})",
                        "device_class": getattr(rsd, "device_class", None) or "iPhone",
                        "ios_version": getattr(rsd, "product_version", "") or (existing or {}).get("ios_version", ""),
                        "connection_type": "tunneld",
                        "ready": True,
                    }
                finally:
                    with contextlib.suppress(Exception):
                        await rsd.close()
        except Exception:
            # tunneld not running is completely normal if usbmux works
            pass

        # 3. Discover booted iOS Simulators (no sudo required)
        sim_devices = await list_booted_simulators()
        self._simulator_udids = {d["udid"] for d in sim_devices}
        for sim in sim_devices:
            if sim["udid"] not in devices_by_udid:
                devices_by_udid[sim["udid"]] = sim

        return list(devices_by_udid.values())

    async def _get_or_connect_inspector(self, udid: str) -> Any:
        from pymobiledevice3.exceptions import WebInspectorNotEnabledError
        from pymobiledevice3.lockdown import create_using_usbmux
        from pymobiledevice3.services.webinspector import WebinspectorService
        from pymobiledevice3.tunneld.api import get_tunneld_device_by_udid

        cached = self._inspectors.get(udid)
        if cached is not None and getattr(cached, "is_connected", False):
            return cached

        if cached is not None:
            await self._drop_inspector(udid)

        if udid not in self._simulator_udids:
            sim_list = await list_booted_simulators()
            self._simulator_udids.update(d["udid"] for d in sim_list)

        if udid in self._simulator_udids:
            socket_path = await resolve_simulator_socket(udid)
            inspector = SimulatorWebinspectorService(udid, socket_path)
            await inspector.connect()
            self._inspectors[udid] = inspector
            return inspector

        last_err: Optional[Exception] = None

        # Attempt 1: usbmux lockdown (no sudo needed)
        try:
            lockdown = await create_using_usbmux(serial=udid, autopair=False)
            inspector = WebinspectorService(lockdown)
            await inspector.connect()
            self._providers[udid] = lockdown
            self._inspectors[udid] = inspector
            return inspector
        except WebInspectorNotEnabledError as exc:
            raise WIPError(
                "iPhone 未开启 Web 检查器：请在手机「设置 -> App -> Safari 浏览器 -> 高级」中开启「Web 检查器」"
            ) from exc
        except Exception as exc:
            last_err = exc
            logger.info("usbmux WebInspector connect failed for %s (%s); trying tunneld fallback", udid, exc)

        # Attempt 2: tunneld RSD fallback (RemoteXPC for iOS 17–27.2)
        try:
            rsd = await get_tunneld_device_by_udid(udid)
            if rsd is not None:
                inspector = WebinspectorService(rsd)
                await inspector.connect()
                self._providers[udid] = rsd
                self._inspectors[udid] = inspector
                return inspector
        except WebInspectorNotEnabledError as exc:
            raise WIPError(
                "iPhone 未开启 Web 检查器：请在手机「设置 -> App -> Safari 浏览器 -> 高级」中开启「Web 检查器」"
            ) from exc
        except Exception as exc:
            last_err = exc

        raise WIPError(
            f"无法连接设备 {udid} 的 com.apple.webinspector ({last_err}). "
            "请确认：1) 手机已解锁并信任电脑；2) 已开启开发者模式与 Safari 高级->Web检查器；"
            "3) 若 iOS 27.2 仍需 RemoteXPC 隧道，请运行 sudo backend/.venv/bin/pymobiledevice3 remote tunneld"
        )

    async def _drop_inspector(self, udid: str) -> None:
        inspector = self._inspectors.pop(udid, None)
        provider = self._providers.pop(udid, None)
        if inspector is not None:
            with contextlib.suppress(Exception):
                await inspector.close()
        if provider is not None:
            with contextlib.suppress(Exception):
                await provider.close()

    async def list_targets(self, udid: str) -> list[dict[str, Any]]:
        if self.mock_mode:
            if udid != MOCK_DEVICE_INFO["udid"]:
                return []
            return [dict(t) for t in MOCK_TARGETS]

        async with self._lock:
            inspector = await self._get_or_connect_inspector(udid)
            try:
                app_pages = await inspector.get_open_application_pages(timeout=0.6)
            except Exception:
                # Reconnect once in case cached connection went stale
                await self._drop_inspector(udid)
                inspector = await self._get_or_connect_inspector(udid)
                app_pages = await inspector.get_open_application_pages(timeout=0.8)

            results: list[dict[str, Any]] = []
            for item in app_pages:
                app = item.application
                page = item.page
                type_val = getattr(getattr(page, "type_", ""), "value", str(page.type_))
                if type_val not in {"WIRTypeWeb", "WIRTypeWebPage", "WIRTypePage", "WIRTypeJavaScript"}:
                    continue
                results.append(
                    {
                        "udid": udid,
                        "app_id": app.id_,
                        "app_name": app.name,
                        "bundle_id": app.bundle,
                        "page_id": page.id_,
                        "title": page.web_title or app.name,
                        "url": page.web_url or "",
                        "type": type_val,
                    }
                )
            results.sort(
                key=lambda item: (
                    0 if (item["url"] and item["url"] != "about:blank") else 1,
                    -(int(item["page_id"]) if isinstance(item["page_id"], int) else 0),
                )
            )
            return results

    async def get_or_create_session(
        self, udid: str, app_id: str, page_id: int
    ) -> BaseWIPSession:
        key = (udid, app_id, page_id)
        async with self._lock:
            existing = self._sessions.get(key)
            if existing is not None and existing.connected:
                return existing
            if existing is not None:
                with contextlib.suppress(Exception):
                    await existing.close()
                self._sessions.pop(key, None)

            if self.mock_mode:
                session: BaseWIPSession = MockWIPSession(udid, app_id, page_id)
                await session.connect()
                self._sessions[key] = session
                return session

            inspector = await self._get_or_connect_inspector(udid)
            app_obj = inspector.connected_application.get(app_id)
            pages_map = inspector.application_pages.get(app_id, {})
            page_obj = pages_map.get(str(page_id)) or pages_map.get(page_id)
            if app_obj is None or page_obj is None:
                await inspector.get_open_application_pages(timeout=0.6)
                app_obj = inspector.connected_application.get(app_id)
                pages_map = inspector.application_pages.get(app_id, {})
                page_obj = pages_map.get(str(page_id)) or pages_map.get(page_id)

            if app_obj is None or page_obj is None:
                raise WIPError(f"Target not found: {udid} / {app_id} / page {page_id}")

            session = RealWIPSession(
                inspector,
                app_obj,
                page_obj,
                on_disconnect=lambda: self._sessions.pop(key, None),
            )
            await session.connect()
            self._sessions[key] = session
            return session

    def get_existing_session(
        self, udid: str, app_id: str, page_id: int
    ) -> Optional[BaseWIPSession]:
        sess = self._sessions.get((udid, app_id, page_id))
        if sess is not None and sess.connected:
            return sess
        return None

    def list_sessions(self) -> list[dict[str, Any]]:
        return [
            s.state_dict()
            for s in self._sessions.values()
            if s.connected
        ]

    async def close_session(self, udid: str, app_id: str, page_id: int) -> None:
        key = (udid, app_id, page_id)
        sess = self._sessions.pop(key, None)
        if sess is not None:
            await sess.close()

    async def close_all(self) -> None:
        for sess in list(self._sessions.values()):
            with contextlib.suppress(Exception):
                await sess.close()
        self._sessions.clear()
        for udid in list(self._inspectors.keys()):
            await self._drop_inspector(udid)
