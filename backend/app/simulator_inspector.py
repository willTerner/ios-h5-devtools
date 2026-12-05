"""iOS Simulator discovery and Unix domain socket WebInspector client."""

from __future__ import annotations

import asyncio
import contextlib
import glob
import json
import logging
import plistlib
import re
import socket
import struct
import uuid
from collections import deque
from types import SimpleNamespace
from typing import Any, Optional

from pymobiledevice3.services.webinspector import (
    Application,
    ApplicationPage,
    Page,
)

from .wip_session import WIPError

logger = logging.getLogger(__name__)

_RUNTIME_RE = re.compile(r"SimRuntime\.iOS-(\d+)-(\d+)(?:-(\d+))?$")
_CHUNK_SIZE = 8096


def parse_simctl_booted_devices(payload: dict[str, Any]) -> list[dict[str, Any]]:
    """Parse `xcrun simctl list devices booted --json` into DeviceInfo dicts."""
    devices_map = payload.get("devices") or {}
    out: list[dict[str, Any]] = []
    for runtime_key, entries in devices_map.items():
        if not isinstance(entries, list):
            continue
        ios_version = ""
        m = _RUNTIME_RE.search(str(runtime_key))
        if m:
            ios_version = ".".join(part for part in m.groups() if part is not None)
        for dev in entries:
            if not isinstance(dev, dict):
                continue
            if dev.get("state") != "Booted" or not dev.get("isAvailable", True):
                continue
            udid = str(dev.get("udid") or "")
            name = str(dev.get("name") or f"Simulator ({udid[:8]})")
            if not udid:
                continue
            out.append(
                {
                    "udid": udid,
                    "name": f"{name} (Simulator)",
                    "device_class": "iPad" if "iPad" in name else "iPhone",
                    "ios_version": ios_version,
                    "connection_type": "simulator",
                    "ready": True,
                }
            )
    return out


