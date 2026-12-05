from __future__ import annotations

import asyncio
import json
import plistlib
import socket
import struct
from typing import Any

import pytest

from app.simulator_inspector import (
    SimulatorWebinspectorService,
    parse_simctl_booted_devices,
)
from app.wip_session import RealWIPSession


def test_parse_simctl_booted_devices() -> None:
    payload = {
        "devices": {
            "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [
                {
                    "udid": "SIM-27-2-IPHONE",
                    "name": "iPhone 18 Pro",
                    "state": "Booted",
                    "isAvailable": True,
                },
                {
                    "udid": "SIM-27-2-SHUTDOWN",
                    "name": "iPhone 17e",
                    "state": "Shutdown",
                    "isAvailable": True,
                },
            ],
            "com.apple.CoreSimulator.SimRuntime.iOS-26-2": [
                {
                    "udid": "SIM-26-2-IPAD",
                    "name": "iPad Pro 13-inch",
                    "state": "Booted",
                    "isAvailable": True,
                },
                {
                    "udid": "SIM-26-2-UNAVAIL",
                    "name": "iPhone Air",
                    "state": "Booted",
                    "isAvailable": False,
                },
            ],
        }
    }
    parsed = parse_simctl_booted_devices(payload)
    assert len(parsed) == 2
    assert parsed[0] == {
        "udid": "SIM-27-2-IPHONE",
        "name": "iPhone 18 Pro (Simulator)",
        "device_class": "iPhone",
        "ios_version": "27.2",
        "connection_type": "simulator",
        "ready": True,
    }
    assert parsed[1]["device_class"] == "iPad"
    assert parsed[1]["ios_version"] == "26.2"
    assert parsed[1]["connection_type"] == "simulator"


async def _read_plist_frame(reader: asyncio.StreamReader, buf: bytearray) -> dict[str, Any]:
    while True:
        hdr = await reader.readexactly(4)
        (size,) = struct.unpack(">I", hdr)
        raw = await reader.readexactly(size)
        decoded = plistlib.loads(raw)
        if "WIRPartialMessageKey" in decoded:
            buf.extend(decoded["WIRPartialMessageKey"])
            continue
        if "WIRFinalMessageKey" in decoded:
            buf.extend(decoded["WIRFinalMessageKey"])
            full = bytes(buf)
            buf.clear()
            return plistlib.loads(full)
        return decoded


async def _write_plist_frame(
    writer: asyncio.StreamWriter, payload: dict[str, Any], *, chunked: bool = False
) -> None:
    raw = plistlib.dumps(payload, fmt=plistlib.FMT_BINARY)
    if not chunked:
        writer.write(struct.pack(">I", len(raw)) + raw)
        await writer.drain()
        return

    mid = max(1, len(raw) // 2)
    for key, part in (("WIRPartialMessageKey", raw[:mid]), ("WIRFinalMessageKey", raw[mid:])):
        env = plistlib.dumps({key: part}, fmt=plistlib.FMT_BINARY)
        writer.write(struct.pack(">I", len(env)) + env)
    await writer.drain()


@pytest.mark.asyncio
@pytest.mark.parametrize("chunked", [False, True])
async def test_simulator_webinspector_and_wip_session_unix_socket(chunked: bool) -> None:
    client_sock, server_sock = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)
    await _run_unix_socket_test(client_sock, server_sock, chunked)


