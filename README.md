# ios-h5-devtools

English | [简体中文](README.zh-CN.md)

A lightweight, low-memory **`WKWebView` H5 debugging toolkit for real iPhones (iOS 16.4–27.2+) and iOS Simulators**. By speaking directly over the native WebKit Inspector Protocol instead of the memory-heavy Safari Remote Web Inspector, it provides a 6-panel Web DevTools workbench alongside Baguette 0.5.7 screen streaming and sidebar plugin integration.

---

## Table of Contents

- [Features](#features)
- [Directory Structure](#directory-structure)
- [Requirements](#requirements)
- [First-Time Setup](#first-time-setup)
- [Device Preparation](#device-preparation)
  - [Real iPhone (iOS 16.4–27.2+)](#real-iphone-ios-164272)
  - [iOS Simulator (No sudo)](#ios-simulator-no-sudo)
- [Launch Modes](#launch-modes)
  - [Standard Launch (Production Frontend + Backend)](#standard-launch-production-frontend--backend)
  - [Offline Demo Without a Device (Mock Mode)](#offline-demo-without-a-device-mock-mode)
  - [Custom Listen Address & Environment Variables](#custom-listen-address--environment-variables)
  - [Frontend Hot-Reload Development Mode](#frontend-hot-reload-development-mode)
  - [Baguette Integration (Screen Streaming + Touch + Sidebar Plugin)](#baguette-integration-screen-streaming--touch--sidebar-plugin)
- [Usage Guide](#usage-guide)
  - [Top Control Bar (TopBar)](#top-control-bar-topbar)
  - [Left Baguette Screen Pane](#left-baguette-screen-pane)
  - [Elements & Styles Panel](#elements--styles-panel)
  - [Network Panel](#network-panel)
  - [Console Panel](#console-panel)
  - [Sources Panel (JS Breakpoint Debugging)](#sources-panel-js-breakpoint-debugging)
  - [Animations Panel (Playback Speed, Pause & Frame Scrubbing)](#animations-panel-playback-speed-pause--frame-scrubbing)
  - [Baguette Sidebar Plugin (3 Panels)](#baguette-sidebar-plugin-3-panels)
- [Troubleshooting](#troubleshooting)
- [Development & Verification Commands](#development--verification-commands)

---

## Features

1. **Low-Memory On-Demand Domain Activation**: Only basic inspection domains are activated when needed; high-overhead `Network` capture and `Debugger` (Sources) remain disabled by default to prevent `WebContent` / JSC JIT memory spikes on physical devices.
2. **Real Device & iOS Simulator Support**:
   - Physical iPhones connect directly to `webinspectord` over `usbmux` first (no `sudo`), falling back automatically to `tunneld` (for iOS 17+ / 27.2+ RemoteXPC).
   - Booted iOS Simulators are discovered and connected automatically via the local `com.apple.webinspectord_sim.socket` Unix socket—no `sudo` or pairing needed.
3. **Elements & Styles**: Live lazy-loading DOM tree with dynamic synchronization (supports `#shadow-root`, `iframe contentDocument`, and live node mutations), hover highlight & on-device touch inspect auto-reveal (expands ancestor chain and scrolls smoothly), **element context menu** (Hide/Show element `[H]`, Expand/Collapse children, Delete), double-click attribute editing, inline/rule CSS editing/toggling/adding, Computed styles filter, and Box Model inspection.
4. **Network (On-Demand)**: Uses a bounded 500-entry `RingBuffer` when enabled, fetches response bodies on demand only when clicked (with 512 KB inline preview truncation + full download), and can be toggled off anytime to free device buffers.
5. **Console**: Streams page logs and exceptions with expandable `RemoteObject` property trees; clearing releases device references via `Runtime.releaseObjectGroup`; supports multi-line JS evaluation and automatically evaluates in the selected paused call frame when stopped at a breakpoint.
6. **Sources (On-Demand Debugger)**: Supports Pause/Resume JS, Step Over / Into / Out, gutter breakpoints, Pause on Exceptions modes, Call Stack navigation, and Scope Variables inspection—with one-click disable to restore JSC performance and memory on iPhone.
7. **Chrome DevTools–Style Animations Inspector & Coordinated Freeze**:
   - Dedicated **Animations** tab with live capture of CSS `@keyframes`, CSS `transition`, and WAAPI (`Element.prototype.animate`) animations, grouped timeline cards, global playback speed presets (`10%`, `25%`, `50%`, `100%`, `200%` + custom rate), pause/resume/replay, interactive playhead frame scrubbing (`◀ -1f` / `▶ +1f` / ruler drag), keyframe diamond inspection (`◆`), draggable delay/duration timing adjustment, and DOM target hover-highlight / click-to-reveal.
   - TopBar **Pause Anim** & **Freeze All** strictly coordinate CSS/WAAPI/`requestAnimationFrame`/`<video>`/`<svg>` freezing with `Debugger.enable` → `Debugger.pause` (and reverse resume) to avoid layout/frame glitches.
8. **Resizable Workbench Split Panes**: Drag any vertical splitter (Baguette Screen, Styles, Network Details, Sources Scripts / Call Stack) to resize freely and persist in `localStorage`; double-click to reset to default width.
9. **Baguette Integration & Quick Controls**:
   - Collapsible **Baguette Screen** pane on the left (proxied same-origin to `127.0.0.1:8421`) with live MJPEG streaming, tap/drag/scroll/trackpad pan, `Ctrl`+wheel pinch zoom, bottom/top edge system gestures, and footer quick buttons (`Home`, `App Switcher`, `↻ Reload`, `Edit URL` with visual query parameter editor).
   - **Baguette Sidebar Plugin** (`baguette-plugin/h5-devtools`): Browse inspectable H5 pages right inside Baguette, toggle freeze/inspect switches, run quick Console expressions, and launch the full workbench for any page.
10. **Bilingual English / Simplified Chinese Support**: Built-in `react-i18next` frontend localization with a live language switcher (`中文` / `English`), localized backend error hints (`X-Language` / `Accept-Language` / `/api/language`), and automatic language synchronization for all Baguette plugin panels (`IOS_H5_DEVTOOLS_LANG`).

---

## Directory Structure

```text
ios-h5-devtools/
├── .gitignore                      # Git ignore rules (.venv/node_modules/dist/caches)
├── AGENTS.md                       # Agent & contributor conventions and protocol invariants
├── README.md                       # English documentation
├── README.zh-CN.md                 # Simplified Chinese documentation
├── start.sh                        # One-click launcher (starts backend & serves frontend/dist)
├── package-source.sh               # Package git-committed source code into dist/*.zip
├── backend/                        # Python FastAPI + WebSocket + WIP bridge backend
│   ├── requirements.txt            # Backend dependencies
│   ├── pyproject.toml
│   ├── app/
│   │   ├── main.py                 # FastAPI entrypoint, REST/WS API, language API & SPA hosting
│   │   ├── config.py               # Environment variable settings
│   │   ├── i18n.py                 # Backend error/hint localization & request locale context
│   │   ├── device_manager.py       # Real device (usbmux/tunneld) & simulator discovery/sessions
│   │   ├── wip_session.py          # Native WebKit Inspector Protocol session wrapper
│   │   ├── simulator_inspector.py  # Simulator Unix socket WebInspector adapter
│   │   ├── freeze_controller.py    # Animation freeze & coordinated JS pause controller
│   │   ├── baguette_proxy.py       # Baguette same-origin HTTP/WS reverse proxy
│   │   └── mock_session.py         # --mock offline simulated iOS device & pages
│   └── tests/                      # Backend unit, protocol & i18n integration tests
├── frontend/                       # Preact + Vite + react-i18next workbench
│   ├── package.json
│   ├── pnpm-lock.yaml
│   ├── tsconfig.json
│   ├── vite.config.ts              # Dev server proxy (port 5173 -> 127.0.0.1:9333)
│   └── src/
│       ├── App.tsx
│       ├── i18n/                   # i18next config, TypeScript types & zh-CN / en locales
│   │   ├── components/             # TopBar / DevicePane / SplitResizer / debug panels
│   │   ├── lib/                    # WIPClient RPC / animationAgent / RingBuffer / types
│       └── styles/app.css
└── baguette-plugin/
    └── h5-devtools/                # Baguette 0.5.7 sidebar plugin (targets/controls/console)
        ├── baguette-plugin.json
        └── bin/                    # Stdlib Python 3 scripts + bin/i18n.py
```

---

## Requirements

| Component | Requirement | Notes |
| --- | --- | --- |
| OS | macOS | Required for `usbmux`, Simulator Unix socket, and Xcode tools |
| Xcode | With iOS SDK (verified on Xcode 27.2) | Provides Simulator runtime and device support |
| Python | `3.12+` (verified on `3.12.10`) | Runs FastAPI backend and `pymobiledevice3` |
| Node.js & pnpm | Node.js `22+` (verified on `v22.22.0`) + `pnpm` | Builds frontend workbench and runs Vite HMR dev server |
| Baguette (Optional) | `baguette 0.5.7` | Required for live device screen streaming and sidebar plugin |

---

## First-Time Setup

From the `ios-h5-devtools` repository root, install backend dependencies and build the frontend production bundle:

### 1. Create Python virtualenv & install backend dependencies

```bash
cd backend
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -r requirements.txt
cd ..
```

Core backend dependencies (`backend/requirements.txt`): `fastapi`, `uvicorn[standard]`, `websockets`, `httpx`, `pymobiledevice3`, `pytest`, `pytest-asyncio`.

### 2. Install frontend dependencies & build static assets

`start.sh` serves `frontend/dist` directly, so build the frontend once before the first run:

```bash
cd frontend
pnpm install
pnpm build
cd ..
```

### 3. Verify launch script permissions (if freshly cloned)

```bash
chmod +x start.sh
```

---

## Device Preparation

### Real iPhone (iOS 16.4–27.2+)

1. **Enable Web Inspector in your App code**:
   - When debugging a `WKWebView` inside a test app, set the following during initialization (mandatory since iOS 16.4):
     ```swift
     webView.isInspectable = true
     ```
   - For pages open in mobile Safari, no code changes are needed—just enable the system Web Inspector toggle.
2. **USB connection & iOS settings**:
   - Connect your iPhone to your Mac via USB, unlock it, and tap **"Trust This Computer"**.
   - On iPhone, enable: **Settings → Privacy & Security → Developer Mode**.
   - On iPhone, enable: **Settings → Apps → Safari → Advanced → Web Inspector** (on older iOS versions: **Settings → Safari → Advanced → Web Inspector**).
3. **Close conflicting inspector windows**:
   - WebKit only allows **1** active Web Inspector connection per page at a time. Close any Mac Safari **Develop** menu inspector window attached to the target page before connecting.
4. **RemoteXPC / iOS 27.2+ tunnel fallback (if needed)**:
   - The backend tries direct `usbmux` first (no `sudo` required).
   - If the UI or logs report a tunnel requirement (or `usbmux` cannot enumerate the device), start `tunneld` in another terminal:
     ```bash
     sudo backend/.venv/bin/pymobiledevice3 remote tunneld
     ```

### iOS Simulator (No `sudo`)

1. Boot the target iOS Simulator via Xcode or `baguette boot --udid <UDID>`.
2. Keep the simulator in the `Booted` state; the backend discovers and connects via the local Unix socket (`com.apple.webinspectord_sim.socket`) automatically—**no `sudo` or pairing required**.
3. Pages inside Simulator Safari are inspectable immediately; custom test apps must still set `webView.isInspectable = true` (iOS 16.4+).

---

## Launch Modes

### Standard Launch (Production Frontend + Backend)

Run from the repository root:

```bash
./start.sh
```

Listens on **`http://127.0.0.1:9333`** by default. Open that URL in your browser to launch the H5 DevTools workbench.

### Offline Demo Without a Device (Mock Mode)

Preview the full UI and interactive debugging flows without a real iPhone or simulator using the built-in Mock iOS 27.2 device:

```bash
./start.sh --mock
```

### Custom Listen Address & Environment Variables

Override the host, port, language, buffer settings, or Baguette origin via CLI flags or environment variables:

```bash
# Override host, port, and preferred language via CLI flags
./start.sh --host 0.0.0.0 --port 9444 --lang en

# Or via environment variables
IOS_H5_DEVTOOLS_HOST=127.0.0.1 IOS_H5_DEVTOOLS_PORT=9444 IOS_H5_DEVTOOLS_LANG=en ./start.sh
```

Supported environment variables (defined in `backend/app/config.py`):

| Variable | Default | Description |
| --- | --- | --- |
| `IOS_H5_DEVTOOLS_HOST` | `127.0.0.1` | Backend listen host |
| `IOS_H5_DEVTOOLS_PORT` | `9333` | Backend listen port |
| `IOS_H5_DEVTOOLS_BAGUETTE_ORIGIN` | `http://127.0.0.1:8421` | Baguette server origin (for the left screen proxy) |
| `IOS_H5_DEVTOOLS_NET_RES_BUF` | `10000000` | Reserved per-resource buffer limit in bytes (`Network.enable` currently sends `{}` for WebKit compatibility) |
| `IOS_H5_DEVTOOLS_NET_TOTAL_BUF` | `20000000` | Reserved total Network buffer limit in bytes (same as above) |
| `IOS_H5_DEVTOOLS_MOCK` | `0` | Set to `1` to enable `--mock` mode |
| `IOS_H5_DEVTOOLS_LANG` | `""` (auto) | Preferred backend & Baguette plugin language (`zh-CN` or `en`; auto-negotiated if unset) |
| `IOS_H5_DEVTOOLS_FRONTEND_DIST` | `frontend/dist` | Path to built frontend static assets |

### Frontend Hot-Reload Development Mode

When modifying frontend code, run the backend in one terminal and the Vite HMR dev server in another (port `5173`, proxying `/api`, `/baguette-proxy`, and `/ws` to `127.0.0.1:9333`):

```bash
# Terminal 1: Start backend
./start.sh

# Terminal 2: Start Vite HMR server (open http://127.0.0.1:5173)
cd frontend && pnpm dev
```

### Baguette Integration (Screen Streaming + Touch + Sidebar Plugin)

Start `baguette serve` with the repository plugin directory in another terminal (default origin `http://127.0.0.1:8421`):

```bash
baguette serve --plugin-dir ./baguette-plugin
```

> If the workbench runs on a custom port (other than `9333`), or you want to force plugin language, set env vars before starting Baguette:
> ```bash
> IOS_H5_DEVTOOLS_URL=http://127.0.0.1:9444 IOS_H5_DEVTOOLS_LANG=en baguette serve --plugin-dir ./baguette-plugin
> ```

---

## Usage Guide

Opening `http://127.0.0.1:9333` shows the **Top Control Bar**, the collapsible **Left Baguette Screen Pane**, and the **Right DevTools Workspace**. Drag any vertical splitter to resize panes (saved automatically in `localStorage`), or **double-click a splitter to reset to default width**.

### Top Control Bar (TopBar)

1. **Device & Page Selector**:
   - **Device dropdown**: Lists all online devices with transport tags such as `[usbmux]` (USB iPhone), `[tunneld]` (tunnel iPhone), `[simulator]` (local simulator), or `[mock]` (mock device).
   - **Page dropdown**: Prioritizes the last route segment / filename and app name (e.g. `index.html (DemoApp)`, distinguishing duplicate unnamed pages with `#page_id` and placing non-`about:blank` pages first). Hover to inspect the full URL and title.
   - **Refresh**: Re-enumerates devices, apps, and pages; selecting a target automatically establishes a WIP session.
2. **Quick Control Buttons**:
   - **Inspect / Stop Inspect**: Automatically switches to `Elements & Styles`; tapping an element on the device highlights its box model, expands all ancestor nodes, scrolls smoothly to the DOM row with a flash effect, and exits inspect mode.
   - **Pause Anim / Resume Anim**: Freezes or resumes CSS `@keyframes` / `transition`, WAAPI `getAnimations()`, `requestAnimationFrame`, `<video>`, and `<svg>` animations.
   - **Pause JS / Waiting JS Pause… / Resume JS**: Triggers `Debugger.pause`. If the page is idle, the button shows **Waiting JS Pause…** (`arming`)—tap or scroll on the device to trigger any JS callback and break immediately.
   - **Freeze All / Resume All**: Strictly executes **`1. Freeze animations → 2. Debugger.enable → 3. Debugger.pause`** on freeze and **`Debugger.resume → Unfreeze animations`** on resume, ideal for capturing transient popups or mid-animation frames.
3. **Domain Status Pill, Screen Toggle & Language Switcher**:
   - The status pill shows active on-demand WebKit domains (e.g., `DOM CSS Console | Net:off Dbg:off`) so you can monitor device memory overhead.
   - **Hide Device / Show Device**: Collapses or expands the left Baguette screen pane.
   - **Language Selector (`中文` / `English`)**: Switches the workbench UI immediately, saves to `localStorage`, and syncs the preference to the backend (`/api/language`) so backend error hints and Baguette plugin panels match. You can also pass `?lang=en` or `?lang=zh-CN` in the URL.

### Left Baguette Screen Pane

- Connects via the same-origin `/baguette-proxy/...` endpoint to `baguette serve` (default `127.0.0.1:8421`), displaying the live MJPEG stream and frame rate (`fps`).
- **Touch & Wheel Gestures**:
  - **Tap & Drag**: Supports direct taps (`tap`) and streaming single-finger drag (`touch1-down` / `move` / `up`) with natural momentum scrolling.
  - **Mouse Wheel / Trackpad Pan & Pinch**: Scroll vertically/horizontally over the screen to pan smoothly (long scrolls automatically re-anchor safely away from the status bar and bottom Home bar); hold `Ctrl` + scroll to pinch-zoom.
  - **Bottom / Top Edge Gestures**: Drag up from the bottom `7%` edge and pause to open the iOS App Switcher, flick up to go Home, or swipe horizontally along the bottom edge to switch recent apps; drag down from the top `7%` edge for Notification/Control Center.
- **Footer Quick Actions**:
  - **`Home`**: Returns to the Home screen (automatically sends a fast bottom-edge flick on USB devices without virtual hardware buttons).
  - **`App Switcher`**: Opens the multitasking switcher (automatically sends an eased bottom-edge upward drag + hold).
  - **`↻ Reload`**: Resumes JS if paused, reloads the active H5 page, and refreshes the top page dropdown.
  - **`Edit URL`**: Opens the URL & Query Params editor—reads live `location.href`, lets you edit the full URL or visually **add / edit / remove query parameters**, and navigates immediately on `Enter` or clicking **`Go`** (**`↻ Reload`** and **`Edit URL`** work even without Baguette screen streaming as long as a WIP session is connected).
- **Keyboard Input Note**: The embedded canvas focuses on touch gestures and H5 reload/URL navigation. For direct Mac keyboard typing into an **iOS Simulator**, use Baguette's native UI (`http://127.0.0.1:8421`). On a **real iPhone**, use the on-screen keyboard, Console JS evaluation, or `Edit URL`.

### Elements & Styles Panel

- Opening `Elements & Styles` automatically enables `DOM` and `CSS` domains on demand.
- **DOM Tree Operations**:
  - Filter nodes from the top input (`Filter tag / id / class / text…`); expand lazy child nodes, `#shadow-root`, and `iframe` `contentDocument`, with live updates for dynamic DOM insertions/removals.
  - Hovering any row highlights its Margin / Padding / Content box model on the device; tapping an element during **Inspect** mode clears the filter, expands ancestors, and scrolls it into view.
  - Double-click any attribute value to edit inline (`Enter` or blur to commit, `Esc` to cancel).
  - **Right-click Element Context Menu** (shortcut **`H`**):
    - **Hide element / Show element** (`H`): Appends `visibility: hidden !important; /* devtools-hide */` to inline `style` while preserving layout space, and restores the original `style` when toggled back (syncing `StylesPanel`).
    - **Expand children / Collapse children** (shown when the node has children).
    - **Delete element** (equivalent to **`Delete Selected`** in the toolbar).
  - Toolbar buttons include **`Refresh DOM`** and **`Delete Selected`**.
- **Styles & Computed**:
  - Displays `element.style` inline declarations and matched CSS rules.
  - Toggle checkboxes to disable/enable CSS declarations, double-click property names or values to edit (`Enter` to save, `Esc` to cancel), or click **`+ Prop`** to add a declaration.
  - Switch to **Computed** to filter computed properties (`Filter computed styles…`) and inspect the Box Model diagram.

### Network Panel

- **Disabled by Default**: Keeps real-device network capture memory overhead at zero.
- **On-Demand Capture**: Click **`Start Recording (Network.enable)`** to capture into a 500-entry `RingBuffer` without bogging down the browser, and click **`Clear (N/500)`** to reset.
- **Filter & Details**: Filter by URL, Method, Status, or Type; click any row to inspect **Headers / Payload / Response**.
- **Lazy Response Body Fetching**: Calls `Network.getResponseBody` only when viewing the **Response** tab; bodies over **512 KB** show a truncated inline preview with a **`Download Full Body`** button.
- Click **`Stop Recording (Network.disable)`** anytime to release device-side buffers.

### Console Panel

- Automatically activates `Console` and `Runtime` domains when visited.
- **Logs & Object Trees**: Records up to 500 entries in a `RingBuffer` with level (`All` / `Log` / `Warning` / `Error`) and text filters; click object previews to lazily expand `RemoteObject` properties.
- **Release Device References**: Clicking **`Clear Console & Release Objects`** clears the list and invokes `Runtime.releaseObjectGroup` (`objectGroup: "console"`) + `Console.clearMessages` so inspected DOM/JS references do not leak on the device.
- **JS Evaluation**:
  - Multi-line input at the bottom: **`Enter`** runs, **`Shift + Enter`** inserts a newline, **`↑` / `↓`** browses the last 50 commands.
  - When paused at a breakpoint, the **`Eval in paused frame`** pill appears and expressions evaluate directly against the selected call frame (`Debugger.evaluateOnCallFrame`) with full access to local scope variables.
  - Wrap object literals in parentheses (e.g., `({a: 1})`); wrap async logic in `(async () => { ... })()`.

### Sources Panel (JS Breakpoint Debugging)

- **Disabled by Default**: Prevents disabling JavaScriptCore JIT optimizations or parsing every script unnecessarily on a physical device.
- **Workflow**:
  1. Click **`Enable Debugger (or click "Pause JS" above)`** to load parsed scripts.
  2. Filter and open a script on the left; click any line gutter to toggle breakpoints.
  3. Use **`⏸ Pause JS`** / **`▶ Resume`**, **`Step Over`**, **`Step Into`**, **`Step Out`**, and the exception pause selector (`Exceptions: Off / Uncaught / All`).
  4. When paused, inspect **Call Stack** (click any frame to switch) and **Scope Variables** on the right.
  5. Click **`Disable Debugger (Free iPhone JSC RAM)`** when done to immediately restore lightweight execution.

### Animations Panel (Playback Speed, Pause & Frame Scrubbing)

- **WebKit-Compatible WAAPI Inspector**: Since iOS WebKit's `Animation` protocol domain does not expose CDP `setPlaybackRate`/`setPaused`/`seekAnimations`, the workbench combines native `Animation.enable` event notifications with a lightweight chunked Web Animations API controller (`< 3.5 KB` per chunk) supporting CSS Animations, CSS Transitions, and `Element.prototype.animate` (including same-origin `iframe`s).
- **Speed & Playback Controls**:
  - Switch global playback rate across **`10%`**, **`25%`**, **`50%`**, **`100%`**, **`200%`**, or enter a custom multiplier (`0.05`–`4.0`).
  - Toggle **`⏸ Pause All` / `▶ Resume All`**, toggle **`● Capturing`**, **`↻ Scan`**, or **`Clear`**.
- **Groups Overview & Frame Scrubbing**:
  - Select captured animation groups in the top preview strip, click **`↻ Replay`** or **`⏸ Pause` / `▶ Play`** (shortcut **`Space`**), or drag the **red timeline playhead / ruler / slider** to scrub animation frames live on the device.
  - Step frame-by-frame with **`◀ -1f`** / **`▶ +1f`** (or **`ArrowLeft` / `ArrowRight`**, holding `Shift` for `±100ms`) and **`⏮ 0ms`**.
- **Keyframes, Timing & DOM Linking**:
  - Hover any keyframe diamond (**`◆`**) or check the bottom strip to inspect computed keyframe offsets, easings, and CSS properties; drag track bars horizontally to edit `delay`, drag the right handle to resize `duration`, or edit exact millisecond values in the details bar.
  - Hover any track's target element chip to highlight it on the device, or click **`tag#id.class ↗`** to reveal and select the node in **`Elements & Styles`**.

### Baguette Sidebar Plugin (3 Panels)

After running `baguette serve --plugin-dir ./baguette-plugin`, **H5 DevTools** provides 3 panels in the Baguette sidebar:

1. **H5 Pages** (`targets`): Lists inspectable pages on the current device (prioritizing URL path/filename and title); click any row to open the full DevTools workbench pre-targeted to `/?udid=...&appId=...&pageId=...`.
2. **Freeze Controls** (`controls`): Toggle **Pause Animations (CSS / WAAPI / rAF / Video / SVG)**, **Pause JS Execution (Debugger.pause)**, and **DOM Inspect Highlight Mode**, then click **`Apply`**.
3. **H5 Console** (`console`): Type a JS expression and click **`Eval`** to run it on the active page; click the result row to copy its output.

> **Plugin Language Sync**: Plugin panels automatically pick up the language set via `IOS_H5_DEVTOOLS_LANG`, the running daemon's `/api/language` setting (updated whenever you switch languages in the workbench TopBar), shell locale (`LC_ALL`/`LC_MESSAGES`/`LANG`), or macOS `AppleLanguages`, falling back to English (`en`).

---

## Troubleshooting

1. **Device page dropdown is empty or custom app `WKWebView` is missing**:
   - Verify `webView.isInspectable = true` is set on the target `WKWebView` in your app.
   - Verify the iPhone trusts your Mac and has **Developer Mode** and **Safari → Advanced → Web Inspector** enabled.
   - On iOS 27.2+, if `usbmux` cannot discover the device, run `sudo backend/.venv/bin/pymobiledevice3 remote tunneld` in another terminal and click **Refresh**.
2. **Connection fails, or cannot reconnect right after closing Safari Web Inspector**:
   - WebKit permits only 1 WebInspector client per page—close any open inspector window from Mac Safari's **Develop** menu first.
   - iOS enforces a ~**10-second** consecutive-session cooldown after disconnect. The backend caches `WebinspectorService` per UDID to avoid triggering it, but when switching from another tool, wait ~10s and click **Refresh**.
3. **Clicking "Pause JS" stays in "Waiting JS Pause…"**:
   - This is expected WebKit `Debugger.pause` behavior (`arming` until the next JS statement executes). Tap, scroll, or trigger a timer on the device page to break immediately.
4. **Clicking "Pause Anim" returns HTTP 409**:
   - JS execution is currently paused, so animation freeze scripts cannot evaluate on the main thread. Click **Resume JS** first, or use **Freeze All**.
5. **"Local Baguette service not detected" in the left pane**:
   - Make sure `baguette serve --plugin-dir ./baguette-plugin` is running in another terminal on `127.0.0.1:8421` (or set `IOS_H5_DEVTOOLS_BAGUETTE_ORIGIN` to match).
6. **iOS Simulator is not listed**:
   - Ensure the simulator is fully `Booted`, and custom apps set `webView.isInspectable = true`.

---

## Development & Verification Commands

```bash
# 1. Run backend unit, protocol & i18n integration tests
cd backend && .venv/bin/pytest -v

# 2. Frontend TypeScript check & production build
cd frontend && pnpm exec tsc --noEmit && pnpm build

# 3. Validate Baguette plugin manifest & panels
baguette plugin validate ./baguette-plugin/h5-devtools

# 4. Package git-committed source code into dist/*.zip (supports --ref / -o)
./package-source.sh
# ./package-source.sh --ref main -o ./dist/custom-release.zip
```
