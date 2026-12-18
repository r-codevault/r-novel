# r-novel-browser — 小说阅读器（浏览器版）

本地跑一个 Node 小服务（只监听 `127.0.0.1`），用**默认浏览器**打开阅读界面。
界面与功能与 VS Code 插件「小说阅读器」一致：本地 txt 阅读 + 书源搜索，**去掉 VS Code 专属的摸鱼模式**。

## 用法

```bash
# 方式一：桌面图标（Windows）
npm run shortcut -w r-novel-browser     # 在桌面创建「小说阅读器」快捷方式
# 之后双击桌面图标：没在跑就启动服务并打开默认浏览器；已在跑就直接打开浏览器（单实例）

# 方式二：命令行
npm run start -w r-novel-browser        # = node dist/cli.js
node dist/cli.js --port 17890 --no-open # 可选参数
```

- 默认端口 `17890`（被占用自动顺延到下一个可用端口）
- 启动 URL 带一次性 token（`http://127.0.0.1:17890/?token=…`），`/api/*` 都校验 token 与 `Origin`/`Host`，防止本机其它网页调用本地接口
- 左侧侧边栏底部有本地服务连接状态与「重连」「退出服务」按钮；侧栏收起时只保留一个状态圆点（绿=已连接 / 红=断开或已退出 / 黄=连接中）；关掉页面 30 分钟后服务自动退出（后台进程不会一直挂着）
  - 服务断开时状态变红显示「服务已断开」，此时点界面会弹出「请在左侧栏底部点重连」提示（不再无反应）；点「重连」会重新取当前会话 token、重建 SSE 并重新拉取数据
  - **重连自动拉起服务**：服务未运行时点「重连」会触发已注册的 `rnovel://` 协议（`wscript → bin/launch.vbs --no-open → node dist/cli.js --no-open`）在后台重新启动服务（只起服务、不新开页面）；浏览器弹窗会显示「要打开 小说阅读器 吗」（注册表 `Application\ApplicationName` 指定，否则会显示脚本宿主系统名），点「打开」即可（勾选「始终允许 http://127.0.0.1:17890…」后不再询问）；旧页面轮询 `/api/ping` 发现恢复后自动重连。若协议未注册或被拦截，12 秒后提示改用桌面图标启动
  - 协议注册：写 `HKCU\Software\Classes\rnovel`（当前用户，无需管理员权限；含 `URL Protocol` 空值、`Application\ApplicationName=小说阅读器`、`shell\open\command`），每次 `dist/cli.js` 启动时自动更新，`npm run shortcut` 也会注册；注册失败时从桌面图标/命令行启动仍可用
  - 服务重新启动后（桌面图标 / 命令行 / `rnovel://` 协议）旧页面会自动检测并重连，不用手动刷新；主动「退出服务」后重新启动或点「重连」也会自动恢复
- 再次双击桌面图标：如果服务还在，会直接打开浏览器（复用同一个 token 的 URL）

## 功能

与 VS Code 插件一致（除摸鱼模式）：

- **本地 txt**：书架 →「＋ 添加书籍」选择本地 txt（网页文件选择 → 上传保存到书库目录），自动解析章节目录、编码识别（UTF-8 / UTF-16 / GB18030）；书架支持「全部 / 本地 / 在线」Tab 分类查看
- **阅读**：正文排版、主题（预设 / 地域色彩 / 廿四节气 / 传统节日）、字体字号行距、章内进度记忆、快捷键 `Alt+←/→` 翻章、`Ctrl+B` 展开 / 收起左侧边栏
- **书源**：书源管理（导入 URL / 剪贴板 / 本地文件；按导入 URL 分层分组、组头可折叠与整组启停，多组可同时启用；启用停用、检查可用性、失效恢复；管理页顶部「推荐·书源」入口一键打开 Yiove 书源合集页并支持「复制」链接）、多源并发搜索、在线书预览 / 加入书架 / 在线阅读、离线下载整本、导出 txt
- **笔记 / 历史记录 / 状态栏 / 存储位置** 等侧栏面板与插件相同
- 导出文件（txt / 书源 JSON / 数据包）写入数据目录 `exports/` 后会自动触发浏览器下载
- **数据同步**：左侧「存储位置」→「数据同步」可「导出数据包 / 导入数据包」，与 VS Code 插件互通（见下）；`sync-vscode` / `import-bundle` 写入缓存时会跟随当前「缓存路径」
- **更新自动生效**：重新 `npm run build` 后双击桌面图标，启动器会检测到运行中的服务是旧构建并自动重启为新版本（无需手动退出服务）

## 数据共享（与 VS Code 插件自动同步）

