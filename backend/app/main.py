"""FastAPI entrypoint for the ios-h5-devtools local daemon and Web Workbench."""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
from contextlib import asynccontextmanager
from typing import Any, Optional

import uvicorn
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .baguette_proxy import router as baguette_router
from .config import settings
from .device_manager import DeviceManager
from .freeze_controller import FreezeConflictError
from .wip_session import WIPError

logger = logging.getLogger(__name__)


class FreezeRequest(BaseModel):
    animations: Optional[bool] = None
    js: Optional[bool] = None
    both: Optional[bool] = None
    inspect: Optional[bool] = None
    force: bool = False


class EvalRequest(BaseModel):
    expression: str
    callFrameId: Optional[str] = None
    returnByValue: bool = False


def create_app(*, mock_mode: Optional[bool] = None) -> FastAPI:
    manager = DeviceManager(mock_mode=mock_mode)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        yield
        await manager.close_all()

    app = FastAPI(title="ios-h5-devtools", version="0.1.0", lifespan=lifespan)
    app.state.device_manager = manager
    app.include_router(baguette_router)

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        return {
            "ok": True,
            "mock_mode": manager.mock_mode,
            "active_sessions": len(manager.list_sessions()),
        }

    @app.get("/api/devices")
    async def get_devices() -> dict[str, Any]:
        devices = await manager.list_devices()
        return {"ok": True, "mock_mode": manager.mock_mode, "devices": devices}

    @app.get("/api/devices/{udid}/targets")
    async def get_targets(udid: str) -> dict[str, Any]:
        try:
            targets = await manager.list_targets(udid)
            return {"ok": True, "udid": udid, "targets": targets}
        except WIPError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @app.get("/api/sessions")
    async def get_sessions() -> dict[str, Any]:
        return {"ok": True, "sessions": manager.list_sessions()}

    @app.post("/api/sessions/{udid}/{app_id}/{page_id}/freeze")
    async def control_freeze(
        udid: str, app_id: str, page_id: int, req: FreezeRequest
    ) -> dict[str, Any]:
        try:
            session = await manager.get_or_create_session(udid, app_id, page_id)
        except WIPError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

        detail: dict[str, Any] = {}
        try:
            if req.both is not None:
                detail["both"] = await session.freeze.set_both_frozen(req.both)
            else:
                if req.animations is not None:
                    detail["animations"] = await session.freeze.set_animations_paused(
                        req.animations, force=req.force
                    )
                if req.js is not None:
                    detail["js"] = await session.freeze.set_js_paused(req.js)
            if req.inspect is not None:
                detail["inspect"] = await session.freeze.set_inspect_mode(req.inspect)
        except FreezeConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except WIPError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

        return {**session.state_dict(), "ok": True, "detail": detail}

    @app.post("/api/sessions/{udid}/{app_id}/{page_id}/eval")
    async def evaluate_js(
        udid: str, app_id: str, page_id: int, req: EvalRequest
    ) -> dict[str, Any]:
        try:
            session = await manager.get_or_create_session(udid, app_id, page_id)
            if req.callFrameId:
                res = await session.call(
                    "Debugger.evaluateOnCallFrame",
                    {
                        "callFrameId": req.callFrameId,
                        "expression": req.expression,
                        "returnByValue": req.returnByValue,
                        "generatePreview": True,
                    },
                )
            else:
                await session.ensure_domain("Runtime")
                res = await session.call(
                    "Runtime.evaluate",
                    {
                        "expression": req.expression,
                        "objectGroup": "console",
                        "includeCommandLineAPI": True,
                        "returnByValue": req.returnByValue,
                        "generatePreview": True,
                        "userGesture": True,
                    },
                )
        except WIPError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

        return {"ok": True, "result": res.get("result"), "wasThrown": bool(res.get("wasThrown"))}

    @app.websocket("/ws/inspect/{udid}/{app_id}/{page_id}")
    async def ws_inspect(websocket: WebSocket, udid: str, app_id: str, page_id: int) -> None:
        await websocket.accept()
        try:
            session = await manager.get_or_create_session(udid, app_id, page_id)
        except WIPError as exc:
            await websocket.send_text(
                json.dumps({"method": "H5DT.error", "params": {"message": str(exc)}})
            )
            await websocket.close(code=1011)
            return

        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=1000)

        def _enqueue(ev: dict[str, Any]) -> None:
            try:
                queue.put_nowait(ev)
            except asyncio.QueueFull:
                # Drop oldest buffered event rather than letting memory grow unbounded
                try:
                    queue.get_nowait()
                    queue.put_nowait(ev)
                except Exception:
                    pass

        unsub = session.subscribe(_enqueue)
        await websocket.send_text(
            json.dumps({"method": "H5DT.sessionState", "params": session.state_dict()})
        )

        async def sender() -> None:
            while True:
                ev = await queue.get()
                await websocket.send_text(json.dumps(ev))

        async def receiver() -> None:
            while True:
                raw = await websocket.receive_text()
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                req_id = msg.get("id")
                method = msg.get("method", "")
                params = msg.get("params") or {}
                if not method:
                    continue
                try:
                    res = await session.call(method, params)
                    if req_id is not None:
                        await websocket.send_text(json.dumps({"id": req_id, "result": res}))
                except WIPError as exc:
                    if req_id is not None:
                        await websocket.send_text(
                            json.dumps({"id": req_id, "error": {"message": str(exc)}})
                        )
                except Exception as exc:
                    if req_id is not None:
                        await websocket.send_text(
                            json.dumps({"id": req_id, "error": {"message": str(exc)}})
                        )

        send_task = asyncio.create_task(sender())
        recv_task = asyncio.create_task(receiver())
        try:
            done, pending = await asyncio.wait(
                {send_task, recv_task}, return_when=asyncio.FIRST_COMPLETED
            )
            for t in pending:
                t.cancel()
            for t in done:
                exc = t.exception()
                if exc and not isinstance(exc, (WebSocketDisconnect, asyncio.CancelledError)):
                    logger.debug("WS inspect ended with error: %s", exc)
        except WebSocketDisconnect:
            pass
        finally:
            unsub()

    dist_dir = settings.frontend_dist_dir
    if (dist_dir / "assets").is_dir():
        app.mount(
            "/assets",
            StaticFiles(directory=str(dist_dir / "assets")),
            name="frontend-assets",
        )

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        if full_path.startswith(("api/", "ws/", "baguette-proxy/")):
            return JSONResponse({"ok": False, "error": "Not found"}, status_code=404)
        index_file = dist_dir / "index.html"
        if index_file.is_file():
            return FileResponse(str(index_file))
        return JSONResponse(
            {
                "ok": True,
                "message": "Frontend not built yet. Run `pnpm build` in frontend/ or start Vite dev server.",
            }
        )

    return app


def main() -> None:
    parser = argparse.ArgumentParser(description="ios-h5-devtools daemon")
    parser.add_argument("--host", default=settings.host)
    parser.add_argument("--port", type=int, default=settings.port)
    parser.add_argument("--mock", action="store_true", help="Use offline mock iOS 27.2 device")
    args = parser.parse_args()

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )
    app = create_app(mock_mode=args.mock or settings.mock_mode)
    uvicorn.run(app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
