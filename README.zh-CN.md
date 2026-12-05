# ios-h5-devtools

[English](README.md) | 简体中文

轻量级、低内存占用的 **iPhone 真机（iOS 16.4–27.2+）与 iOS 模拟器 `WKWebView` H5 调试工具集**。通过直连原生 WebKit Inspector Protocol 替代高内存占用的 Safari Remote Web Inspector，提供 6 面板 Web 调试工作台与 Baguette 0.5.7 侧边栏插件联动。

---

## 目录

- [功能特性](#功能特性)
- [目录结构](#目录结构)
- [环境要求](#环境要求)
- [首次安装](#首次安装)
- [调试前设备准备](#调试前设备准备)
  - [iPhone 真机（iOS 16.4–27.2+）](#iphone-真机ios-164272)
  - [iOS 模拟器（免 sudo）](#ios-模拟器免-sudo)
- [启动方式](#启动方式)
  - [标准启动（生产前端 + 后端）](#标准启动生产前端--后端)
  - [无设备离线体验（Mock 模式）](#无设备离线体验mock-模式)
  - [自定义监听地址与环境变量](#自定义监听地址与环境变量)
  - [前端热更新开发模式](#前端热更新开发模式)
  - [联动 Baguette（投屏 + 触控 + 侧边栏插件）](#联动-baguette投屏--触控--侧边栏插件)
- [使用指南](#使用指南)
  - [顶部控制栏（TopBar）](#顶部控制栏topbar)
  - [左侧 Baguette 设备画面](#左侧-baguette-设备画面)
  - [Elements & Styles 面板](#elements--styles-面板)
  - [Network 面板](#network-面板)
  - [Console 面板](#console-面板)
  - [Sources 面板（JS 断点调试）](#sources-面板js-断点调试)
  - [Animations 面板（动画调速、暂停与拖动帧）](#animations-面板动画调速暂停与拖动帧)
  - [Baguette 侧边栏插件（3 个面板）](#baguette-侧边栏插件3-个面板)
- [常见问题排查](#常见问题排查)
- [开发与验证命令](#开发与验证命令)

---

## 功能特性

1. **低内存按需激活**：默认仅激活基础检查能力，高开销的 `Network` 抓包与 `Debugger`（Sources）默认关闭，防止真机 WebContent / JSC JIT 内存飙升。
2. **真机与模拟器双支持**：
   - 真机优先通过 `usbmux` 直连 `webinspectord`，失败时自动回退至 `tunneld`（适配 iOS 17+ / 27.2+ RemoteXPC）。
   - 已启动的 iOS 模拟器通过本地 `com.apple.webinspectord_sim.socket` 自动发现并连接，无需 `sudo` 与配对。
3. **Elements & Styles**：DOM 树实时懒加载与动态同步（支持 `#shadow-root`、`iframe contentDocument` 与动态节点插入）、悬停与真机点选审查自动定位并展开祖先路径、**右键元素菜单**（隐藏/显示元素 `[H]`、展开/收起、删除）、双击修改 DOM 属性、在线编辑/开关/新增 CSS 声明、查看 Computed 与 Box Model。
4. **Network（按需激活）**：开启后以 500 条环形队列缓存请求，点击单条请求时按需拉取 Response Body（512 KB 内联截断预览 + 完整下载），不用时一键关闭释放设备缓冲。
5. **Console**：接收页面日志与异常、支持 `RemoteObject` 对象树按需展开；清空时同步调用 `Runtime.releaseObjectGroup` 释放设备引用；支持多行 JS 执行；JS 暂停时自动切换到当前调用栈帧上下文求值。
6. **Sources（按需启用 Debugger）**：支持暂停/恢复 JS、Step Over / Into / Out、行号断点、异常暂停开关、Call Stack 与 Scope 变量检查，随时可一键停用释放真机 JSC 内存。
7. **对标 Chrome DevTools 的 Animations 动画面板与协同冻结**：
   - 新增 **Animations** 标签页，实时捕获页面 CSS `@keyframes`、CSS `transition` 与 WAAPI（`Element.prototype.animate`）动画，支持动画分组缩略预览、全局倍速调节（`10%` / `25%` / `50%` / `100%` / `200%` 与自定义倍率）、暂停/恢复/重播、红线时间轴拖动与逐帧步进（`◀ -1f` / `▶ +1f`）、关键帧菱形标记（`◆`）、拖拽条形图实时修改 `delay` / `duration`，以及悬停高亮与一键跳转到 `Elements & Styles` 对应 DOM 节点。
   - 顶部 **暂停动画** 与 **同时冻结** 严格按 **先冻动画 → 再启用并暂停 JS** 的顺序组合控制 CSS / WAAPI / `rAF` / `<video>` / `<svg>`，防止页面错位。
8. **可拖动工作台分栏**：左侧设备画面及各个内部右侧面板（Styles、Network 详情、Sources Scripts / Call Stack）均可拖动分割线自由调整宽度，双击恢复默认并自动持久化。
9. **Baguette 联动与快捷操控**：
   - 左侧可折叠的 **Baguette 设备画面**（通过后端同源代理安全访问 `127.0.0.1:8421`），支持实时投屏、拖拽/滚轮/触控板滑动、双指缩放、边缘上滑回桌面 / 切换 App，以及底部 **`Home`**、**`切换 App`**、**`↻ Reload`**、**`改链接`**（可视化修改 URL 与查询参数跳转加载）。
   - **Baguette 侧边栏插件**（`baguette-plugin/h5-devtools`）：在 Baguette 内查看 H5 页面列表（按页面路径名展示）、切换冻结/审查开关、执行快捷 Console 表达式并一键跳转到对应工作台。
10. **中英文双语支持**：前端基于 `react-i18next` 提供实时语言切换（`中文` / `English`），并与后端错误提示（`X-Language` / `Accept-Language` / `/api/language`）及 Baguette 侧边栏插件（`IOS_H5_DEVTOOLS_LANG`）自动联动。

---

## 目录结构

```text
ios-h5-devtools/
├── .gitignore                      # Git 忽略规则（忽略 .venv/node_modules/dist/缓存）
├── AGENTS.md                       # Agent 与二次开发规范及协议约束
├── README.md                       # 英文文档（Default English README）
├── README.zh-CN.md                 # 安装、启动与使用文档（中文）
├── start.sh                        # 一键启动脚本（启动后端并托管 frontend/dist）
├── package-source.sh               # 将 Git 已提交源码打包为 dist/*.zip 方便分发
├── backend/                        # Python FastAPI + WebSocket + WIP 协议桥接后端
│   ├── requirements.txt            # 后端依赖列表
│   ├── pyproject.toml
│   ├── app/
│   │   ├── main.py                 # FastAPI 入口、REST/WS API、语言偏好接口与静态前端托管
│   │   ├── config.py               # 环境变量配置
│   │   ├── i18n.py                 # 后端错误与提示语中英文本地化
│   │   ├── device_manager.py       # 真机（usbmux/tunneld）与模拟器发现及会话管理
│   │   ├── wip_session.py          # 原生 WebKit Inspector Protocol 会话封装
│   │   ├── simulator_inspector.py  # 模拟器 Unix socket 检查器适配
│   │   ├── freeze_controller.py    # 全类型动画冻结与 JS 协同控制
│   │   ├── baguette_proxy.py       # Baguette 同源反向代理
│   │   └── mock_session.py         # --mock 离线模拟设备与页面
│   └── tests/                      # 后端单元测试与 API/WS 集成测试
├── frontend/                       # Preact + Vite + react-i18next 调试工作台
│   ├── package.json
│   ├── pnpm-lock.yaml
│   ├── tsconfig.json
│   ├── vite.config.ts              # 开发代理配置（端口 5173 -> 127.0.0.1:9333）
│   └── src/
│       ├── App.tsx
│       ├── i18n/                   # i18next 初始化、TypeScript 类型与 zh-CN / en 词典
│   │   ├── components/             # TopBar / DevicePane / SplitResizer / 各调试面板
│   │   ├── lib/                    # WIPClient RPC / animationAgent / RingBuffer / 类型定义
│       └── styles/app.css
└── baguette-plugin/
    └── h5-devtools/                # Baguette 0.5.7 侧边栏插件（targets/controls/console）
        ├── baguette-plugin.json
        └── bin/                    # Python 3 标准库脚本与 bin/i18n.py
```

---

## 环境要求

| 组件 | 要求 | 说明 |
| --- | --- | --- |
| 操作系统 | macOS | 真机 `usbmux` / 模拟器 Unix socket / Xcode 均依赖 macOS |
| Xcode | 含 iOS SDK（已在 Xcode 27.2 验证） | 提供模拟器运行时及基础设备支持 |
| Python | `3.12+`（已在 `3.12.10` 验证） | 用于运行后端 FastAPI 与 `pymobiledevice3` |
| Node.js & pnpm | Node.js `22+`（已在 `v22.22.0` 验证）+ `pnpm` | 用于构建前端工作台与开发热更新 |
| Baguette（可选） | `baguette 0.5.7` | 用于设备投屏画面与侧边栏插件联动 |

---

## 首次安装

克隆或进入项目根目录 `ios-h5-devtools` 后，按顺序安装后端依赖与前端构建产物：

### 1. 创建后端虚拟环境并安装依赖

```bash
cd backend
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -r requirements.txt
cd ..
```

核心后端依赖（见 `backend/requirements.txt`）：`fastapi`、`uvicorn[standard]`、`websockets`、`httpx`、`pymobiledevice3`、`pytest`、`pytest-asyncio`。

### 2. 安装前端依赖并构建静态资源

`start.sh` 默认直接托管 `frontend/dist`，因此首次运行前务必先构建一次前端：

```bash
cd frontend
pnpm install
pnpm build
cd ..
```

### 3. 确认启动脚本权限（如从 Git 检出）

```bash
chmod +x start.sh
```

---

## 调试前设备准备

### iPhone 真机（iOS 16.4–27.2+）

1. **App 代码开启可调试开关**：
   - 若调试测试包 App 内的 `WKWebView`，需在初始化处设置（iOS 16.4+ 强制要求）：
     ```swift
     webView.isInspectable = true
     ```
   - 若仅调试手机 Safari 网页，无需修改代码，开启系统「Web 检查器」即可。
2. **数据线连接与系统开关**：
   - 使用 USB 数据线连接 iPhone 与 Mac，解锁手机并点击 **「信任此电脑」**。
   - 在 iPhone 上开启：**设置 → 隐私与安全性 → 开发者模式**。
   - 在 iPhone 上开启：**设置 → App → Safari 浏览器 → 高级 → Web 检查器**（部分旧版 iOS 为 **设置 → Safari 浏览器 → 高级 → Web 检查器**）。
3. **关闭冲突的检查器窗口**：
   - WebKit 对同一页面同一时间只允许 **1 个** Web Inspector 连接。调试前请关闭 Mac Safari「开发」菜单中对该页面的检查器窗口。
4. **RemoteXPC / iOS 27.2+ 隧道回退（按需）**：
   - 后端会优先尝试 `usbmux` 直连（无需 `sudo`）。
   - 如果日志或界面提示需要隧道（或真机未能通过 `usbmux` 枚举），请在另一终端启动 `tunneld`：
     ```bash
     sudo backend/.venv/bin/pymobiledevice3 remote tunneld
     ```

### iOS 模拟器（免 `sudo`）

1. 通过 Xcode 或 `baguette boot --udid <UDID>` 启动目标 iOS 模拟器。
2. 保持模拟器处于 `Booted` 状态，后端会自动通过本地 Unix socket（`com.apple.webinspectord_sim.socket`）发现并连接，**无需 `sudo`、无需配对**。
3. 模拟器内的 Safari 网页可直接调试；自研测试包 App 内的 `WKWebView` 同样需要开启 `webView.isInspectable = true`（iOS 16.4+）。

---

## 启动方式

### 标准启动（生产前端 + 后端）

在项目根目录执行：

```bash
./start.sh
```

默认监听在 **`http://127.0.0.1:9333`**，使用浏览器访问该地址即可打开 H5 调试工作台。

### 无设备离线体验（Mock 模式）

没有连接真机或启动模拟器时，可使用内置的 Mock iOS 27.2 设备预览完整 UI 与交互流程：

```bash
./start.sh --mock
```

### 自定义监听地址与环境变量

可通过命令行参数或环境变量自定义端口、绑定地址、网络缓存上限及 Baguette 来源：

```bash
# 通过参数指定监听地址、端口与默认语言
./start.sh --host 0.0.0.0 --port 9444 --lang en

# 或通过环境变量启动
IOS_H5_DEVTOOLS_HOST=127.0.0.1 IOS_H5_DEVTOOLS_PORT=9444 IOS_H5_DEVTOOLS_LANG=zh-CN ./start.sh
```

支持的环境变量（定义于 `backend/app/config.py`）：

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `IOS_H5_DEVTOOLS_HOST` | `127.0.0.1` | 后端监听主机 |
| `IOS_H5_DEVTOOLS_PORT` | `9333` | 后端监听端口 |
| `IOS_H5_DEVTOOLS_BAGUETTE_ORIGIN` | `http://127.0.0.1:8421` | Baguette 服务地址（用于左侧画面代理） |
| `IOS_H5_DEVTOOLS_NET_RES_BUF` | `10000000` | 预留单资源缓冲限制（字节；当前 `Network.enable` 以空参数启用以兼容 WebKit） |
| `IOS_H5_DEVTOOLS_NET_TOTAL_BUF` | `20000000` | 预留 Network 总缓冲限制（字节；当前同上） |
| `IOS_H5_DEVTOOLS_MOCK` | `0` | 设为 `1` 时等同于 `--mock` |
| `IOS_H5_DEVTOOLS_LANG` | `""`（自动检测） | 后端提示语与 Baguette 插件默认语言（`zh-CN` 或 `en`）；也可通过 `--lang` 指定 |
| `IOS_H5_DEVTOOLS_FRONTEND_DIST` | `frontend/dist` | 前端静态构建目录路径 |

### 前端热更新开发模式

修改前端源码时，可先启动后端再启动 Vite 开发服务器（端口 `5173`，自动将 `/api`、`/baguette-proxy`、`/ws` 代理至 `127.0.0.1:9333`）：

```bash
# 终端 1：启动后端
./start.sh

# 终端 2：启动 Vite 前端热更新（访问 http://127.0.0.1:5173）
cd frontend && pnpm dev
```

### 联动 Baguette（投屏 + 触控 + 侧边栏插件）

在另一终端启动 `baguette serve` 并挂载项目内置插件目录（默认服务地址 `http://127.0.0.1:8421`）：

```bash
baguette serve --plugin-dir ./baguette-plugin
```

> 如工作台运行在非默认端口（非 `9333`）或需指定插件语言，请在启动 Baguette 前设置插件环境变量：
> ```bash
> IOS_H5_DEVTOOLS_URL=http://127.0.0.1:9444 IOS_H5_DEVTOOLS_LANG=en baguette serve --plugin-dir ./baguette-plugin
> ```

---

## 使用指南

打开 `http://127.0.0.1:9333` 后，界面由 **顶部控制栏**、**左侧 Baguette 设备画面（可折叠）** 与 **右侧调试区** 组成。所有垂直分割线均支持 **鼠标拖动调整面板宽度**（自动记住在 `localStorage` 中），**双击分割线可恢复默认宽度**。

### 顶部控制栏（TopBar）

1. **设备与页面选择**：
   - **设备下拉框**：列出所有在线设备与传输方式标记，例如 `[usbmux]`（USB 真机）、`[tunneld]`（隧道真机）、`[simulator]`（本地模拟器）、`[mock]`（模拟设备）。
   - **页面下拉框**：优先显示 URL 中的末级路由/文件名与所属 App（例如 `index.html (DemoApp)`；同级无名页面自动附加 `#page_id` 区分，非 `about:blank` 页面排在最前），鼠标悬停可查看完整 URL 与页面标题。
   - **刷新**：重新枚举设备、应用和页面列表；选择设备与页面后工作台自动建立 WIP 会话。
2. **快捷控制按钮**：
   - **审查元素 / 退出审查**：开启后自动切换到 `Elements & Styles` 面板；在真机/模拟器屏幕轻触元素，会自动高亮盒模型、展开全部祖先节点、平滑滚动定位到该 DOM 节点并闪烁提示，同时退出审查态。
   - **暂停动画 / 恢复动画**：冻结或恢复 CSS `@keyframes` / `transition`、WAAPI `getAnimations()`、`requestAnimationFrame`、`<video>` 与 `<svg>` 动画。
   - **暂停 JS / 等待 JS 断点… / 恢复 JS**：触发 `Debugger.pause`。若页面当前处于空闲等待状态，按钮会显示 **「等待 JS 断点…」**（`arming`），此时只要轻触或滑动设备页面触发任意 JS 回调即可立即断下。
   - **同时冻结 / 全部恢复**：严格按 **`1. 冻结动画 → 2. Debugger.enable → 3. Debugger.pause`** 执行协同冻结，恢复时按 **`Debugger.resume → 恢复动画`** 逆序恢复，适合抓取瞬态弹窗或复杂动画中间帧。
3. **状态胶囊、画面开关与语言切换**：
   - 右侧状态胶囊实时显示已按需激活的协议域与状态（例如 `DOM CSS Console | Net:off Dbg:off`），帮助掌握真机开销。
   - **隐藏真机画面 / 显示真机画面**：快速折叠或展开左侧 Baguette 投屏面板。
   - **语言下拉框（`中文` / `English`）**：位于控制栏最右侧，可即时切换界面语言并持久化到 `localStorage`，同时同步至后端 `/api/language`，使后端错误提示与 Baguette 插件面板保持一致；也可通过 URL 参数 `?lang=en` / `?lang=zh-CN` 指定。

> **冲突提示**：当 JS 已经处于 `paused` 挂起状态时，页面脚本线程无法执行冻结动画脚本，此时单独点击「暂停动画」会返回 `HTTP 409` 提示；请先点击「恢复 JS」，或直接使用「同时冻结」。

### 左侧 Baguette 设备画面

- 通过后端 `/baguette-proxy/...` 同源代理连接至 `baguette serve`（默认 `127.0.0.1:8421`），实时展示 MJPEG 设备画面与帧率（fps）。
- **交互手势与滚轮支持**：
  - **点击与拖拽滑动**：支持直接点击（`tap`）以及流式单指拖拽（`touch1-down` / `move` / `up`），拖动可流畅触发页面惯性滚动。
  - **滚轮 / 触控板滑动与缩放**：在画面上方滚动鼠标滚轮或触控板双指上下滑动即可平滑滚动页面（长距离滚动到达边界会自动重锚点续滑并避开状态栏与底部 Home 条）；按住 `Ctrl` + 滚轮可进行双指捏合缩放。
  - **顶部 / 底部边缘手势**：从画面底部 `7%` 边缘按住上滑可实时呼出 iOS 多任务 App 切换器（停顿）或回到桌面（快速上滑），沿底部条左右滑动可切换最近 App；从顶部 `7%` 边缘下滑可拉出通知/控制中心。
- **底部快捷操作栏**：
  - **`Home`**：一键回到桌面（若真机不开放硬件虚拟按键，则自动发送底部边缘快速上滑手势）。
  - **`切换 App`**：一键打开多任务切换器（真机自动以慢速缓动上滑并原地停顿呼出切换器）。
  - **`↻ Reload`**：若页面在断点暂停会先恢复 JS，再重新加载当前 H5 页面并刷新顶部页面列表。
  - **`改链接`**：展开 URL 与查询参数编辑器——自动读取页面实时 `location.href`、可编辑完整链接，并在下方可视化 **增 / 删 / 改查询参数（Query Params）**；按 `Enter` 或点击 **`跳转加载`** 立即跳转加载目标链接（即使在只连了调试会话、未开投屏时也可使用 **`↻ Reload`** 与 **`改链接`**）。
- **键盘输入说明**：工作台内嵌画布聚焦手势与 H5 重载/改参；若需在 **模拟器** 中使用电脑键盘直接打字，可访问 Baguette 原生界面（`http://127.0.0.1:8421`）。**iPhone 真机**可通过手机屏幕键盘、Console 执行 JS 或 `改链接` 完成输入与切参。

### Elements & Styles 面板

- 切换到 `Elements & Styles` 面板时自动按需激活 `DOM` 与 `CSS` 域。
- **DOM 树操作**：
  - 支持通过顶部过滤框（`搜索标签 / id / class / 文本…`）筛选节点；支持展开懒加载子 DOM、`#shadow-root` 与 `iframe` `contentDocument`，并实时接收页面动态插入/删除节点更新。
  - 鼠标悬停节点行将在设备上实时高亮对应元素的 Margin / Padding / Content 盒模型；使用顶部「审查元素」点击真机元素后会自动清除筛选、展开路径并滚入视野。
  - 双击节点上的属性可就地编辑其**属性值**（`Enter` 或失焦保存，`Esc` 取消）。
  - **右键元素菜单**（快捷键 **`H`**）：在任意元素行点击右键可弹出上下文菜单：
    - **隐藏元素 / 显示元素**（快捷键 `H`）：在元素内联样式追加 `visibility: hidden !important; /* devtools-hide */` 保持页面占位隐藏，再次切换还原原有 `style` 并自动同步右侧 Styles；
    - **展开子节点 / 收起子节点**（当元素存在子节点时显示）；
    - **删除元素**（等同于顶部工具栏 **`删除选中节点`**）。
  - 工具栏支持 **`重新获取 DOM`** 与 **`删除选中节点`**。
- **Styles & Computed 面板**：
  - 展示选中节点的内联样式（Inline）与匹配的 CSS 规则。
  - 取消/勾选声明左侧复选框可临时禁用或启用某条 CSS 属性；双击 CSS 属性可编辑属性名和属性值（`Enter` 保存，`Esc` 取消）；点击规则旁的 **`+ 属性`** 添加新声明。
  - 切换至 **Computed** 标签可按关键字（`过滤计算样式…`）过滤计算样式并查看完整 Box Model 数值。

### Network 面板

- **默认关闭**：保持真机零网络抓包内存占用。
- **按需抓包**：点击 **`开始抓包 (Network.enable)`** 开始捕获；前端使用 500 条 `RingBuffer` 环形缓冲避免浏览器页面卡顿，并可通过 **`清空 (N/500)`** 清理记录。
- **过滤与详情检查**：支持按 URL、Method、Status、Type 筛选；点击任意请求行展开 **Headers / Payload / Response** 标签。
- **响应体按需拉取**：仅在点击查看 Response 时才向设备发起 `Network.getResponseBody`；超过 **512 KB** 时内联预览截断，同时提供 **`下载完整内容`** 按钮。
- 完成排查后可随时点击 **`停止抓包 (Network.disable)`** 释放真机端缓冲区。

### Console 面板

- 切换到 `Console` 面板时自动激活 `Console` 与 `Runtime` 域。
- **日志与对象查看**：使用 500 条 `RingBuffer` 记录日志与异常，支持按级别（`all` / `log` / `warning` / `error`）和关键字过滤；复杂对象支持按需点击展开 `RemoteObject` 属性树。
- **释放真机对象引用**：点击 **`清空 Console & 释放对象`**，会同时清理列表并调用 `Runtime.releaseObjectGroup`（`objectGroup: "console"`）与 `Console.clearMessages`，避免控制台长期持有真机 DOM/JS 对象造成内存泄漏。
- **JS 表达式求值**：
  - 底部提供多行输入框与 **`执行`** 按钮：**`Enter`** 执行表达式，**`Shift + Enter`** 换行，**`↑` / `↓`** 翻阅最近 50 条历史命令。
  - 当 JS 处于断点暂停状态时，面板自动显示 **`Eval in paused frame`** 徽标，并将表达式切换至当前调用栈帧（`Debugger.evaluateOnCallFrame`）上下文求值，可直接读取断点处的局部变量。
  - 求值对象字面量（如 `{a: 1}`）建议包裹括号写成 `({a: 1})`；执行异步逻辑可使用 `(async () => { ... })()`。

### Sources 面板（JS 断点调试）

- **默认关闭**：防止真机 JSC 关闭 JIT 优化或加载全部脚本源码导致测试包卡顿/内存升高。
- **启用与操作**：
  1. 点击 **`启用 Debugger（或直接点击顶部「暂停 JS」）`** 加载当前页面已解析的脚本列表。
  2. 在左侧脚本树过滤并打开目标文件，点击行号左侧槽位设置或取消断点。
  3. 顶部工具栏提供 **`⏸ Pause JS`** / **`▶ Resume`**、**`Step Over`**、**`Step Into`**、**`Step Out`**，以及异常暂停模式切换（`Exceptions: Off / Uncaught / All`）。
  4. 命中断点后，右侧展示 **Call Stack**（支持点击切换栈帧）与 **Scope Variables**。
  5. 调试完成后点击 **`停用 Debugger (释放 iPhone JSC 内存)`** 立即恢复真机轻量化状态。

### Animations 面板（动画调速、暂停与拖动帧）

- **兼容 WebKit 的 WAAPI 控制器**：由于 iOS WebKit 的 `Animation` 协议域未提供 CDP 的 `setPlaybackRate` / `setPaused` / `seekAnimations`，工作台通过 `Animation.enable` 事件监听搭配分块注入的轻量 WAAPI 控制器（每块 `< 3.5 KB`），完整支持 CSS 动画、CSS 过渡与 `Element.prototype.animate`（含同源 `iframe`）。
- **倍速与全局启停控制**：
  - 支持一键切换 **`10%`**、**`25%`**、**`50%`**、**`100%`**、**`200%`** 播放倍速，或输入自定义倍率（`0.05`–`4.0`）。
  - 支持 **`⏸ 暂停全部` / `▶ 恢复全部`**、切换 **`● 捕获中`** 开关、**`↻ 扫描动画`** 与 **`清空`**。
- **分组时间轴与拖动动画帧**：
  - 在顶部缩略条选择动画分组，点击 **`↻ 重播`** 或 **`⏸ 暂停` / `▶ 播放`**（快捷键 **`Space`**），或直接拖动**时间标尺 / 红色播放头 / 滑块**实时在真机上拖动动画帧。
  - 支持 **`◀ -1f`** / **`▶ +1f`** 逐帧微调（快捷键 **`←` / `→`**，按住 `Shift` 为 `±100ms`）以及 **`⏮ 0ms`** 一键回起点。
- **关键帧、时间调整与 DOM 联动**：
  - 悬停关键帧菱形标记（**`◆`**）或查看底部详情条即可检查各偏移百分比的属性与缓动；水平拖动轨道条可实时调整 `delay`，拖动右侧手柄或修改底部数字输入框可调整 `duration`。
  - 鼠标悬停轨道上的元素标签可在真机屏幕实时高亮对应 DOM 节点，点击 **`tag#id.class ↗`** 可自动切换到 **`Elements & Styles`** 并定位展开该节点。

### Baguette 侧边栏插件（3 个面板）

启动 `baguette serve --plugin-dir ./baguette-plugin` 后，可在 Baguette 侧边栏使用 **H5 DevTools** 提供的 3 个面板：

1. **H5 Pages**（`targets`）：实时列出当前设备上的可调试页面（优先展示 URL 末级文件名/路径与标题）；点击任意页面即可在浏览器中自动打开带定位参数的完整工作台（`/?udid=...&appId=...&pageId=...`）。
2. **Freeze Controls**（`controls`）：勾选 **暂停动画 (CSS / WAAPI / rAF / Video / SVG)**、**暂停 JS 执行 (Debugger.pause)** 与 **元素审查高亮模式 (DOM Inspect)** 开关后，点击底部 **`Apply`** 生效。
3. **H5 Console**（`console`）：在 Prompt 输入框中填写表达式并点击 **`Eval`** 发送至当前选定页面求值，点击输出条目即可复制结果。

> **插件语言同步**：Baguette 插件面板会依次按 `IOS_H5_DEVTOOLS_LANG` 环境变量 → 守护进程 `/api/language`（在工作台 TopBar 切换语言时自动同步）→ 终端 Locale（`LC_ALL`/`LC_MESSAGES`/`LANG`）→ macOS 系统偏好语言自动选择中文或英文，未匹配时默认使用英文（`en`）。

---

## 常见问题排查

1. **真机页面下拉框为空或找不到测试包 `WKWebView`**：
   - 确认测试包代码中目标 `WKWebView` 已设置 `webView.isInspectable = true`。
   - 确认 iPhone 已信任此电脑，且开启了「开发者模式」与「Safari 浏览器 → 高级 → Web 检查器」。
   - iOS 27.2+ 如 `usbmux` 无法发现，尝试在另一终端启动 `sudo backend/.venv/bin/pymobiledevice3 remote tunneld` 后刷新列表。
2. **连接页面失败，或刚关掉 Safari 检查器后无法重连**：
   - WebKit 对同一页面仅允许 1 个 WebInspector 连接，请先关闭 Mac Safari「开发」菜单中打开的检查器。
   - iOS 系统在检查器断开后存在约 **10 秒** 的连续会话保护窗口（10s consecutive-session gate）；本工具后端已按 UDID 缓存 `WebinspectorService` 尽量避免触发，若刚从其他工具切换过来可等待 10 秒后点击「刷新」。
3. **点击「暂停 JS」后状态一直显示「等待 JS 断点…」**：
   - 这是 WebKit `Debugger.pause` 的正常行为（等待下一条 JS 语句执行时挂起）。在真机或左侧画面中轻触、滚动页面，或等页面定时器触发即可断下。
4. **单独点击「暂停动画」报错 409**：
   - 当前 JS 线程已处于暂停态，无法执行页面注入脚本冻结动画。先点击「恢复 JS」，或直接使用「同时冻结」。
5. **左侧「Baguette 设备画面」显示未连接**：
   - 确认已在另一终端运行 `baguette serve --plugin-dir ./baguette-plugin` 并监听在 `127.0.0.1:8421`（若改过地址，请同步设置 `IOS_H5_DEVTOOLS_BAGUETTE_ORIGIN`）。
6. **iOS 模拟器未被列出**：
   - 确认模拟器已经完全开机处于 `Booted` 状态；如果是自研 App，同样需设置 `webView.isInspectable = true`。

---

## 开发与验证命令

```bash
# 1. 运行后端单元测试与协议/API集成测试
cd backend && .venv/bin/pytest -v

# 2. 前端 TypeScript 类型检查与生产构建
cd frontend && pnpm exec tsc --noEmit && pnpm build

# 3. 校验 Baguette 插件清单与面板配置
baguette plugin validate ./baguette-plugin/h5-devtools

# 4. 将 Git 已提交源码打包为 dist/*.zip（支持 --ref / -o 指定版本或输出路径）
./package-source.sh
# ./package-source.sh --ref main -o ./dist/custom-release.zip
```