同一台电脑上，VS Code 插件（1.48.32+）与浏览器版**共用同一个本地数据目录**（默认 Windows 公共目录 `C:/ProgramData/r-novel`；不可写自动回退 `%APPDATA%\r-novel`，`R_NOVEL_DATA_DIR` 可覆盖）：

- 书架 / 阅读进度、书源、笔记、历史记录、阅读设置、离线与在线缓存全部共用**同一份文件**
- 任一端（浏览器或 VS Code 窗口）写入后，另一端经文件监听自动重读并刷新界面（书架 / 设置 / 笔记 / 历史 / 书源 / 离线标签），不用点任何「同步」按钮
- 两端同时写：文件锁 + 三方合并（书架 / 笔记 / 历史按条目取较新、设置按字段、书源按 id / 字段），各改不同书或不同字段互不覆盖；同一本书两端同时翻到不同章时以最后写入为准
- VS Code 插件首次切到共享目录时，会把旧 `globalState` / `globalStorage` 里的数据合并迁入（按时间戳取新），迁移前备份到 `backup-vscode-migration-<时间戳>/`
- **自动识别旧路径**：之前存在 `%APPDATA%\r-novel` 的数据，首次启动自动按条目/字段时间戳合并迁入 `C:/ProgramData/r-novel`（一次性标记 `legacy-shared-migrated.json`，旧目录原样保留作兜底）；两端各自启动都会做同一套识别 + 迁移，谁先启动都一样
- 浏览器版单独使用（VS Code 没开）也完全正常：直接读写这份共享目录
- **缓存路径（主设置项）**：书库目录不再单独配置。默认缓存路径 = 共享数据目录 `C:/ProgramData/r-novel`，也可在「存储位置」→「缓存路径」修改；其下自动创建/使用 `novel-books/`（自动书库，网页上传与本地导入的 txt 都进这里）、`offline-cache/`、`online-cache/`；`state.json`/`book-sources.json` 固定在共享数据目录。切换缓存路径时会弹窗询问：**迁移并切换**（复制现有书籍+离线/在线缓存到新目录并更新书架/笔记/历史路径，旧文件保留，任何失败自动回滚且不改设置）或**仅切换不迁移**（旧书仍按原绝对路径可读，旧缓存留在旧目录）；取消不做修改
- 旧版独立「书库目录」（`novelReader.libraryPath`）已废弃：首次打开阅读页若检测到旧书库里有书架中的书，会提示是否迁入自动书库（暂不迁移则旧书仍按原路径可读）

仍保留的辅助同步方式：

1. **数据包文件（备份 / 跨机器）**：两端「存储位置」→「数据同步」→「导出数据包 / 导入数据包」（VS Code 也可用命令面板 `小说阅读器: 导出阅读数据（同步用）` / `导入阅读数据（同步用）`）；或 `npm run import-bundle -w r-novel-browser -- <数据包.json>`。导入为去重**合并**（书架按 `filePath`、笔记按 `id`、历史按 `filePath`、书源按 id），改动前自动备份到 `backup-<时间戳>/`
2. **旧版插件（≤1.48.31）一次性迁移**：`npm run sync-vscode -w r-novel-browser -- [--dry-run]` 读取旧 `state.vscdb`（插件 globalState）与 `globalStorage/local.r-novel-reader/` 写入共享目录；升级到 1.48.32 后插件会自己迁移，不再需要该脚本
3. 本地 txt 小说文件本体不打包共享：同机两端都读同一份绝对路径（书库 `novel-books`）；跨机器导入数据包后若书路径不存在，重新导入对应 txt 即可（进度与笔记保留）

## 数据目录

默认位置（可用环境变量 `R_NOVEL_DATA_DIR` 覆盖）：

- Windows: `C:/ProgramData/r-novel`（公共目录；不可写时自动回退 `%APPDATA%\r-novel`）
- macOS / Linux: `~/.r-novel`

共享数据目录（默认 `C:/ProgramData/r-novel`，固定存放配置与交换文件）:
```
state.json           设置 / 书架 / 进度 / 历史 / 笔记（含 novelReader.cachePath 缓存路径设置）
book-sources.json    书源（两端共用）
exports/             导出的 txt / 书源 / 数据包（写完后自动下载）
imports/             网页选择的临时上传（数据包导入用，不入书库）
backup-<时间戳>/      导入 / 同步前的 state.json 与 book-sources.json 备份
backup-vscode-migration-<时间戳>/  插件旧数据首次迁入前的备份（仅首次迁移生成）
legacy-shared-migrated.json         旧 %APPDATA%\r-novel 已迁入公共目录的标记（只迁一次）
legacy-books-migrated.json          旧浏览器上传目录 books/ 已迁入 novel-books 的标记
server.json          运行中服务的端口与 token（单实例检测用，仅浏览器版）
```
缓存路径（默认 = 共享数据目录；可在存储面板改成其他目录，两端共享同一设置）:
```
<cachePath>/novel-books/     自动书库（所有本地 txt 导入/上传都复制到这里；不再单独配置书库目录）
<cachePath>/offline-cache/   离线下载缓存（两端共用）
<cachePath>/online-cache/    在线阅读临时缓存（两端共用）
```