async def _run_cmd(args: list[str], timeout: float = 4.0) -> tuple[int, str, str]:
    proc = await asyncio.create_subprocess_exec(
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        proc.kill()
        with contextlib.suppress(Exception):
            await proc.wait()
        return -1, "", "Command timed out"
    return (
        proc.returncode or 0,
        stdout_b.decode("utf-8", errors="replace"),
        stderr_b.decode("utf-8", errors="replace"),
    )


async def list_booted_simulators() -> list[dict[str, Any]]:
    """Discover all currently booted iOS Simulators via `xcrun simctl`."""
    try:
        rc, out, _ = await _run_cmd(["xcrun", "simctl", "list", "devices", "booted", "--json"])
        if rc != 0 or not out.strip():
            return []
        payload = json.loads(out)
        return parse_simctl_booted_devices(payload)
    except Exception as exc:
        logger.debug("list_booted_simulators failed: %s", exc)
        return []


async def resolve_simulator_socket(udid: str) -> str:
    """Locate `com.apple.webinspectord_sim.socket` for a booted simulator."""
    # 1. Primary: launchctl getenv inside the booted simulator
    rc, out, _ = await _run_cmd(
        ["xcrun", "simctl", "spawn", udid, "launchctl", "getenv", "RWI_LISTEN_SOCKET"]
    )
    candidate = out.strip()
    if rc == 0 and candidate:
        return candidate

    # 2. Fallback 1: simctl getenv
    rc2, out2, _ = await _run_cmd(["xcrun", "simctl", "getenv", udid, "RWI_LISTEN_SOCKET"])
    candidate2 = out2.strip()
    if rc2 == 0 and candidate2:
        return candidate2

    # 3. Fallback 2: lsof / glob matching launchd_sim + udid
    rc3, lsof_out, _ = await _run_cmd(["lsof", "-aUc", "launchd_sim"])
    if rc3 == 0 and lsof_out:
        pids_for_udid: set[str] = set()
        sockets_by_pid: dict[str, str] = {}
        for line in lsof_out.splitlines():
            parts = line.split()
            if len(parts) < 9:
                continue
            pid = parts[1]
            name = parts[-1]
            if udid in line:
                pids_for_udid.add(pid)
            if name.endswith("com.apple.webinspectord_sim.socket"):
                sockets_by_pid[pid] = name
        for pid in pids_for_udid:
            if pid in sockets_by_pid:
                return sockets_by_pid[pid]

    glob_hits = sorted(glob.glob("/private/tmp/com.apple.launchd.*/com.apple.webinspectord_sim.socket"))
    if len(glob_hits) == 1:
        return glob_hits[0]

    raise WIPError(
        f"未找到模拟器 {udid} 的 WebInspector Unix Socket (RWI_LISTEN_SOCKET)。"
        "请确认模拟器已完全启动完成，且可在模拟器 设置 -> Safari 浏览器 -> 高级 中开启 Web 检查器。"
    )


class UnixPlistConnection:
    """Async length-prefixed binary plist connection over a Unix domain socket."""

    def __init__(
        self,
        socket_path: str = "",
        *,
        sock: Optional[socket.socket] = None,
        wrap_final_key: bool = False,
    ) -> None:
        self.socket_path = socket_path
        self._sock = sock
        self.wrap_final_key = wrap_final_key
        self._reader: Optional[asyncio.StreamReader] = None
        self._writer: Optional[asyncio.StreamWriter] = None
        self._partial_chunks = bytearray()
        self._send_lock = asyncio.Lock()

    async def connect(self) -> None:
        if self._sock is not None:
            self._reader, self._writer = await asyncio.open_unix_connection(sock=self._sock)
        else:
            self._reader, self._writer = await asyncio.open_unix_connection(self.socket_path)

    async def close(self) -> None:
        if self._writer is not None:
            with contextlib.suppress(Exception):
                self._writer.close()
                await asyncio.wait_for(self._writer.wait_closed(), timeout=1.5)
            self._writer = None
            self._reader = None

    async def send_plist(self, payload: dict[str, Any]) -> None:
        if self._writer is None:
            raise ConnectionError("Simulator Unix socket is not connected")
        raw_plist = plistlib.dumps(payload, fmt=plistlib.FMT_BINARY)
        async with self._send_lock:
            if not self.wrap_final_key:
                frame = struct.pack(">I", len(raw_plist)) + raw_plist
                self._writer.write(frame)
                await self._writer.drain()
                return

            # Chunked WIRPartialMessageKey / WIRFinalMessageKey framing
            offset = 0
            total = len(raw_plist)
            while offset < total or total == 0:
                end = min(offset + _CHUNK_SIZE, total)
                chunk = raw_plist[offset:end]
                key = "WIRFinalMessageKey" if end >= total else "WIRPartialMessageKey"
                envelope = plistlib.dumps({key: chunk}, fmt=plistlib.FMT_BINARY)
                self._writer.write(struct.pack(">I", len(envelope)) + envelope)
                offset = end
                if total == 0:
                    break
            await self._writer.drain()

    async def recv_plist(self) -> dict[str, Any]:
        if self._reader is None:
            raise ConnectionError("Simulator Unix socket is not connected")
        while True:
            hdr = await self._reader.readexactly(4)
            (size,) = struct.unpack(">I", hdr)
            if size > 64 * 1024 * 1024:
                raise WIPError(f"Simulator plist frame too large: {size} bytes")
            body = await self._reader.readexactly(size)
            decoded = plistlib.loads(body)
            if not isinstance(decoded, dict):
                continue
            if "WIRPartialMessageKey" in decoded:
                self._partial_chunks.extend(decoded["WIRPartialMessageKey"])
                continue
            if "WIRFinalMessageKey" in decoded:
                self._partial_chunks.extend(decoded["WIRFinalMessageKey"])
                full_bytes = bytes(self._partial_chunks)
                self._partial_chunks.clear()
                inner = plistlib.loads(full_bytes)
                if isinstance(inner, dict):
                    return inner
                continue
            return decoded


class SimulatorWebinspectorService:
    """Drop-in async equivalent of pymobiledevice3's WebinspectorService for iOS Simulators."""

    def __init__(
        self, udid: str, socket_path: str, *, sock: Optional[socket.socket] = None
    ) -> None:
        self.lockdown = SimpleNamespace(udid=udid)
        self.udid = udid
        self.socket_path = socket_path
        self._sock = sock
        self.connection_id = str(uuid.uuid4()).upper()
        self.state: Optional[str] = None
        self.connected_application: dict[str, Application] = {}
        self.application_pages: dict[str, dict[str, Page]] = {}
        self.wir_message_results: dict[int, Any] = {}
        self.wir_events: dict[str, deque[Any]] = {}
        self._conn = UnixPlistConnection(socket_path, sock=sock, wrap_final_key=False)
        self._recv_task: Optional[asyncio.Task[None]] = None
        self._connection_lost = False
        self._listing_event = asyncio.Event()
        self._receive_handlers = {
            "_rpc_reportCurrentState:": self._handle_report_current_state,
            "_rpc_reportConnectedApplicationList:": self._handle_report_connected_application_list,
            "_rpc_reportConnectedDriverList:": self._handle_noop,
            "_rpc_applicationSentListing:": self._handle_application_sent_listing,
            "_rpc_applicationUpdated:": self._handle_application_updated,
            "_rpc_applicationConnected:": self._handle_application_connected,
            "_rpc_applicationSentData:": self._handle_application_sent_data,
            "_rpc_applicationDisconnected:": self._handle_application_disconnected,
            "_rpc_reportAutomaticInspectionCandidate:": self._handle_noop,
        }

    @property
    def is_connected(self) -> bool:
        return not self._connection_lost

    async def connect(self) -> None:
        if self._recv_task is not None:
            return
        try:
            await self._conn.connect()
            await self._send_message("_rpc_reportIdentifier:")
            first = await asyncio.wait_for(self._conn.recv_plist(), timeout=5.0)
        except Exception:
            if self._sock is not None:
                raise
            # Retry once with chunked WIRFinalMessageKey wrapping if direct plist failed handshake
            await self._conn.close()
            self._conn = UnixPlistConnection(self.socket_path, wrap_final_key=True)
            await self._conn.connect()
            await self._send_message("_rpc_reportIdentifier:")
            first = await asyncio.wait_for(self._conn.recv_plist(), timeout=5.0)

        await self._handle_recv(first)
        self._recv_task = asyncio.create_task(self._receiving_task())

    async def close(self) -> None:
        self._connection_lost = True
        if self._recv_task is not None:
            self._recv_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._recv_task
            self._recv_task = None
        await self._conn.close()

    async def _receiving_task(self) -> None:
        try:
            while True:
                msg = await self._conn.recv_plist()
                await self._handle_recv(msg)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.debug("Simulator WebInspector receive loop ended (%s)", exc)
            self._connection_lost = True

    async def _handle_recv(self, plist: dict[str, Any]) -> None:
        selector = plist.get("__selector")
        arg = plist.get("__argument") or {}
        handler = self._receive_handlers.get(str(selector))
        if handler is not None:
            await handler(arg)

    async def _handle_noop(self, _arg: dict[str, Any]) -> None:
        return

    async def _handle_report_current_state(self, arg: dict[str, Any]) -> None:
        self.state = arg.get("WIRAutomationAvailabilityKey")

    async def _handle_report_connected_application_list(self, arg: dict[str, Any]) -> None:
        self.connected_application = {}
        app_dict = arg.get("WIRApplicationDictionaryKey") or {}
        for key, application in app_dict.items():
            app_obj = Application.from_application_dictionary(application)
            self.connected_application[key] = app_obj
            await self._send_message("_rpc_forwardGetListing:", {"WIRApplicationIdentifierKey": app_obj.id_})

    async def _handle_application_sent_listing(self, arg: dict[str, Any]) -> None:
        app_id = arg["WIRApplicationIdentifierKey"]
        known: dict[str, Page] = self.application_pages.get(app_id, {})
        pages: dict[str, Page] = {}
        for id_, page in (arg.get("WIRListingKey") or {}).items():
            if id_ in known:
                known[id_].update(page)
                pages[id_] = known[id_]
            else:
                pages[id_] = Page.from_page_dictionary(page)
        self.application_pages[app_id] = pages
        self._listing_event.set()

    async def _handle_application_updated(self, arg: dict[str, Any]) -> None:
        app_obj = Application.from_application_dictionary(arg)
        self.connected_application[app_obj.id_] = app_obj

    async def _handle_application_connected(self, arg: dict[str, Any]) -> None:
        app_obj = Application.from_application_dictionary(arg)
        self.connected_application[app_obj.id_] = app_obj
        await self._send_message("_rpc_forwardGetListing:", {"WIRApplicationIdentifierKey": app_obj.id_})

    async def _handle_application_sent_data(self, arg: dict[str, Any]) -> None:
        raw = arg.get("WIRMessageDataKey")
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8", errors="replace")
        response = json.loads(raw or "{}")
        if "id" in response:
            self.wir_message_results[response["id"]] = response
        else:
            self.session_events(arg.get("WIRDestinationKey", "")).append(response)

    async def _handle_application_disconnected(self, arg: dict[str, Any]) -> None:
        app_id = arg.get("WIRApplicationIdentifierKey")
        if app_id:
            self.connected_application.pop(app_id, None)
            self.application_pages.pop(app_id, None)

    async def get_open_application_pages(self, timeout: float = 0.6) -> list[ApplicationPage]:
        self._listing_event.clear()
        await self._send_message("_rpc_getConnectedApplications:", {})
        for app_id in list(self.connected_application.keys()):
            await self._send_message("_rpc_forwardGetListing:", {"WIRApplicationIdentifierKey": app_id})
        await asyncio.sleep(timeout)

        result: list[ApplicationPage] = []
        for app_id, app_obj in self.connected_application.items():
            pages = self.application_pages.get(app_id) or {}
            for page in pages.values():
                result.append(ApplicationPage(app_obj, page))
        return result

    async def setup_inspector_socket(
        self, session_id: str, app_id: str, page_id: int, automatically_pause: bool = False
    ) -> None:
        await self._send_message(
            "_rpc_forwardSocketSetup:",
            {
                "WIRApplicationIdentifierKey": app_id,
                "WIRPageIdentifierKey": page_id,
                "WIRSenderKey": session_id,
                "WIRMessageDataTypeChunkSupportedKey": 0,
                "WIRAutomaticallyPause": automatically_pause,
            },
        )

    async def send_socket_data(
        self, session_id: str, app_id: str, page_id: int, data: dict[str, Any]
    ) -> None:
        await self._send_message(
            "_rpc_forwardSocketData:",
            {
                "WIRApplicationIdentifierKey": app_id,
                "WIRPageIdentifierKey": page_id,
                "WIRSessionIdentifierKey": session_id,
                "WIRSenderKey": session_id,
                "WIRSocketDataKey": json.dumps(data).encode("utf-8"),
            },
        )

    async def teardown_inspector_socket(self, session_id: str, app_id: str, page_id: int) -> None:
        await self._send_message(
            "_rpc_forwardDidClose:",
            {
                "WIRApplicationIdentifierKey": app_id,
                "WIRPageIdentifierKey": page_id,
                "WIRSenderKey": session_id,
            },
        )
        self.wir_events.pop(session_id, None)

    def session_events(self, session_id: str) -> deque[Any]:
        return self.wir_events.setdefault(session_id, deque())

    async def _send_message(self, selector: str, args: Optional[dict[str, Any]] = None) -> None:
        if self._connection_lost:
            return
        body = dict(args or {})
        body["WIRConnectionIdentifierKey"] = self.connection_id
        try:
            await self._conn.send_plist({"__selector": selector, "__argument": body})
        except Exception as exc:
            logger.debug("Simulator WebInspector send failed (%s)", exc)
            self._connection_lost = True
