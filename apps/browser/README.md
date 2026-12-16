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
- 页面右下角有「退出服务」小按钮；关掉页面 30 分钟后服务自动退出（后台进程不会一直挂着）
- 再次双击桌面图标：如果服务还在，会直接打开浏览器（复用同一个 token 的 URL）

## 功能

与 VS Code 插件一致（除摸鱼模式）：

- **本地 txt**：书架 →「＋ 添加书籍」选择本地 txt（网页文件选择 → 上传保存到书库目录），自动解析章节目录、编码识别（UTF-8 / UTF-16 / GB18030）
- **阅读**：正文排版、主题（预设 / 地域色彩 / 廿四节气 / 传统节日）、字体字号行距、章内进度记忆、快捷键 `Alt+←/→` 翻章
- **书源**：书源管理（导入 URL / 剪贴板 / 本地文件、启用停用、检查可用性、失效恢复）、多源并发搜索、在线书预览 / 加入书架 / 在线阅读、离线下载整本、导出 txt
- **笔记 / 历史记录 / 状态栏 / 存储位置** 等侧栏面板与插件相同
- 导出文件（txt / 书源 JSON）写入数据目录 `exports/` 后会自动触发浏览器下载

## 数据目录

默认位置（可用环境变量 `R_NOVEL_DATA_DIR` 覆盖）：

- Windows: `%APPDATA%\r-novel`
- macOS / Linux: `~/.r-novel`

```
state.json           设置 / 书架 / 历史 / 笔记 / 书库路径（FileMemento，等价于插件的 globalState）
book-sources.json    书源
books/               网页上传的本地 txt（默认书库目录）
exports/             导出的 txt / 书源（写完后自动下载）
offline-cache/       离线下载缓存
online-cache/        在线阅读临时缓存
server.json          运行中服务的端口与 token（单实例检测用）
```

## 启动器（Windows）

- `bin/launch.vbs`：由 `wscript.exe` 执行的无黑框启动器；用安装器写入的 `bin/node-path.txt`（当前 node 绝对路径）启动 `dist/cli.js`，文件不存在时回退到 PATH 里的 `node`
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

- `public/bridge.js`：页面侧的 webview 桥——提供 `window.acquireVsCodeApi()`（postMessage → `POST /api/msg`；下行消息由 `EventSource /api/events` 派发为 `window` 的 `message` 事件，与 VS Code webview 行为一致），以及宿主弹窗/toast/下载的页面交互
- 宿主下发 `init.slackerAvailable=false`，侧栏据此隐藏「摸鱼模式」入口
- 空态引导语按平台区分（浏览器版提示「书架 → ＋ 添加书籍」）

## 测试

```bash
node scripts/smoke.js    # 不需要浏览器：HTTP 模拟页面侧走完 ready/上传/打开/阅读/设置/单实例/退出 全链路
```

## 已知差异 / 局限

- 文件选择是**网页上传**（文件会复制进数据目录 `books/`）；没有「使用原路径（不拷贝）」语义
- 「选择书库目录」调用 Windows 原生文件夹选择框（PowerShell `FolderBrowserDialog`），非 Windows 平台回退为不弹框
- 无摸鱼模式（VS Code 专属）