## 启动器（Windows）

- `bin/launch.vbs`：由 `wscript.exe` 执行的无黑框启动器；用安装器写入的 `bin/node-path.txt`（当前 node 绝对路径）启动 `dist/cli.js`，文件不存在时回退到 PATH 里的 `node`；带 `--no-open` 参数时透传给 cli（协议重连只起服务、不新开浏览器页）
  - 经 `cmd.exe /c` 转一手启动 node（部分机器上 `WshShell.Run` 直接跑 `node.exe` 会卡住不返回，表现为双击图标没反应）
  - 脚本保持纯 ASCII：WSH 按系统 ANSI 码页解析 `.vbs`，LF 换行文件里的非 ASCII 注释可能吞掉下一行导致运行时报「无效的过程调用或参数」
- `scripts/install-shortcut.js`：写 `node-path.txt`、确保 `public/icon.ico` 存在、用 PowerShell 在桌面创建 `.lnk`（图标 `public/icon.ico`）
- `scripts/make-ico.js`：把 256×256 的 `public/icon.png` 包成 ICO（PNG 内嵌格式）

## 工作原理

```
桌面图标 → wscript → launch.vbs → node dist/cli.js
  ├─ 本地 HTTP 服务（127.0.0.1）：静态页 + POST /api/msg + SSE /api/events + 上传/下载/弹窗回传
  ├─ vscodeShim.ts：把「VS Code 扩展 API 子集」适配到本地服务
  │    createWebviewPanel → SSE 下行 / POST 上行；showOpenDialog → 网页选文件上传；
  │    showSaveDialog → 网页输入文件名写 exports/ 并推送下载；show*Message → toast/网页确认框；
  │    showInputBox / showQuickPick / clipboard → 网页弹窗；workspace.fs / Uri → Node fs
  ├─ @r-novel/host：与 VS Code 插件同一份宿主代码（书源抓取走 Node fetch，无 CORS 限制）
  └─ @r-novel/ui：同一份 Vue 界面（public/index.html 加载 /assets/reader.js + reader.css）
```

- `public/bridge.js`：页面侧的 webview 桥——提供 `window.acquireVsCodeApi()`（postMessage → `POST /api/msg`；下行消息由 `EventSource /api/events` 派发为 `window` 的 `message` 事件，与 VS Code webview 行为一致），以及宿主弹窗/toast/下载的页面交互；同时维护连接状态与断线提示，并通过 `window.__rNovelService`（current / subscribe / reconnect / exit）供 `SideMenu.vue` 在左侧栏底部渲染状态、重连与退出服务（VS Code 插件无此对象，不渲染）
  - 心跳：服务端每 25s 经 SSE 发一条 `{"type":"__hb"}`（页面侧忽略），页面 65s 没收到任何消息视为半开连接并主动重建
  - 重连：`GET /api/ping` 探测服务是否在跑 → `GET /api/session`（只允许同源请求）拿当前 token 并写回地址栏 → 重建 SSE → 补发 `ready` 让宿主重发 `init` 刷新数据；服务未运行时每 2s 轮询，恢复后自动重连
  - 唤起服务：服务未运行时点「重连」会同步(保留用户手势)用隐藏 iframe 触发 `rnovel://reconnect`；系统协议处理器执行 `launch.vbs --no-open` 起后台服务；协议未注册/被拦截时页面不会跳走，12 秒后提示从桌面图标启动
  - `src/serviceProtocol.ts`：`protocolLaunchCommand(appDir)` 生成协议命令；`registerServiceProtocol(appDir)` 用 PowerShell 写 HKCU 注册表（`URL Protocol` 空值 + `shell\open\command`）
- 宿主下发 `init.slackerAvailable=false`，侧栏据此隐藏「摸鱼模式」入口
- 空态引导语按平台区分（浏览器版提示「书架 → ＋ 添加书籍」）

## 测试

```bash
node scripts/smoke.js    # 不需要浏览器：HTTP 模拟页面侧走完 ready/上传/打开/阅读/设置/单实例/退出/重启重连 全链路
```

## 已知差异 / 局限

- 文件选择是**网页上传**（文件会复制进 `<缓存路径>/novel-books/` 自动书库）；已取消「使用原路径（不拷贝）」语义
- 「选择缓存路径」调用 Windows 原生文件夹选择框（PowerShell `FolderBrowserDialog`），非 Windows 平台回退为不弹框
- 无摸鱼模式（VS Code 专属）
