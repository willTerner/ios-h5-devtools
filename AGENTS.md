# AGENTS.md

Repository guidance for AI coding agents and contributors working in `ios-h5-devtools`.

> **Workspace boundary**: Git and development tasks for this tool live strictly inside `ios-h5-devtools/`. Never treat the parent workspace directory as this repository's root.

---

## 1. Architecture & File Map

- `README.md` / `README.zh-CN.md`: Default English documentation (`README.md`) and Simplified Chinese counterpart (`README.zh-CN.md`).
- `start.sh`: Launches `backend/.venv/bin/python -m app.main --host "$HOST" --port "$PORT" "$@"` from `backend/`, serving REST/WS APIs and built `frontend/dist/`.
- `package-source.sh`: Packages git-committed source code (`git archive --format=zip`) into `dist/ios-h5-devtools-<YYYYMMDD>-<short_sha>.zip`.
- `backend/app/`:
  - `main.py`: FastAPI entrypoint (`create_app`), REST endpoints (`/api/health`, `/api/language`, `/api/devices`, `/api/devices/{udid}/targets`, `/api/sessions`, `/api/sessions/{udid}/{app_id}/{page_id}/freeze`, `/api/sessions/{udid}/{app_id}/{page_id}/eval`), WebSocket `/ws/inspect/{udid}/{app_id}/{page_id}`, HTTP/WS locale middleware, `--lang` CLI option, and SPA asset hosting (`frontend/dist/`).
  - `config.py`: `Settings` dataclass (`IOS_H5_DEVTOOLS_*` env vars, including `IOS_H5_DEVTOOLS_LANG`).
  - `i18n.py`: `SUPPORTED_LANGS`, `normalize_lang`, `parse_accept_language`, `resolve_lang`, and `ContextVar`-backed `t(...)` for localized backend errors and hints.
  - `device_manager.py`: `DeviceManager` — discovers real iPhones (`usbmux` + `tunneld` RSD fallback) and `Booted` iOS Simulators, caches `WebinspectorService` per UDID, and manages `BaseWIPSession` lifecycle.
  - `wip_session.py`: `BaseWIPSession`, `RealWIPSession`, `WIPError` — native WebKit Inspector Protocol (WIP) multiplexing (`Target.sendMessageToTarget` / `Target.dispatchMessageFromTarget` + flat `WIRTypeJavaScript` path) and domain virtualization/tracking.
  - `simulator_inspector.py`: `SimulatorWebinspectorService`, `parse_simctl_booted_devices`, direct Unix domain socket client for `com.apple.webinspectord_sim.socket` (no `sudo`).
  - `freeze_controller.py`: `FreezeController`, `FreezeConflictError`, `FREEZE_ANIMATIONS_JS`, `UNFREEZE_ANIMATIONS_JS`, `DEFAULT_HIGHLIGHT_CONFIG`.
  - `baguette_proxy.py`: Same-origin HTTP & WebSocket proxy under `/baguette-proxy/{path:path}` and `/api/baguette/status` forwarding to `settings.baguette_origin` (`http://127.0.0.1:8421`).
  - `mock_session.py`: `MockWIPSession`, `MOCK_DEVICE_INFO`, `MOCK_TARGETS` for offline `--mock` UI development and integration tests.
- `backend/tests/`: `test_api_ws.py`, `test_freeze_script.py`, `test_i18n.py`, `test_simulator_inspector.py`, `test_wip_protocol.py`.
- `frontend/src/`:
  - `App.tsx`, `main.tsx`, `styles/app.css`
  - `i18n/`: `index.ts` (i18next init, detection, backend sync), `i18next.d.ts` (`CustomTypeOptions`), `locales/zh-CN.ts`, `locales/en.ts`
  - `lib/`: `rpc.ts` (`WIPClient`, `postFreezeControl`), `animationAgent.ts` (chunked `<3.5 KB` WAAPI animation controller + timeline grouping), `ringBuffer.ts` (`RingBuffer`), `types.ts`
  - `components/`: `TopBar.tsx`, `DevicePane.tsx`, `SplitResizer.tsx` (`SplitResizer`, `useResizableWidth`), `ElementsPanel.tsx`, `StylesPanel.tsx`, `NetworkPanel.tsx`, `ConsolePanel.tsx`, `SourcesPanel.tsx`, `AnimationsPanel.tsx`
- `baguette-plugin/h5-devtools/`: `baguette-plugin.json`, `bin/i18n.py`, `bin/targets.py`, `bin/controls.py`, `bin/console.py`.

---

## 2. Build, Run & Verification Commands

Run these checks after changes matching the modified area:

