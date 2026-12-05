from __future__ import annotations

import pytest

from app.freeze_controller import (
    FREEZE_ANIMATIONS_JS,
    UNFREEZE_ANIMATIONS_JS,
    FreezeConflictError,
)
from app.mock_session import MockWIPSession


def test_freeze_scripts_under_usbmux_payload_threshold() -> None:
    assert len(FREEZE_ANIMATIONS_JS.encode("utf-8")) < 3500
    assert len(UNFREEZE_ANIMATIONS_JS.encode("utf-8")) < 3500
    assert "getAnimations" in FREEZE_ANIMATIONS_JS
    assert "requestAnimationFrame" in FREEZE_ANIMATIONS_JS
    assert "pauseAnimations" in FREEZE_ANIMATIONS_JS
    assert "animation-play-state:paused!important" in FREEZE_ANIMATIONS_JS


@pytest.mark.asyncio
async def test_freeze_animations_conflict_when_js_paused_and_force_mode() -> None:
    session = MockWIPSession("MOCK-IPHONE-27-2", "PID:4821", 1)
    await session.connect()

    await session.freeze.set_js_paused(True)
    assert session.js_state == "paused"

    with pytest.raises(FreezeConflictError):
        await session.freeze.set_animations_paused(True)

    # force=True briefly resumes, freezes animations, then re-pauses JS
    detail = await session.freeze.set_animations_paused(True, force=True)
    assert detail["frozen"] is True
    assert session.animations_paused is True
    assert session.js_state == "paused"


@pytest.mark.asyncio
async def test_freeze_both_strict_ordering() -> None:
    session = MockWIPSession("MOCK-IPHONE-27-2", "PID:4821", 1)
    await session.connect()

    await session.freeze.set_both_frozen(True)
    assert session.animations_paused is True
    assert session.js_state == "paused"

    # Animations (Runtime.evaluate) MUST execute before Debugger.pause
    eval_idx = session.call_history.index("Runtime.evaluate")
    pause_idx = session.call_history.index("Debugger.pause")
    assert eval_idx < pause_idx

    session.call_history.clear()
    await session.freeze.set_both_frozen(False)
    assert session.animations_paused is False
    assert session.js_state == "idle"

    # Debugger.resume MUST execute before unfreezing animations (Runtime.evaluate)
    resume_idx = session.call_history.index("Debugger.resume")
    unfreeze_idx = session.call_history.index("Runtime.evaluate")
    assert resume_idx < unfreeze_idx