async def _run_unix_socket_test(
    client_sock: socket.socket, server_sock: socket.socket, chunked: bool
) -> None:
    seen_teardown = asyncio.Event()
    sent_inner_methods: list[str] = []

    async def handle_client(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        buf = bytearray()
        conn_id = ""
        try:
            while True:
                msg = await _read_plist_frame(reader, buf)
                sel = msg.get("__selector")
                arg = msg.get("__argument") or {}
                conn_id = arg.get("WIRConnectionIdentifierKey", conn_id)

                if sel == "_rpc_reportIdentifier:":
                    await _write_plist_frame(
                        writer,
                        {
                            "__selector": "_rpc_reportCurrentState:",
                            "__argument": {"WIRAutomationAvailabilityKey": "WIRAutomationAvailabilityAvailable"},
                        },
                        chunked=chunked,
                    )
                elif sel == "_rpc_getConnectedApplications:":
                    await _write_plist_frame(
                        writer,
                        {
                            "__selector": "_rpc_reportConnectedApplicationList:",
                            "__argument": {
                                "WIRApplicationDictionaryKey": {
                                    "PID:555": {
                                        "WIRApplicationIdentifierKey": "PID:555",
                                        "WIRApplicationBundleIdentifierKey": "com.apple.mobilesafari",
                                        "WIRApplicationNameKey": "Safari",
                                        "WIRIsApplicationActiveKey": 1,
                                        "WIRIsApplicationProxyKey": False,
                                        "WIRIsApplicationReadyKey": True,
                                    }
                                }
                            },
                        },
                        chunked=chunked,
                    )
                elif sel == "_rpc_forwardGetListing:":
                    await _write_plist_frame(
                        writer,
                        {
                            "__selector": "_rpc_applicationSentListing:",
                            "__argument": {
                                "WIRApplicationIdentifierKey": "PID:555",
                                "WIRListingKey": {
                                    "1": {
                                        "WIRPageIdentifierKey": 1,
                                        "WIRTypeKey": "WIRTypeWebPage",
                                        "WIRTitleKey": "Simulator Demo",
                                        "WIRURLKey": "https://example.local/demo",
                                    }
                                },
                            },
                        },
                        chunked=chunked,
                    )
                elif sel == "_rpc_forwardSocketSetup:":
                    sender = arg["WIRSenderKey"]
                    created = {
                        "method": "Target.targetCreated",
                        "params": {"targetInfo": {"targetId": "page-1", "type": "page"}},
                    }
                    await _write_plist_frame(
                        writer,
                        {
                            "__selector": "_rpc_applicationSentData:",
                            "__argument": {
                                "WIRApplicationIdentifierKey": "PID:555",
                                "WIRDestinationKey": sender,
                                "WIRMessageDataKey": json.dumps(created).encode("utf-8"),
                            },
                        },
                        chunked=chunked,
                    )
                elif sel == "_rpc_forwardSocketData:":
                    sender = arg["WIRSenderKey"]
                    outer = json.loads(arg["WIRSocketDataKey"].decode("utf-8"))
                    if "id" in outer:
                        await _write_plist_frame(
                            writer,
                            {
                                "__selector": "_rpc_applicationSentData:",
                                "__argument": {
                                    "WIRApplicationIdentifierKey": "PID:555",
                                    "WIRDestinationKey": sender,
                                    "WIRMessageDataKey": json.dumps({"id": outer["id"], "result": {}}).encode("utf-8"),
                                },
                            },
                            chunked=chunked,
                        )
                    if outer.get("method") == "Target.sendMessageToTarget":
                        inner = json.loads(outer["params"]["message"])
                        method = inner["method"]
                        sent_inner_methods.append(method)
                        if method == "Inspector.initialized":
                            continue
                        if method == "DOM.getDocument":
                            res = {"root": {"nodeId": 1, "nodeName": "#document"}}
                        elif method == "Runtime.evaluate":
                            res = {"result": {"type": "string", "value": "Simulator Demo"}}
                        else:
                            res = {}
                        dispatch = {
                            "method": "Target.dispatchMessageFromTarget",
                            "params": {
                                "targetId": outer["params"]["targetId"],
                                "message": json.dumps({"id": inner["id"], "result": res}),
                            },
                        }
                        await _write_plist_frame(
                            writer,
                            {
                                "__selector": "_rpc_applicationSentData:",
                                "__argument": {
                                    "WIRApplicationIdentifierKey": "PID:555",
                                    "WIRDestinationKey": sender,
                                    "WIRMessageDataKey": json.dumps(dispatch).encode("utf-8"),
                                },
                            },
                            chunked=chunked,
                        )
                elif sel == "_rpc_forwardDidClose:":
                    seen_teardown.set()
        except asyncio.IncompleteReadError:
            pass
        finally:
            writer.close()

    server_reader, server_writer = await asyncio.open_unix_connection(sock=server_sock)
    server_task = asyncio.create_task(handle_client(server_reader, server_writer))
    try:
        inspector = SimulatorWebinspectorService("SIM-27-2-IPHONE", "", sock=client_sock)
        await inspector.connect()
        pages = await inspector.get_open_application_pages(timeout=0.1)
        assert len(pages) == 1
        app_obj, page_obj = pages[0].application, pages[0].page
        assert app_obj.name == "Safari"
        assert page_obj.web_title == "Simulator Demo"

        sess = RealWIPSession(inspector, app_obj, page_obj)
        await sess.connect()
        doc = await sess.call("DOM.getDocument", {"depth": 1})
        assert doc["root"]["nodeId"] == 1

        ev = await sess.call("Runtime.evaluate", {"expression": "document.title"})
        assert ev["result"]["value"] == "Simulator Demo"

        await sess.ensure_domain("Debugger")
        assert "Debugger.setBreakpointsActive" in sent_inner_methods
        assert "Debugger.setPauseOnDebuggerStatements" in sent_inner_methods

        await sess.close()
        await asyncio.wait_for(seen_teardown.wait(), timeout=2.0)
        await inspector.close()
    finally:
        server_task.cancel()
        try:
            await server_task
        except asyncio.CancelledError:
            pass