```bash
# Backend unit & protocol integration tests (pytest.ini_options in backend/pyproject.toml)
cd backend && .venv/bin/pytest -v

# Frontend TypeScript check & production build (required for start.sh to serve UI updates)
cd frontend && pnpm exec tsc --noEmit && pnpm build

# Baguette plugin manifest & command validation
baguette plugin validate ./baguette-plugin/h5-devtools
```

Runtime commands:

```bash
./start.sh                 # Production UI + backend at http://127.0.0.1:9333
./start.sh --mock          # Offline Mock iOS 27.2 device
cd frontend && pnpm dev    # Vite HMR dev server at http://127.0.0.1:5173
baguette serve --plugin-dir ./baguette-plugin
```

- After changing **frontend** code, run `pnpm exec tsc --noEmit && pnpm build`; the running backend reads `frontend/dist/` on disk.
- After changing **backend** Python files, restart `./start.sh` cleanly.

---

## 3. Critical Protocol & Implementation Invariants

### WebKit Inspector Protocol (Direct WIP — Not CDP)
- **No `DOM.enable`**: WebKit rejects `DOM.enable`. `BaseWIPSession.handle_domain_lifecycle` virtualizes it, and `ensure_domain("DOM")` calls `DOM.getDocument`.
- **No `Page.navigate`**: WebKit has no `Page.navigate` method. Navigate in-page via `Runtime.evaluate` scheduling `location.href = ...` inside `setTimeout(..., 0)` so synchronous evaluation replies before the target commits/swaps. Reload tries `Page.reload` and falls back to `setTimeout(() => location.reload(), 0)`.
- **`Network.enable`**: Strip Chrome-only options (`wip_session.py` overrides `params = {}`) because WebKit rejects unknown fields.
- **`Debugger.enable`**: Always follow with `Debugger.setBreakpointsActive(true)` and `Debugger.setPauseOnDebuggerStatements(true)`, otherwise WebKit ignores breakpoints and `debugger` statements.
- **Element Inspect (`审查元素`)**:
  - `FreezeController.set_inspect_mode(True)` MUST call `ensure_domain("Inspector")` in addition to `DOM`; WebKit suppresses `Inspector.inspect` unless `Inspector` is enabled.
  - `ElementsPanel.tsx` must subscribe to `Inspector.inspect` (resolved via `DOM.requestNode({ objectId })`), `DOM.inspect`, `DOM.inspectNodeRequested`, and dynamic DOM events (`DOM.childNodeInserted`, `DOM.childNodeCountUpdated`, `DOM.shadowRootPushed` / `Popped`).
  - Receiving any inspect pick event resets `session.inspect_mode = False` and emits `H5DT.sessionState`.
- **Lazy domains & device cache**: Keep `enabled_domains` empty on initial session connect (`test_api_ws.py` & `test_wip_protocol.py` assert this), and preserve per-UDID `WebinspectorService` caching in `DeviceManager` to avoid Apple's ~10s consecutive-session cooldown.
- **WebKit `Animation` domain limitation & `AnimationsPanel`**:
  - iOS WebKit exposes `Animation.enable`, `Animation.disable`, `Animation.requestEffectTarget`, `Animation.resolveAnimation`, and `Animation.animationCreated` events, **NOT** CDP's `Animation.setPlaybackRate`, `Animation.getPlaybackRate`, `Animation.setPaused`, or `Animation.seekAnimations`.
  - `BaseWIPSession._pause_single_animation` MUST use `Animation.resolveAnimation` + `Runtime.callFunctionOn` (`this.pause()`) + `Runtime.releaseObjectGroup`, never `Animation.setPaused`.
  - `AnimationsPanel.tsx` uses `animationAgent.ts` (`ANIM_INSTALL_CHUNKS`, each strictly `< 3500` bytes UTF-8) driving `document.getAnimations({ subtree: true })` via WAAPI (`pause()` before `currentTime = ms`, `updatePlaybackRate` when running, modulo cycle display for infinite animations because JSON serializes `Infinity` as `null`).

### Animation Freeze & JS Pause
- `FREEZE_ANIMATIONS_JS` and `UNFREEZE_ANIMATIONS_JS` in `freeze_controller.py` MUST stay strictly `< 3500` bytes UTF-8 (enforced by module assertions) to avoid usbmux large-payload stalls.
- `FreezeController.set_both_frozen(True)` executes strictly **`freeze animations -> Debugger.enable -> Debugger.pause`**, and unfreezes **`Debugger.resume -> unfreeze animations`**.
- `set_animations_paused(..., force=False)` MUST raise `FreezeConflictError` (HTTP `409`) if `js_state == "paused"`.

