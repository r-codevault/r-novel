# r-novel

小说阅读器 monorepo：**VS Code 插件** + **浏览器版（本地服务）** + 平台无关公共包。

同一套界面（Vue 3）与宿主逻辑，跑在两个壳里：

| 应用 | 说明 | 入口 |
| --- | --- | --- |
| [`apps/vscode`](apps/vscode/README.md) | VS Code 扩展「小说阅读器」（含摸鱼模式） | `npm run package -w r-novel-reader` |
| [`apps/browser`](apps/browser/README.md) | 浏览器版本地服务：桌面图标启动 → 默认浏览器阅读（本地 txt + 书源搜索） | `npm run start -w r-novel-browser` |

## 仓库结构

```
r-novel/
├── packages/
│   ├── core/      @r-novel/core   平台无关核心逻辑（零 Node / VS Code / DOM 依赖）
│   │              txt 解析 · 书源规则引擎(html/css/jsonPath/evalRule) · 主题色板 · 数据模型 · 消息协议 · 纯 JS 摘要
│   ├── host/      @r-novel/host   Node 宿主编排层（以 VS Code 扩展 API 子集为契约，由各端注入）
│   │              阅读会话(readerPanel) · 业务编排(extension) · 离线下载 · 缓存 · vm 沙箱 · 书源/设置/书架存储
│   └── ui/        @r-novel/ui     阅读界面（Vue 3 组件 + 样式 + 通信桥），构建产物 dist-webview/reader.js + reader.css
├── apps/
│   ├── vscode/     r-novel-reader  VS Code 扩展壳（注入真 vscode API；esbuild 打包单文件 extension.js）
│   └── browser/    r-novel-browser 浏览器版本地服务（HTTP + SSE + vscode API 适配器 + 桌面启动器）
└── package.json   npm workspaces 根
```

依赖方向：`apps/*` → `packages/ui` / `packages/host` → `packages/core`。

- **core 不 import** `node:*`、`vscode`、`vue`，也不碰 DOM（仅用 TextDecoder / fetch 等标准 API）——未来做 App / 小程序可直接复用。
- **ui** 只通过 `acquireVsCodeApi()` + `window` 的 `message` 事件与宿主通信（协议见 `packages/core/src/protocol.ts`），换一个通信桥即可跑在新壳里（浏览器版就是用 `bridge.js` 把 postMessage 接到 HTTP/SSE）。
- **host** 里的 `import { vscode } from './vscodeRef'` 是注入点：VS Code 版注入真 API，浏览器版注入本地服务适配器（`apps/browser/src/vscodeShim.ts`）。

## 快速开始

```bash
npm install        # 根目录安装（workspaces）
npm run build      # 构建 core → host → ui → apps/vscode → apps/browser
npm test           # 全部测试（含界面冒烟 + 浏览器版冒烟）
```

### VS Code 插件

```bash
npm run package -w r-novel-reader          # → apps/vscode/r-novel-reader-<版本>.vsix
code --install-extension apps/vscode/r-novel-reader-*.vsix
```

详见 [apps/vscode/README.md](apps/vscode/README.md)。

### 浏览器版

```bash
npm run start -w r-novel-browser           # 启动本地服务并打开默认浏览器（127.0.0.1:17890）
npm run shortcut -w r-novel-browser        # Windows: 在桌面创建「小说阅读器」快捷方式
```

详见 [apps/browser/README.md](apps/browser/README.md)。

## 数据共享（VS Code 插件 ⇄ 浏览器版）

同一台电脑上两端默认读写**同一份本地数据目录** `C:/ProgramData/r-novel`（Windows 公共目录，所有 Windows 用户都能识别到同一位置；不可写时自动回退 `%APPDATA%\r-novel`，`R_NOVEL_DATA_DIR` 可覆盖）：书架与阅读进度、书源、笔记、历史、设置、离线 / 在线缓存全部共用；任一端写入后另一端经文件监听自动刷新（已打开的界面也会收到推送），不需要手动同步。

- **自动识别旧位置**：之前用 1.48.32 / 浏览器首版存在 `%APPDATA%\r-novel` 的数据，两端首次启动会自动按时间戳合并迁入公共目录（一次性标记 `legacy-shared-migrated.json`，旧目录原样保留）；旧 VS Code `globalState`/`globalStorage`（≤1.48.31）由插件 1.48.32+ 合并迁入并备份到 `backup-vscode-migration-<时间戳>/`

- 并发写用文件锁 + 三方合并（书架 / 笔记 / 历史按条目取较新、设置按字段合并、书源按 id / 字段合并），两端各改不同书或不同字段不会互相覆盖
- VS Code 插件首次启动（1.48.32+）会把旧 `globalState` / `globalStorage` 数据合并迁入共享目录：迁移前自动备份到 `backup-vscode-migration-<时间戳>/`，旧 `globalState` 保留不删
- **缓存路径（主设置项，1.48.34+）**：书库目录不再单独配置。缓存路径默认 = 共享数据目录 `C:/ProgramData/r-novel`（可在「存储位置」里修改）：其下自动使用 `novel-books/` 作为自动书库（导入的本地 txt 都复制到这里），`offline-cache/`、`online-cache/` 也在其下；`state.json`、`book-sources.json` 固定在共享数据目录。切换缓存路径会询问是否把现有书籍与缓存复制迁移（失败回滚、旧文件保留；取消/仅切换/新旧路径互相包含等边界均有处理）；旧独立书库目录（legacy `libraryPath`）首次打开阅读面板时提示是否迁入自动书库
- 数据包「导出 / 导入」（「存储位置」→「数据同步」）仍保留：用于备份、换机器或跨设备迁移；旧版 `sync-vscode` 脚本仅用于旧版插件（≤1.48.31）

## 仓库与同步

代码同时托管在两处，内容保持一致：

| 仓库 | 地址 | 角色 |
| --- | --- | --- |
| Gitee | https://gitee.com/rich-woman-hugs-me-to-sleep/r-novel | 主仓（`origin` 的拉取地址） |
| GitHub | https://github.com/r-codevault/r-novel | 同步镜像 |

`origin` 配置了两个 pushurl，`git push origin master` 一次推送两边。

## 许可

MIT（见 [LICENSE](LICENSE)）
