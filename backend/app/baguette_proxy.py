"""Async HTTP and WebSocket proxy to a locally running `baguette serve` instance."""

from __future__ import annotations

import asyncio
from typing import Any
from urllib.parse import urlparse

import httpx
import websockets
from fastapi import APIRouter, Request, Response, WebSocket, WebSocketDisconnect

from .config import settings

router = APIRouter(tags=["baguette"])

_HOP_BY_HOP = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "content-length",
    "accept-encoding",
}


def _baguette_ws_origin() -> str:
    parsed = urlparse(settings.baguette_origin)
    scheme = "wss" if parsed.scheme == "https" else "ws"
    return f"{scheme}://{parsed.netloc}"


def _build_proxy_headers(incoming_headers: Any) -> dict[str, str]:
    parsed = urlparse(settings.baguette_origin)
    out: dict[str, str] = {}
    for k, v in incoming_headers.items():
        lk = k.lower()
        if lk in _HOP_BY_HOP or lk in {"host", "origin", "referer", "sec-fetch-site"}:
            continue
        out[k] = v
    out["Host"] = parsed.netloc
    out["Origin"] = settings.baguette_origin
    out["Sec-Fetch-Site"] = "same-origin"
    return out


async def get_baguette_status() -> dict[str, Any]:
    """Probe whether `baguette serve` is reachable and fetch its device list."""
    url = f"{settings.baguette_origin.rstrip('/')}/devices.json"
    try:
        async with httpx.AsyncClient(timeout=1.5) as client:
            resp = await client.get(
                url,
                headers={
                    "Origin": settings.baguette_origin,
                    "Sec-Fetch-Site": "same-origin",
                },
            )
        if resp.status_code != 200:
            return {
                "reachable": False,
                "origin": settings.baguette_origin,
                "devices": [],
                "error": f"HTTP {resp.status_code}",
            }
        data = resp.json()
        devices = data.get("devices") if isinstance(data, dict) else data
        return {
            "reachable": True,
            "origin": settings.baguette_origin,
            "devices": devices if isinstance(devices, list) else [],
        }
    except Exception as exc:  # noqa: BLE001
        return {
            "reachable": False,
            "origin": settings.baguette_origin,
            "devices": [],
            "error": str(exc),
        }


@router.get("/api/baguette/status")
async def baguette_status() -> dict[str, Any]:
    return await get_baguette_status()


@router.api_route(
    "/baguette-proxy/{path:path}",
    methods=["GET", "POST", "PUT", "DELETE", "OPTIONS", "HEAD"],
)
async def baguette_http_proxy(path: str, request: Request) -> Response:
    base = settings.baguette_origin.rstrip("/")
    target_url = f"{base}/{path}"
    if request.url.query:
        target_url = f"{target_url}?{request.url.query}"

    headers = _build_proxy_headers(request.headers)
    body = await request.body()

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            upstream = await client.request(
                method=request.method,
                url=target_url,
                headers=headers,
                content=body if body else None,
            )
    except httpx.RequestError as exc:
        return Response(
            content=f'{{"ok":false,"error":"Baguette server unreachable: {exc}"}}',
            status_code=502,
            media_type="application/json",
        )

    resp_headers = {
        k: v
        for k, v in upstream.headers.items()
        if k.lower() not in _HOP_BY_HOP
    }
    return Response(
        content=upstream.content,
        status_code=upstream.status_code,
        headers=resp_headers,
    )


@router.websocket("/baguette-proxy/{path:path}")
async def baguette_ws_proxy(websocket: WebSocket, path: str) -> None:
    await websocket.accept()
    ws_base = _baguette_ws_origin()
    target_url = f"{ws_base}/{path}"
    if websocket.url.query:
        target_url = f"{target_url}?{websocket.url.query}"

    try:
        async with websockets.connect(
            target_url,
            origin=settings.baguette_origin,
            additional_headers={"Sec-Fetch-Site": "same-origin"},
            max_size=16 * 1024 * 1024,
        ) as upstream:

            async def client_to_upstream() -> None:
                while True:
                    msg = await websocket.receive()
                    if msg["type"] == "websocket.disconnect":
                        break
                    if msg.get("text") is not None:
                        await upstream.send(msg["text"])
                    elif msg.get("bytes") is not None:
                        await upstream.send(msg["bytes"])

            async def upstream_to_client() -> None:
                async for msg in upstream:
                    if isinstance(msg, bytes):
                        await websocket.send_bytes(msg)
                    else:
                        await websocket.send_text(msg)

            t1 = asyncio.create_task(client_to_upstream())
            t2 = asyncio.create_task(upstream_to_client())
            done, pending = await asyncio.wait(
                {t1, t2}, return_when=asyncio.FIRST_COMPLETED
            )
            for task in pending:
                task.cancel()
            for task in done:
                exc = task.exception()
                if exc and not isinstance(exc, WebSocketDisconnect):
                    raise exc
    except WebSocketDisconnect:
        pass
    except Exception:
        try:
            await websocket.close(code=1011)
        except Exception:
            pass