### Baguette 0.5.7 Gesture Wire Protocol (`DevicePane.tsx`)
- Streaming single-finger drag & scroll uses `touch1-down`, `touch1-move`, `touch1-up` (`touch2-*` for `Ctrl+wheel` pinch, `tap` with `duration: 0.05` for short clicks).
- `swipe` uses `{ type: "swipe", startX, startY, endX, endY, width, height, duration }` — **never** `{ from, to }` — and does NOT activate bottom-edge iOS system gestures.
- Bottom/top system gestures (Home, App Switcher, app bar switching, Notification/Control Center) MUST stream `touch1-*` with `edge: "bottom" | "top"` (`BOTTOM_EDGE_NORM = 0.93`, `TOP_EDGE_NORM = 0.07`). Omit the `edge` field completely when not on an edge (`edge: ""` or `null` causes Baguette to treat it as an explicit named edge).
- Real iPhones over USB generally do not expose `buttons` in `abilities`; `Home` uses a fast bottom-edge flick and `切换 App` uses an eased short upward drag plus stationary `touch1-move` hold frames so velocity settles before `touch1-up`.

### Frontend & Plugin Conventions
- **Preact (`strict: true`)**: Use native DOM event types (`PointerEvent`, `KeyboardEvent`, `WheelEvent`, `MouseEvent`), not React synthetic types.
- **Hidden mounted tabs**: `App.tsx` keeps visited tabs mounted with `display: none`. Any global `keydown` handler inside a panel (like the `H` hide/show shortcut in `ElementsPanel.tsx`) MUST guard with `ref.current?.offsetParent !== null` and ignore editable inputs.
- **Hide/show DOM node**: Uses `visibility: hidden !important; /* devtools-hide */` in inline `style` + fallback original-style map, keeping `StylesPanel` synced via `DOM.attributeModified`/`DOM.attributeRemoved`. Never call `.test()` on a `/g` regex literal.
- **Memory safety**: Keep `RingBuffer(500)` caps in `NetworkPanel` and `ConsolePanel`, keep `NetworkPanel`'s `512 * 1024` preview limit, and call `Runtime.releaseObjectGroup({ objectGroup: "console" })` on Console clear.
- **Baguette plugin scripts**: `baguette-plugin/h5-devtools/bin/*.py` execute under `/usr/bin/python3` and MUST use Python 3 standard library modules only.

### Internationalization & Multilingual Compatibility (i18n)
- **Supported locales**: `en` (default fallback) and `zh-CN`. Never leave hardcoded, untranslated user-facing copy in frontend components, backend user-facing errors/hints, or Baguette plugin scripts.
- **Frontend (`react-i18next` + `i18next`)**:
  - Use `useTranslation()` in components and `i18n.t(...)` in non-component modules (`rpc.ts`).
  - Keep `frontend/src/i18n/locales/zh-CN.ts` and `frontend/src/i18n/locales/en.ts` in strict key parity (enforced via `DeepString<typeof zhCN>` and `i18next.d.ts` `CustomTypeOptions`).
  - Keep `"react"` and `"react-dom"` mapped to `preact/compat` in `frontend/tsconfig.json` `paths`, keep `useSuspense: false` for synchronous rendering, and avoid `<Trans>` Preact VNode issues by using interpolation or split keys.
  - Send `X-Language` on REST calls and `?lang=` on WebSocket connections; switch UI languages via `changeAppLanguage(...)` so `localStorage`, `document.documentElement.lang`, and `PUT /api/language` stay synchronized.
- **Backend (`backend/app/i18n.py`)**:
  - Put all user-facing errors and hints in both `en` and `zh-CN` inside `backend/app/i18n.py` and render via `t(...)`.
  - Preserve resolution precedence (`X-Language` / WS `?lang=` → `app.state.lang` via `PUT /api/language` / `IOS_H5_DEVTOOLS_LANG` / `--lang` → `Accept-Language` → `en`) and always reset the `ContextVar` token in `finally`.
- **Baguette Plugin (`baguette-plugin/h5-devtools/bin/`)**:
  - Put all user-facing plugin strings in both `en` and `zh-CN` inside `bin/i18n.py` (`tr(lang, ...)`), remaining strictly Python 3.9+ stdlib-only (`from __future__ import annotations`).
  - Preserve the language resolution order (`IOS_H5_DEVTOOLS_LANG` → stdin `lang`/`locale` → daemon `GET /api/language` → `LC_ALL`/`LC_MESSAGES`/`LANG` → macOS `AppleLanguages` → `en`) and forward `X-Language` on daemon HTTP calls.
- **Documentation**:
  - `README.md` is the **default English** README; `README.zh-CN.md` is the Simplified Chinese counterpart.
  - Update **both** `README.md` and `README.zh-CN.md` whenever user-facing features, CLI flags, env vars, or workflows change, keeping their cross-links and TOC anchors intact.
