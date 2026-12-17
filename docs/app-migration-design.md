# r-novel Android App 迁移设计

> 方案 A：纯原生 Kotlin + Jetpack Compose（Kotlin 重写书源规则引擎）  
> 版本：v1.0 ｜ 2026-12-16（v1.1 修订 2026-12-17）｜ 状态：设计稿（未开始 App 业务开发）
> 开发实施手册（环境/脚手架/数据表/规则移植/任务拆解/自检）：`docs/app-development-guide.md`

---

## 0. 结论摘要

| 决策项 | 结论 |
|---|---|
| 平台 | 仅 Android（不做 iOS / 鸿蒙） |
| 存储 | 纯离线本地存储；不接云存储、不做账号与云同步 |
| 技术路线 | **方案 A：纯原生 Kotlin + Jetpack Compose**，规则引擎用 Kotlin 重写，`@js` 脚本由内嵌 QuickJS 执行 |
| 数据互通 | 与 VS Code 插件 / 浏览器版通过**数据包文件**互相导入导出（合并语义，非同步）；兼容现有 bundle v1，规划 v2 |
| 现有功能 | 全部对齐：TXT 导入、书架、阅读记录、目录已读状态、书源管理与搜索、笔记、历史、离线缓存、设置 |
| 书源管理 | 现状已在公共包 `packages/core`（插件与浏览器共用）；App 之后**数据格式与规则夹具共享、引擎代码由 TS 与 Kotlin 各一份实现**（详见第 4 节） |
| 原型 | `docs/prototype/app-prototype.html` 可点击原型 + 23 张界面图（`docs/images/app-*.png`） |

---

## 1. 目标与非目标

### 1.1 目标

1. 在 Android 上获得接近主流阅读 App（如起点读书）的**原生流畅体验**：启动快、翻页跟手、长列表不卡、后台下载稳。
2. 功能与现有 VS Code 插件 / 浏览器版对齐，并补齐移动端刚需：扫码/文件导入 TXT、多源并发搜索、离线下载（前台服务 + 通知）、长按摘录笔记、音量键翻页等。
3. 数据可**离线互通**：App 导出的数据包能导入插件/浏览器版，反之亦然（书架与进度、书源、笔记、历史、设置、可选缓存与书籍本体）。
4. 书源格式与 legado（阅读 App）保持兼容：用户现有的 `book-sources.json` 可直接导入，无需转换。

### 1.2 非目标（明确不做）

- 不做 iOS / 小程序 / 桌面原生客户端。
- 不做账号体系、云同步、网络存储、多端实时同步。
- 不做书城、付费章节、章评/书评社区、听书、漫画。
- 不内置任何书源与小说内容；不绕过付费或 DRM。
- 不做「摸鱼模式」（隐藏窗口等桌面端特有功能）。

---

## 2. 选型：为什么采用纯原生（方案 A）

### 2.1 候选方案对比

| 维度 | 方案 A：纯原生 Kotlin + Compose（**采用**） | 方案 B：原生壳 + 内嵌 WebView 复用 Vue 界面 | 方案 C：Capacitor / H5 套壳 |
|---|---|---|---|
| 交互体验 | 最好：原生手势、动画、列表回收、系统返回/音量键/通知栏打通 | 阅读正文可接受，菜单/目录/设置/滚动列表有 WebView 拖影与键盘/返回键适配成本 | 同 B，且插件桥接层更难控 |
| 与现有代码关系 | 仅共享**数据格式与规则夹具**；UI 与引擎在 Kotlin 重写 | 复用 `packages/ui` 大部分界面与 `packages/core`（经桥接） | 复用 UI，但 Node 宿主无法直接搬（`host` 依赖 Node API） |
| 书源引擎 | Kotlin 实现一份，与 TS core 行为对齐（一致性夹具保障） | 直接复用 `packages/core`（TS），零重写 | 同 B |
| 包体 / 启动 | 小（Compose + QuickJS 约 6–9 MB），冷启动快 | 需带 WebView 资源与桥接，启动有 WebView 初始化开销 | 同 B |
| 后台下载 | 前台服务 + 通知栏原生可控 | 需 JS ↔ 原生桥接任务状态，应用退后台被系统回收风险高 | 同 B |
| 系统集成 | SAF 文件选择、分享接收、通知、音量键、深色模式全部原生 | 需逐个写桥接 | 桥接更受限 |
| 维护成本 | 引擎双实现（TS + Kotlin），靠夹具与流程控制 | 一套 TS，但桥接层与 WebView 兼容问题长期存在 | 同 B |

### 2.2 结论

用户的判断是对的：**纯原生交互效果最好**，尤其阅读器的分页/翻页、目录长列表、书源批量检测、后台下载这几处是 WebView 最容易露怯的地方。选方案 A 的代价是书源规则引擎需要 Kotlin 重写一份，这通过第 4 节的一致性机制控制风险；数据层面与现有两端保持同一份 JSON 格式，互通不受影响。

### 2.3 技术栈

| 领域 | 选型 | 说明 |
|---|---|---|
| 语言 / UI | Kotlin 2.x、Jetpack Compose（Material 3） | 单 Activity + Compose Navigation；minSdk 26，targetSdk 35 |
| 状态 | ViewModel + StateFlow + 单向数据流 | 与现有 Vue 端的 store 思路对应 |
| 数据库 | Room（SQLite）+ 索引 + 事务 | 书架/章节/笔记/历史/书源/下载任务 |
| 偏好设置 | DataStore（Proto/Preferences） | 阅读设置等轻量键值；导出时映射回 `novelReader.settings` |
| 网络 | OkHttp 4 + 自实现 CookieJar 持久化 | 对齐现有 `sourceHttp.ts`：UA/header/重定向/超时/编码识别 |
| JSON | kotlinx.serialization（书源对象保留未知字段透传） | `extra` 字段原样保存，与 core 的 `[extra: string]: unknown` 一致 |
| HTML 解析 | jsoup（DOM + CSS 选择器） + 自实现文本语义层 | CSS 选择器能力是 core 自实现 `css.ts` 的超集；`@text/@ownText/@html` 语义按夹具对齐 |
| JS 运行时 | **QuickJS**（Android AAR，如 `app.cash.quickjs` / `quickjs-android`） | 仅用于规则里的 `<js>`/`@js:` 与 `jsLib`；带超时与内存上限 |
| 图片 | Coil（封面，可选） | 书源封面加载，磁盘缓存 |
| 异步 | Kotlin Coroutines + Flow | 搜索并发用 Semaphore 限流 |
| 后台任务 | 前台服务（`foregroundServiceType="dataSync"`）+ 通知 + Room 任务表 | 下载队列与进度通知；不用 WorkManager 跑长任务本体 |
| 文件访问 | SAF（`ACTION_OPEN_DOCUMENT` / `OpenDocumentTree`）+ 系统分享 Intent | 导入 TXT / 导入导出数据包，无需存储权限 |
| 依赖注入 | 手写容器或 Hilt（二选一，倾向轻量手写） | 小团队降低构建复杂度 |

---

## 3. 现状盘点：现有代码里与书源相关的部分

| 模块 | 文件 | 行数（约） | 职责 |
|---|---|---|---|
| 公共包 `packages/core` | `bookSource.ts` | 678 | 书源数据模型（legado 字段 camelCase）、启停/失效判定（`FAIL_THRESHOLD=2`、`failStreak`、`deadAt`）、`BookSourceView` 精简视图 |
| | `rules/evalRule.ts` | 384 | 规则求值统一入口：`a\|\|b` 兜底 → `{{}}` 插值 → 前缀 `@js/@css/@json` → 提取后缀 `@text/@ownText/@html/@href/@src/@attr=` → `##正则##替换`；不支持 XPath（`UnsupportedRuleError`） |
| | `rules/html.ts` `css.ts` `jsonPath.ts` `url.ts` `entities.ts` | 983 | 轻量 DOM 解析、CSS 选择器、JSONPath、相对 URL 解析、HTML 实体 |
| | `rules/sandbox.ts` | 226 | `@js:` 执行契约 + 纯 JS 默认实现（`java.*` API、同步脚本 + ajax 占位符重放最多 3 轮） |
| | `online/searchService.ts` `onlineBook.ts` `ruleApply.ts` `searchUrl.ts` `sourceHttp.ts` | 1006 | 多源并发搜索聚合、在线书籍详情/目录/正文、搜索 URL 模板、书源 HTTP（编码/Header） |
| | `novelParser.ts` `encoding.ts` | 369 | TXT 分章解析；编码识别（BOM → 严格 UTF-8 → GB18030 回退） |
| | `history.ts` `notes.ts` `shelf.ts` `settings.ts` | 1667 | 历史/笔记/书架/设置的纯逻辑与默认值 |
| 宿主 `packages/host` | `rules/jsSandbox.ts` | 196 | Node `vm` 执行器（注入到 core 的 `setJsScriptRunner`） |
| | `offline/offlineStore.ts` `downloadService.ts` | 1001 | 离线缓存目录、下载队列/并发/重试 |
| | `dataBundle.ts` | — | 数据包 v1 导出/导入/合并（插件 ⇄ 浏览器） |
| 界面 `packages/ui` | `components/*` `reader.css` | — | Vue 3 界面（书源管理、搜索、目录三态、设置、阅读区等） |
| 测试 `apps/vscode/scripts` | `test-rules-*.js` `test-js-sandbox.js` `test-source-*.js` `test-parser.js` 等 | — | 规则/书源/解析的现有测试 |

**结论：书源管理确实是公共包。** VS Code 插件和浏览器版没有各自的实现，它们只做「壳」（宿主存储、网络、面板），书源模型、规则引擎、在线抓取逻辑都在 `packages/core`，改一次两端同时生效。

---

## 4. 书源管理与公共包边界（回答「以后要不要三端重写」）

### 4.1 App 纯原生之后，哪些共享、哪些各自实现

| 层面 | 共享方式 | 插件 / 浏览器版 | Android App |
|---|---|---|---|
| 书源 JSON 数据格式（字段、语义、legado 兼容） | **共享同一份 schema**（文档 + 夹具 + 类型定义） | 读写 | 读写，未知字段原样透传 |
| 数据包格式（bundle v1 / v2） | **共享同一份格式** | 读写 | 读写 |
| 规则求值引擎 | **不共享代码，共享行为**：同一套「规则一致性夹具」 | TS（`packages/core`） | Kotlin（`:novel-core` 模块的 `rules` 包） |
| JS 沙箱 `java.*` API | 共享 API 清单与行为（`sandbox.ts` 的契约，含 UNSUPPORTED 清单） | Node `vm` / 纯 JS 兜底 | QuickJS + Kotlin bridge + JS polyfill |
| UI、存储、下载、系统集成 | 各自实现 | Vue / 文件 / Node | Compose / Room / 前台服务 |

也就是说：**不是「三端各写一遍」，而是「TS 一份（插件 + 浏览器共用）+ Kotlin 一份（App）」两端引擎**，外加各自的界面。

### 4.2 后续变化时的改动矩阵

| 变化类型 | 举例 | 需要改哪里 |
|---|---|---|
| 用户导入新书源（数据变化） | 书源站改版、新增站点；用户从源仓库导入新 JSON | **三端都不用改代码**；书源是数据，新字段透传保存 |
| 新增一个书源里**可选展示**的字段（不参与解析逻辑） | 新增 `bookSourceComment` 之类、新增 `customButton` | 三端都不用改逻辑（透传）；App 想展示才改 App UI |
| 规则引擎**语法/语义扩展** | 新增选择器写法、新提取后缀、`{{}}` 新变量、XPath 支持 | **改两处引擎**：`packages/core`（TS，插件与浏览器同时生效）+ App 的 Kotlin 引擎；两端补充同一夹具用例 |
| `@js` 沙箱新增 `java.*` API | 补 `hexDecodeToString`、`getWebViewUA` 等 | 两处：`sandbox.ts` 默认实现 + Kotlin bridge / polyfill；同步夹具 |
| 新增一种「书源类型」（不同 JSON 结构或不同抓取协议） | 例如 JSON API 型书源、需要登录 POST 的源 | 先扩数据模型与引擎两处；若需要新 UI（如表单配置），只改需要该能力的客户端 UI（App 或 Vue） |
| 纯界面/交互变化 | 书架样式、目录状态、新设置项 | 只改对应端 UI；若影响导出字段，补充 bundle 映射 |

### 4.3 一致性保障机制（方案 A 的核心工程手段）

1. **跨端规则一致性夹具（conformance fixtures）**
   - 新增目录 `fixtures/rule-conformance/`（仓库根，平台无关）：每个用例一个 JSON：
     ```json
     {
       "id": "css-basic-01",
       "input": { "html": "<div class='book'><a href='/b/1'>斗破</a></div>", "baseUrl": "https://example.com/list" },
       "rule": "class.book@tag.a@text",
       "expect": "斗破"
     }
     ```
   - TS 端测试（`apps/vscode/scripts/test-rules-conformance.js`）与 Android 端 JVM 单测（`:novel-core` 的 `src/test`）**读取同一批文件**，逐条断言。
   - `##正则##`、`{{}}`、`@js`、JSONPath、编码、URL 拼接、错误类型（unsupported/syntax/empty）都有用例；优先级：先把现有 `test-rules-*.js` 里的断言迁入夹具，再补边界样例。
   - CI 门禁：夹具在两端都通过才允许合并；修改引擎必须附带夹具变更。
2. **离线差分测试（golden test）**
   - 用 20–30 个真实书源的「搜索页/目录页/正文页」静态 HTML 快照（脱敏保存），分别喂给 TS 引擎与 Kotlin 引擎，输出结果逐字段比对；差异列入修复清单。
3. **`@js` 契约对齐**
   - 现有 1491 个真实书源实测（`C:/ProgramData/r-novel/book-sources.json`）：**758 个（50.8%）规则里含 `@js:`/`<js>`**，15 个带 `jsLib`，110 个 `searchUrl` 里含 JS；另有 1444 个用 `{{}}`、1244 个用 `##正则##`、54 个显式 `@css:`、5 个 `@json:`、73 个以 `//` 或 `/html` 开头（XPath 风格，现有 TS 引擎同样不支持，会标「暂不支持」）。
   - 结论：App 必须内嵌 JS 运行时（QuickJS），否则一半书源不可用。Kotlin 侧把 `sandbox.ts` 的默认实现（纯 JS 那层 polyfill：`key/page/baseUrl/result/book/source/java/console`）原样做成 assets 里的 `sandbox-polyfill.js`，只把 `java.ajax / md5 / base64 / hmac / put / get / log` 通过 bridge 接到 Kotlin；这样两端 JS 语义天然一致，bridge 只负责与语言无关的少数函数。
   - 限制同样对齐：同步脚本 + ajax 占位符重放（≤3 轮、每轮 ≤20 个 URL），QuickJS 执行加超时（默认 5s，可按规则配置）与内存上限；`UNSUPPORTED` 清单保持同一份，命中时抛出对应错误并记录到书源检测结果。
4. **书源数据模型版本化**
   - Kotlin 端 `BookSource` 只声明引擎用到的字段，其余全部进 `extra` 原样保存（导入→导出不丢字段，与 TS `[extra: string]: unknown` 行为一致）。
   - 书源对象可带 `minEngine`/能力位（可选字段，缺省视为 1）；App 遇到不认识的规则语法按 `UnsupportedRuleError` 处理，在书源列表展示「暂不支持」，不静默失败、不损坏数据。
5. **变更流程（写进 CONTRIBUTING/README）**
   - 改规则引擎的 PR 必须同时提交：夹具用例 + TS 端通过 + Android 端单测通过（Android 端未初始化前先在文档记录待办）。

### 4.4 可选的长期演进（现在不做）

如果未来规则语法升级频繁、双端同步成本变高，可评估把引擎收敛为一份：

- **Kotlin Multiplatform**：把引擎改为 KMP，TS 端通过 WASM/JS 绑定调用（改动大，暂不采用）。
- **Rust 核心 + JNI/WASM**：一份实现多端调用（引入构建链复杂度，暂不采用）。
- **触发条件**：出现两端行为差异导致用户可感知的问题 ≥ 每月一次，或 TS 端规则引擎大版本重构时。当前规模（引擎约 2.6k 行 TS）用夹具管控足够。

---

## 5. 总体架构

```
┌─────────────────────────────── app（Android 应用） ───────────────────────────────┐
│  feature-ui（Compose 页面）                                                        │
│    shelf 书架 │ reader 阅读器 │ catalog 目录 │ source 书源/搜索 │ download 下载     │
│    notes 笔记 │ history 历史 │ profile 我的 / 数据导入导出 │ settings 设置          │
├───────────────────────────────────────────────────────────────────────────────────┤
│  domain（纯 Kotlin，可单测）                                                       │
│    rules          规则求值（CSS/HTML/JSONPath/URL/模板/正则/@js 契约）              │
│    engine-online  搜索聚合 · 在线详情/目录/正文 · 换源 · 书源检测                    │
│    reader         分章/分页算法 · 编码识别 · 阅读进度与已读状态                     │
│    bundle         DataBundle v1/v2 编解码 · 合并策略 · 去重                         │
│    download       下载任务状态机（与执行器解耦）                                     │
├───────────────────────────────────────────────────────────────────────────────────┤
│  data（Room + DataStore + 文件）                                                   │
│    BookDao ChapterDao ProgressDao SourceDao NoteDao HistoryDao DownloadDao         │
│    SourceRepository · ShelfRepository · NoteRepository · SettingsRepository        │
│    LocalFiles（novel-books / offline-cache / online-cache / exports / imports）    │
├───────────────────────────────────────────────────────────────────────────────────┤
│  platform（Android 适配）                                                          │
│    OkHttp + CookieJar + 编码嗅探 │ QuickJS bridge │ ForegroundService + 通知        │
│    SAF 文件选择/保存 │ 分享接收 │ 音量键/返回键 │ 深色模式 │ 网络状态监听             │
└───────────────────────────────────────────────────────────────────────────────────┘
```

Gradle 模块建议（先少后多，避免过度拆分）：

```
:app                  Android 应用（Compose UI + 平台适配 + DI 装配）
:novel-core          纯 Kotlin/JVM 模块：数据模型、规则引擎、在线引擎、分章/编码、
                     bundle 编解码、设置模型、默认值（不依赖 Android SDK，便于单测）
:novel-data          Room / DataStore / 文件 / Repository（Android 库）
```

`novel-core` 不依赖 Android SDK，保证规则引擎与 bundle 单测跑在 JVM 上；`novel-core` 内部包名与 TS 模块一一对应（如 `rules/EvalRule.kt` ↔ `rules/evalRule.ts`），便于对照移植与 review。

---

## 6. 数据模型与本地存储

### 6.1 Room 表（概要）

| 表 | 关键列 | 说明 |
|---|---|---|
| `books` | `id` PK、`title`、`author`、`format`(local/online)、`file_path`（App 私有路径，local）、`source_id`、`book_url`、`toc_url`、`total_chapters`、`chapter_index`、`scroll_ratio`、`chapter_ratios_json`、`read_chapters_json`、`cover_url`、`added_at`、`updated_at`、`extra_json` | 对应 `novelReader.shelf` 数组元素；`format=online` 对应现有 `online://<sourceId>/<hash>` 书架项 |
| `chapters` | `book_id`、`idx`、`title`、`url`、`word_count`、`cached_path`、`fetched_at`，PK(`book_id`, `idx`) | 本地 TXT 章节在首次打开时生成；在线书目录抓取后写入 |
| `sources` | `id` PK、`name`、`url`、`group_name`、`enabled`、`search_url`、`rule_search_json`、`rule_book_info_json`、`rule_toc_json`、`rule_content_json`、`header_json`、`charset`、`js_lib`、`variable`、`custom_order`、`added_at`、`last_check`、`last_check_ok`、`last_check_message`、`fail_streak`、`dead_at`、`dead_reason`、`raw_json` | `raw_json` 保存原始书源对象保证透传不丢字段；`dead_at > 0` 即失效（与 core `isDead` 一致），连续失败 `FAIL_THRESHOLD = 2` 自动失效，成功一次重置 |
| `notes` | `id` PK、`book_id`、`book_title`、`chapter_index`、`chapter_title`、`paragraph_index`、`quote`、`text`、`created_at`、`updated_at` | 与现有 `notes.ts` 字段对应；`quote` 为空即仅想法 |
| `history` | `id` PK、`kind`(local/online)、`ref`（file_path 或 book_url）、`book_id`、`title`、`author`、`chapter_index`、`chapter_title`、`read_at` | 对应 `novelReader.history` 的 `local`/`online` 两组 |
| `download_tasks` | `id` PK、`book_id`、`mode`(unread/all/custom)、`from_idx`、`to_idx`、`status`、`total`、`done`、`failed_json`、`created_at`、`updated_at` | 断点续传依据 `done` 与 `offline-cache` 里的文件 |
| `bookmarks` | `book_id`、`chapter_index`、`paragraph_index`、`created_at`、`note` | 书签（阅读菜单里可加） |

DataStore 键：

- `settings.*`：**共享字段**（`fontSize`、`fontFamily`、`lineHeight`、`paragraphSpacing`、`theme`）与现有 `novelReader.settings` 做映射读写（主题 id 映射与桌面独有字段保留规则见开发手册 §4.4；桌面 `shortcutPrev/Next`、`widthRatio`、`province/term/festival`、`contentWidth` 等原样保存在 `legacy.settingsRaw` 中随导出回写）。**App 独有设置**（`letterSpacing`、`pageMarginDp`、`pageAnim`、`tapTurnEnabled`、`volumeKeyPage`、`showChapterTitle`、`autoNight`、`keepScreenOn`、`wifiOnlyDownload`）存独立键 `novelReader.appSettings`，不污染 `novelReader.settings`、不破坏旧端读取。
- 机器相关键（`novelReader.cachePath` 等）不进数据包，与现有 `LOCAL_ONLY_STATE_KEYS` 一致。

### 6.2 本地目录（App 私有存储）

```
context.filesDir/r-novel/
  novel-books/                 导入的 TXT 书库（对应现有 <cachePath>/novel-books）
  offline-cache/<bookId>/      离线章节（<idx>.txt + meta.json，或单章 JSON）
  online-cache/<sourceId>/     在线正文/目录缓存
  exports/                     导出的数据包临时目录
  imports/                     导入的中间文件
  book-sources.json            书源快照（与插件/浏览器同名文件格式一致，便于直接导出/迁移）
```

- App 默认**不写入公共存储总目录**（Android 10+ 分区存储限制，`C:\ProgramData\r-novel` 仅桌面端概念）；用户若要把书库放到 SD 卡或公共目录，通过 SAF 授权目录（选做，MVP 不做）。
- 读取其他桌面端同名文件（`book-sources.json`、`*.rnbundle`）走 SAF 选择文件，不依赖固定路径。

### 6.3 与现有桌面端字段的映射

- 书架项：`filePath`（桌面端绝对路径）在 App 上映射为 `books.file_path`（App 私有相对路径）；数据包导入时按第 11.3 节规则做书源绑定。
- 书源：`book-sources.json` 的 `{ v: 1, items: [...] }` 原样读取，`id` 为主键做去重合并。
- 设置：`novelReader.settings` 的 JSON 直接映射到 DataStore。

---

## 7. 书源引擎（Kotlin）

### 7.1 规则求值流程（与 `rules/evalRule.ts` 一一对应）

1. **`a||b` 兜底**：按顶层 `||` 切分（尊重引号与括号），前一段无结果再用后一段。
2. **`{{...}}` 插值**：`{{key}}`、`{{page}}`、`{{$.a.b}}`（JSON）、`{{book.title}}`、`{{@@规则}}`（当前节点再求值，深度 ≤ 3）。
3. **规则前缀**：`@js:` / `<js>…</js>` → QuickJS 沙箱；`@css:` → jsoup 选择器；`@json:` → JSONPath；无前缀按内容类型推断（HTML/JSON）。
4. **提取后缀**：`@text`、`@ownText`、`@html`、`@href`、`@src`、`@attr=xxx`。
5. **`##正则##替换` 后处理**：全局替换，支持 `$1`；`##正则##`（无替换段）表示删除匹配。
6. **错误分类**：`unsupported`（如 XPath 规则以 `//` 或 `/html` 开头、沙箱未实现 API）、`syntax`、`empty`、`network`、`js`——与 TS 端 `RuleErrorKind` 一致，用于书源检测信息与「暂不支持」标记。

### 7.2 各子模块实现对应

| TS（core） | Kotlin（`novel-core/rules`） | 备注 |
|---|---|---|
| `html.ts`（轻量 DOM） | 用 jsoup 解析为 Document，另封装 `HtmlNode` 语义层 | 文本抽取规则（`nodeText` 合并子节点文本、去首尾空白、`<br>` 处理）按夹具对齐 |
| `css.ts` | jsoup `Selector`（`select/selectFirst`） | jsoup 选择器是超集；`@ownText` 用 `Element.ownText()` 并做空白归一 |
| `jsonPath.ts` | 移植为 `JsonPath.kt` | 行为保持与 TS 完全一致（只需移植 150 行） |
| `url.ts` | `Url.kt` + OkHttp `HttpUrl.resolve` 对照 | 相对路径、协议相对 `//host`、`baseUrl` 缺失时的错误文案保持一致 |
| `evalRule.ts` | `EvalRule.kt` | 主流程逐条对齐；`resolveRuleList`（列表规则逐项求值）同样实现 |
| `sandbox.ts` | `Sandbox.kt` + QuickJS + `assets/sandbox-polyfill.js` | 见 7.3 |
| `online/sourceHttp.ts` | `SourceHttp.kt` | OkHttp + 编码嗅探 + Header/UA + CookieJar + 重定向 |
| `online/searchService.ts` | `SearchService.kt` | 协程并发（`Semaphore(16~24)`）+ 超时 + 结果聚合去重 |
| `online/searchUrl.ts` | `SearchUrl.kt` | 搜索 URL 模板与关键字编码（GBK 站点按源 charset 编码） |
| `online/ruleApply.ts` `onlineBook.ts` | `OnlineBook.kt` | 详情/目录/正文抓取、分页合并（`nextContentUrl`/`nextTocUrl`） |
| `encoding.ts` | `TextEncoding.kt` | BOM（UTF-8/UTF-16LE/BE）→ 严格 UTF-8 校验 → GB18030 回退，与 TS 决策顺序一致 |
| `novelParser.ts` | `NovelParser.kt` | 分章正则、卷名处理、空章过滤、首行标题规范；用同一批 TXT 夹具验证章节数与标题 |

### 7.3 QuickJS 沙箱

- 启动：每个书源检测/搜索批次复用同一个 QuickJS 实例池（或按需创建，单次规则执行设超时 5s，可配置）；`java.*` bridge 用 Kotlin 实现并注入 polyfill 的 `sandbox.java`。
- 对齐 `sandbox.ts` 默认实现暴露的全局：`key`、`page`、`baseUrl`、`result`、`book`、`source.{bookSourceName,getKey,getVariable,setVariable}`、`console.log`、`java.*`，以及 JSON 列表项字段作为全局变量（`globals`）。
- `java.*` 已实现：`ajax`、`ajaxAll`、`connect`、`put`、`get`、`log`、`md5Encode`、`md5Encode16`、`base64Encode`、`base64Decode`、`encodeURI`、`HMacHex`、`HMacBase64`、`timeFormat`、`random`、`getString`。
- 显式未实现（与 TS 端 `UNSUPPORTED` 清单一致，命中抛 `JsSandboxError`，文案为「暂不支持: java.xxx」）：`base64DecodeToByteArray`、`androidId`、`downloadFile`、`importScript`、`webView`、`startBrowser`、`startBrowserAwait`、`getWebViewUA`、`htmlFormat`、`strToBytes`、`bytesToStr`、`hexDecodeToString`、`hexEncodeToString`、`t2s`、`s2t`、`toast`。
- 同步脚本 + ajax 占位符重放策略与 TS 端相同（3 轮，每轮最多 20 个请求），所以在 QuickJS 里不需要真的同步网络调用。
- 后续如果要做 `webView` / `startBrowser` 类书源（少数站点靠 JS 渲染），单独评估 WebView 后台抓取，不进 MVP。

### 7.4 网络层

- OkHttp：连接超时 10s、读超时 15s、重试 1 次；`User-Agent` 默认与桌面端 `http.ts` 一致（Chrome 桌面 UA，避免移动 UA 让站点返回不同 HTML 导致规则失配），书源 `header` JSON 可覆盖。
- CookieJar：内存 + 持久化（按域名存到 Room/文件），搜索/目录/正文共享同一套 Cookie。
- 响应解码：读 `Content-Type` charset / 书源 `charset` / 字节嗅探（同 `encoding.ts`），GBK/GB18030 站点正常解码。
- 并发：搜索默认同时查询前 N 个启用源（按 `customOrder` 与质量排序），每源超时 8–10s；结果按 `name+author` 聚合，优先展示多源命中的条目。
- 明文 HTTP：真实书源中 554 个是 `http://` 域名，App 需允许 cleartext（见第 13 节）。

---

## 8. 阅读器

### 8.1 分页与渲染

- 字体：阅读正文默认衬线字体（宋体/系统 serif），可选黑体/楷体；字号 14–28sp，行距 3 档（紧凑/标准/宽松），段间距、页边距可调；主题 5 套（羊皮纸/米黄/护眼/夜间/省电），默认羊皮纸，与现有设置语义对应。
- 分页：Compose `TextMeasurer` + `Paragraph` 按可用宽高二分切页；分页结果按 `(chapterId, fontSize, lineHeight, fontFamily, padding, width, height)` 缓存（内存 LRU + 可选落库），章节打开时先同步分页首屏，再异步补全整章页表。
- 两种阅读模式：
  - **翻页模式**：左右点击/滑动翻页；动画支持 覆盖、平移、无（仿真翻页列为 M5 可选增强，首版可先不做）。
  - **滚动模式**：`LazyColumn` 章节内连续滚动，进度用 `scrollRatio`（与现有 `chapterRatios` 语义一致）。
- 点击区域：左 1/3 上一页、中 1/3 呼出菜单、右 1/3 下一页（可配置）；音量键翻页（`onKeyDown` 拦截 `KEYCODE_VOLUME_UP/DOWN`，设置里可关）；返回键先收起菜单再退出阅读页。
- 底部状态栏（进度条 + 「第 N 章 · 本章字数」+ 百分比）独立成行、不覆盖正文：正文区底部留 16px 内边距，正文最后一行的底边在状态栏上方至少 16px；不再在正文右下角叠加页码（页码信息由状态栏表达）。
- 沉浸式状态栏：阅读页隐藏系统栏（`WindowInsetsController`），点击屏幕恢复；与现有「显示状态栏」设置对应。
- 呼出菜单：点中间呼出；顶部书名栏（返回、书名/作者、换源胶囊；顶栏与底部面板同色，比正文深一档；顶栏总高 84px = 状态栏 36 + 内容区 48，顶栏底到正文大标题留 12px）+ 底部面板，**配色跟随当前阅读主题**（默认羊皮纸为暖黄纸感面板 + 深褐文字，夜间主题换深色）。**不加蒙层、不加阴影**（正文保持原纸色清晰可见，面板靠「同色系偏深 + 直角硬边」与正文分界）；点击面板/顶栏以外的正文区域收起菜单。**呼出菜单是浮层**：底层正文与阅读页使用同一排版（同样的标题、行数、行位置），上下栏出现/收起时正文不重排、不被挤压，仅被面板覆盖。**出现/收起带滑动动画**：顶栏自上方滑入、底部面板自下方滑入（约 240ms ease-out），收起时反向滑出（约 220ms），正文保持不动。面板三行：① 章节进度（左标签 + 右「第 513 章 / 共 761 章」）；② 一行「‹ 上一章 — 胶囊滑轨 + 白色圆点 — 下一章 ›」（进度条与上下章合并，不单独显示百分比行）；③ 最后一排 6 个圆形功能按钮（目录 / 设置 / 笔记 / 缓存 / 换源 / 夜间·日间；6 个按钮统一样式——控件底圆钮 + 深色图标 + 面板次文字，不设常亮的主入口；夜间按钮按当前主题切换月亮/太阳图标与「夜间 / 日间」文案）。

### 8.1.1 阅读设置面板（参考起点阅读：一级面板 + 二级上滑面板）

> 头部与间距遵循 8pt 栅格（Material / iOS HIG 通用做法：间距取 4 的倍数、常用 8/12/16）：状态栏 36px + 顶栏内容 48px = 84px，顶栏底到正文大标题 12px；阅读页章节栏 44px（内容 32 + 上下 6），章节小字与大标题之间 16px。阅读页与呼出菜单共用同一正文排版，两屏标题、行位置完全一致。

阅读页呼出菜单点「设置」（对应起点阅读阅读页右下角的「设置」入口）弹出底部面板；面板只保留高频项，二级设置以「收起一级、自底部弹出二级」的方式切换（同一底部位置，一级向下滑出、二级向上滑入）：

- **一级面板**（占屏高约 32%，暖黄纸感底色、比正文深一档，**无蒙层、无阴影**、直角硬边分界，正文保持清晰可作即时预览；点面板以外的正文区域收起回阅读页）：
  1. 亮度：胶囊内「小太阳 — 滑条 — 大太阳」+ 右侧「随系统」「护眼」两个开关（写 `WindowManager.LayoutParams.screenBrightness`，不申请系统权限）；
  2. 字号：胶囊内 `−  19  +`（点按步进，当前值居中）+ 右侧「字体与间距 ›」入口；
  3. 主题：圆形色点一排（羊皮纸/米黄/夜间/省电/护眼，羊皮纸为默认并排第一；选中项强调色外圈 + 实底勾；夜间/省电/护眼圆内带小字标签）+「更多」入口；
  4. 快捷入口行：翻页方式、显示设置、更多设置三个胶囊按钮。
- **二级面板**（点一级面板红框内任一入口触发：一级面板向下收起，二级面板自底部向上弹出；二级面板左上角为向下箭头「∨」按钮，点击它或点面板以外的区域 → 二级向下收起、一级自底部向上弹出；无「完成」按钮，改动即时生效）：
  - **字体与间距**：顶部「∨ + 标题」；下方两列滑条（页边距 / 行距 / 段间距 / 字距，胶囊滑轨 + 白色圆点，标签行右侧显示当前档位）；再下方 2 列字体卡片（宋体 / 黑体 / 楷体 / 系统默认，各自字体渲染；选中项为透明底 + 2px 强调色描边 + 强调色加粗文字/勾，未选为实色控件底，参考起点「文字设置」）。
  - **翻页方式**：覆盖 / 平移 / 滚动 / 无 4 个图标卡 + 一句说明（原型中的「仿真」为 M5 可选增强目标态，首版不显示）。
  - **显示设置**：显示章节标题、显示状态栏、跟随系统自动夜间、保持屏幕常亮四个开关（带副文案）。
  - **更多设置**：音量键翻页、点击左右区域翻页两个开关 + 点击区域示意（左 1/3 上一页 / 中间呼出菜单 / 右 1/3 下一页；默认高亮中间「呼出菜单」）。
- 一级 / 二级面板与呼出菜单顶栏同色（正文同色系、深一档），均无蒙层、无阴影、直角硬边；夜间主题下同步换深色。
- 动画：0 级呼出菜单顶栏上滑入 / 底栏下滑入（240ms），收起反向（220ms）；1 级设置面板自底部滑入（260ms），收起下滑出（240ms）；一级 ↔ 二级 240–260ms 上下滑动；目录页自右侧滑入（260ms），离开（返回呼出菜单 / 点章节 / 去下载）向右滑出（220ms），滑出期间作为覆盖层盖在目标屏之上，露出下层的呼出菜单或阅读页（页面栈式）。所有弹窗与目录页的出现与离开均有动画（截图模式跳过动画直接取最终态）。

### 8.1.2 阅读主题与配色规范（5 套主题 + 配色层级）

主题作用于阅读页、呼出菜单、目录页与设置面板（菜单/设置背景克隆自阅读页；目录页直接使用同一套主题变量，无固定写死颜色）；原型桌面第二排可切换，设置面板主题圆点与呼出菜单「夜间/日间」按钮同样可切；默认主题为羊皮纸（主题圆点、桌面主题按钮均排第一）；也支持 URL 参数 `?theme=night`（parchment / paper / green / night / black）。

| 主题 | 纸色（正文底） | 正文 | 面板底 | 控件底 | 强调实底 | 强调文字 | 实底前景 |
|---|---|---|---|---|---|---|---|
| 羊皮纸（默认） | `#EFE0C0` | `#3A2C18` | `#CCB387` | `#E4D1AB` | `#8A3418` | `#7A2F16` | `#FFFFFF` |
| 米黄 | `#F6EFE0` | `#2B2520` | `#D8C29B` | `#EFE3CC` | `#A43E20` | `#8A3418` | `#FFFFFF` |
| 护眼 | `#DDE8D2` | `#22301F` | `#B8C9A7` | `#D4E0C6` | `#2E5B36` | `#234A2B` | `#FFFFFF` |
| 夜间 | `#1B1917` | `#D8CFBD` | `#2F2B25` | `#403A32` | `#D08A5E` | `#E6A379` | `#1F150E` |
| 省电（纯黑） | `#0B0B0A` | `#CBC4B4` | `#1B1A17` | `#292723` | `#D08A5E` | `#E6A379` | `#1F150E` |

配色规则（解决此前「面板发灰、层级糊在一起」的问题）：

1. **三层明度阶梯**：正文纸色 → 控件底（比面板浅一档，L* 差 ≥8）→ 面板底（浅色主题羊皮纸/米黄的面板比正文深 15–16 L*；深色主题面板比正文亮 7–9 L*），控件与面板之间靠明度差硬分界，不靠阴影/蒙层。
2. **控件底用实色，不用半透明白**：半透明白叠在暖底上会变成灰浊的卡其中间色，全部改为实色 `--ctrl-bg`。
3. **单一强调色**：每套主题只有一个强调色族（米黄/羊皮纸为赭红，护眼为墨绿，夜间/省电为亮橙）：开关、滑条、主题勾、选中文字、边框统一用它，取消此前赭红 + 金棕双强调。
4. **选中态不用纯白底**：设置面板选中 = 透明底（露出面板）+ 2px 强调色内描边 + 强调色加粗文字/图标 + 勾；未选 = 实色控件底。目录当前章选中行底色用 `--row-sel`（纸色混 14–18% 强调色）+ 左侧 3px 强调色条 + 强调色加粗文字 + 实底「当前」标签。深色主题下选中边框/文字用亮橙。
5. **文字 3 级**：主文字（≥7:1）、次文字（≥4.5:1）、弱文字（≥4.5:1），面板上不再使用 8 种灰褐。
6. **功能按钮不设常亮主入口**：呼出菜单 6 个功能钮统一为控件底圆钮 + 深色图标 + 面板次文字，避免某一个按钮常亮被误认为选中态；强调色只出现在开关、滑条、选中态与实底控件上。
7. 对比度验收（脚本验算）：各主题正文/纸色 ≥10:1、面板主文字 ≥8:1、面板次文字 ≥4.6:1、强调文字/面板 ≥4.6:1、控件文字/控件底 ≥8.9:1、实底前景/强调实底 ≥6.3:1。

默认羊皮纸与其它主题效果（同版式，仅换变量）：

<p align="center"><img src="images/app-11-theme-night-reader.png" width="190" alt="夜间·阅读"> <img src="images/app-12-theme-night-menu.png" width="190" alt="夜间·呼出菜单"> <img src="images/app-13-theme-night-settings.png" width="190" alt="夜间·设置面板"> <img src="images/app-14-theme-night-font.png" width="190" alt="夜间·字体与间距"></p>
<p align="center"><img src="images/app-18-theme-night-catalog.png" width="190" alt="夜间·目录"> <img src="images/app-15-theme-green-settings.png" width="190" alt="护眼·设置面板"> <img src="images/app-16-theme-paper-settings.png" width="190" alt="米黄·设置面板"> <img src="images/app-17-theme-black-settings.png" width="190" alt="省电·设置面板"></p>

### 8.2 进度与已读状态

- `books.chapter_index` + `scroll_ratio` + `chapter_ratios`（JSON：章索引 → 页/滚动比例）+ `read_chapters`（已读章集合），字段与现有书架项一致，便于 bundle 互通。
- 进入章节即记已读（`onChapterShown` 语义）；翻到末章显示「已读完 · 共 N 章」（现有书架三态：未读/在读/已读完，颜色语义沿用）。
- 目录面板（延续现有设计）：
  - 当前章：强调色 + 加粗 + 左侧竖条 + 「当前」标签；
  - 已读：弱化色 + 右侧 ✓；未读：正文主色；
  - 顶部已读进度条（已读/总数）与「只看未读」开关（保留当前章）；底部图例。
- 长按选字：`SelectionContainer` + 自定义 `TextToolbar`（复制、摘录、写笔记）；笔记锚点存 `chapter_index + paragraph_index + quote`，点击笔记跳回正文定位并高亮。

### 8.3 本地 TXT 导入

- 入口：书架右上「+」→ 从文件导入 / 接收系统分享（`ACTION_VIEW`/`ACTION_SEND` 的 `.txt`）/ 文件夹导入（SAF `OpenDocumentTree` 批量）。
- 流程：复制到 `novel-books/`（重名自动加序号）→ 后台协程解析（编码识别 → 分章 → 统计字数/章节数）→ 写入 `books`/`chapters` → 完成后通知并刷新书架；大文件（>5 MB）显示进度。
- 分章规则与 `novelParser.ts` 一致（第X章/卷/数字编号等标题模式），解析结果用同一批 TXT 夹具做一致性测试。
- 重复导入检测：同名同大小视为已存在，提示合并进度或重新导入。

---

## 9. 书源搜索、管理与在线书籍

### 9.1 书源管理（对齐 `SourceManageView.vue` + `bookSource.ts`）

- 列表：名称、分组标签、域名、状态点（可用/未检测/失效）、启用开关；LazyColumn 分页加载（1491 条流畅）。
- 分组 chips（按真实书源分组名生成，如「优质 44 / 念心 207 / 源仓库 197 / 失效 14」）+ 关键字搜索。
- 导入：粘贴 JSON、选择文件（`.json`/`.txt`）、剪贴板、分享接收；导入走 `BookSourceStore` 同款逻辑（按 `id` 去重合并、补齐默认字段、保留未知字段）。
- 新建/编辑、分组改名、启停。
- **批量处理**（底部工具栏「批量」进入，或长按列表项）：
  - 批量模式下每行左侧出现勾选框（隐藏启用开关避免误触），点击整行勾选/取消；选中行浅强调色底 + 实心勾；
  - 顶部右侧「完成」退出并清空选择；副标题显示「已选 N 项 · 共 1491 个」；
  - 底部批量栏：信息行「已选 N 项」+「全选 / 取消全选」；操作行 6 项——**启用、停用、检测所选、移动到分组（或新建分组）、导出所选、删除**（删除为警示色，需二次确认）；
  - 批量操作完成后按现有合并/失效语义更新（启用/停用改 `enabled`；删除按 `id` 批量移除；检测走并发检测并写回 `lastCheck/failStreak/deadAt`；导出为 `book-sources.json` 子集）。
- 检测：单源检测（搜关键字/取详情目录判断）、批量检测（并发、进度、可取消）；连续失败 2 次自动失效（`deadAt`），成功一次恢复；失效书源只在「失效」分组出现且不参与搜索。
- 导出：导出为 `book-sources.json`（`{ v:1, items }`），与插件/浏览器端互相导入。

### 9.2 搜索（对齐 `SourceSearchView.vue` + `searchService.ts`）

- 多源并发：仅查询启用且未失效的源；结果按书名+作者聚合，同书多源合并展示来源标签（如「八一中文 / 爱看吧 / 精华书阁」）。
- 结果项：封面、书名、作者、分类、最新章节、来源数；「+ 书架」直接加入（在线书），或点开进入详情/直接阅读。
- 在线书阅读：加入书架后抓目录（`ruleToc`），正文按章抓取并写入 `online-cache`；支持自动翻页合并（`nextContentUrl`）、目录分页（`nextTocUrl`）。
- 换源：同书换到另一书源并尽量保留当前章进度（按章节序号映射，找不到则按比例取最近章）。
- 搜索容错：单源失败不影响整体；失败计入 `failStreak`（只有「源级失败」，解析空结果不算）；可对单源「手动重试」。
- 原型里的「命中 4 个源 · 1.8s」即聚合后的状态行，实际以真实耗时与命中数为准。

### 9.3 在线缓存

- `online-cache/<sourceId>/…` 存已抓章节（正文与目录元数据），与离线缓存分开；「清理缓存」可分别清理。
- 已抓正文在断网时可直接读（与桌面端一致的缓存优先策略）。

---

## 10. 离线下载

- 入口：目录页右上「离线下载」/ 阅读菜单「缓存」/ 我的「离线下载」。
- 范围：未读章节（默认，跳过已读）、全部章节、自定义起止；显示预计章节数。
- 执行：
  - 启动**前台服务**（`foregroundServiceType="dataSync"`），常驻通知显示「飞剑问道 · 第 514 章 · 12/318」+ 进度条 + 暂停/取消按钮；Android 13+ 首次需要 `POST_NOTIFICATIONS` 运行时授权。
  - 并发 3 章（可配置），单章失败重试 2 次不退避过长；失败章节记录在任务里，完成后可「重试失败章节」。
  - 任务持久化在 `download_tasks`；进程被杀/重启后恢复未完成任务（跳过 `offline-cache` 已有文件的章节 = 断点续传）。
  - 仅 Wi-Fi：`ConnectivityManager` 监听；非 Wi-Fi 自动暂停，切回自动继续（通知栏提示原因）。
  - 全部完成发通知「《飞剑问道》已缓存 318 章」，点击回到书籍。
- 存储：`offline-cache/<bookId>/<idx>.txt` + `meta.json`（章名/字数/来源 URL）；缓存大小计入「我的 → 本地存储」；可清理某本书的离线缓存。
- 导出 TXT（可选，对齐 `exportTxt.ts`）：已下载章节合并导出 TXT（章节标题 + 正文），通过 SAF 保存或分享。

---

## 11. 数据互通：Bundle v1 兼容与 v2 规划

### 11.1 现有 bundle v1（已实现于 `packages/host/src/dataBundle.ts`）

```jsonc
{
  "app": "r-novel",
  "kind": "data-bundle",
  "formatVersion": 1,
  "exportedAt": 1793773096629,
  "source": "vscode | browser",
  "data": {
    "state": { "novelReader.settings": {}, "novelReader.shelf": [], "novelReader.notes": {}, "novelReader.history": {}, "novelReader.bookSources": {} },
    "sourcesText": "[{...书源...}]",
    "offlineCache": [{ "path": "…", "base64": "…" }],
    "onlineCache": []
  }
}
```

- 合并语义（App 导入必须一致）：书架按 `filePath`、笔记按 `id`、历史按 `kind+filePath`、书源按 `id` 去重，同键以导入端（数据包）为准；设置按字段覆盖；`novelReader.cachePath` 等本机键不导入；缓存文件按相对路径覆盖，本端独有缓存保留。
- App 导入 v1：解析 `state` → 映射到 Room（书架/笔记/历史/书源/设置）；`sourcesText` 或 `state['novelReader.bookSources']` 二选一（按现有优先级）；`offlineCache/onlineCache` 写入 App 私有目录。

### 11.2 v2 规划（App 加入后）

v2 目标：解决「换设备后本地 TXT 文件找不到」的问题，支持把书籍本体与缓存一起带走。

- 容器：`.rnbundle` **zip**；`bundle.json`（manifest）+ `novel-books/*.txt` + `offline-cache/...` + `online-cache/...`；导入端按文件头 `PK` 与扩展名识别 v1(JSON) / v2(zip)。
- 导出分两种（v1.1 修订：避免「仅记录」被现有桌面端拒读）：
  - **仅记录（默认）**：**保持 v1 JSON**（`formatVersion: 1`），只含 state/sourcesText/笔记/历史/设置，可选附 `data.appBooks` 元数据（书指纹、进度；旧端忽略未知字段）。现有插件/浏览器端**无需改动直接可读**。
  - **含书籍与缓存**：`.rnbundle` zip（`formatVersion: 2`），结构见下；桌面端需按开发手册 §8.4 做一次小改（`dataBundle.ts` 增加 zip 入口与按 bookId/指纹绑定书籍），列入阶段 M3。
- v2 `bundle.json` 在 v1 基础上新增：
  ```jsonc
  {
    "app": "r-novel", "kind": "data-bundle", "formatVersion": 2, "source": "android",
    "withBooks": true,
    "data": {
      "state": { /* 与 v1 相同，保留 novelReader.shelf 兼容字段及 novelReader.appSettings */ },
      "sourcesText": "…",
      "books": [{
        "bookId": "指纹 v1：sha1(size + '|' + fileName + '|' + sha1Hex(前 64KB))",
        "bookKey": "local:<bookId>", "title": "…", "author": "…", "fileName": "….txt",
        "fingerprint": { "size": 123, "fileName": "….txt", "sha1Head64k": "…" },
        "includeFile": true
      }],
      "offlineCache": [], "onlineCache": []
    }
  }
  ```
  包内文件：`bundle.json`、`novel-books/<fileName>.txt`（includeFile=true 的书）、`offline-cache/…`、`online-cache/…`；解压需校验路径（防 zip-slip）与体积上限。

- 导入 v2：App 解 zip 到 `imports/`，校验后按 11.3 绑定书籍，合并进 Room 与私有目录。

### 11.3 跨设备书籍绑定（本地 TXT 的路径问题）

桌面端书架 `filePath` 是 PC 路径（如 `D:\…\《飞剑问道》…txt`），App 上不存在。App 导入数据包时对每本本地书：

1. 计算 App 书库内已有 TXT 的指纹（`size + 文件名 + 前 64KB sha1`，即 `bookId`）；
2. 匹配顺序：`bookId` 相同 → 书名+作者+总章数 → 书名（去校对版/全本等后缀）相似度；
3. 匹配成功：绑定 `books.file_path`，保留导入的进度（章节索引按总章数比例校准，越界则截到末章）；
4. 匹配失败：保留一条「待导入文件」的书架占位（显示书名/作者/进度），顶部提示「1 本书需要导入 TXT 文件」，用户选文件后完成绑定；不使用桌面端绝对路径直接打开。

### 11.4 导入导出交互（Android）

- 导出：我的 → 数据导入导出 → 选择「导出数据包」（底部弹层选：仅记录 / 含书籍与缓存）→ 生成到 `exports/` → 调起 `ACTION_CREATE_DOCUMENT` 让用户选保存位置（或直接分享到微信/文件管理器等）。
- 导入：我的 → 数据导入导出 → 导入数据包（`ACTION_OPEN_DOCUMENT`，接受 `.rnbundle`/`.json`/`.zip`）→ 预览摘要（将合并 N 本书、M 个书源、K 条笔记，新增/覆盖数量）→ 确认 → 合并 → 结果页（成功/跳过/待匹配书籍）。
- 首次启动引导：我的页提示「从 VS Code 插件/浏览器版导入数据」，不强制。

### 11.5 与插件/浏览器端的互测清单（M3 验收）

1. 桌面端导出（仅记录）→ App 导入：书架数量、每本进度章节、已读章数、书源 1491 条（id 去重后数量）、笔记 4 条、历史 9 条、设置字段一致。
2. App 导出（含书籍与缓存）→ 桌面端导入：桌面端 `applyBundle` 读到 v2 字段；书本 TXT 落到桌面缓存目录 `novel-books`；进度一致。
3. 双方各自新增书源/笔记后再互导：去重合并不丢不重（幂等：连续导入两次结果不变）。
4. 同一书源 id 两边不同规则：以导入端为准（保持 v1 语义）。

---

## 12. 界面原型（10 屏）

可点击原型：`docs/prototype/app-prototype.html`（浏览器打开，顶部第一排切换 15 个页面：10 屏 + 4 个设置弹窗 + 1 个书源批量态，第二排切换 5 套阅读主题，屏内按钮可跳转）。界面参考主流阅读 App 的阅读习惯（书架 → 继续阅读卡片 → 封面网格；阅读页点中间呼出菜单；目录当前章高亮/已读打勾/只看未读；阅读设置底部面板参考起点阅读的「亮度 + 字号/字体与间距 + 主题圆点 + 快捷入口」布局，细项进居中弹窗），不含任何第三方品牌元素。配色沿用纸感阅读 + 赭红强调色。

| 书架 | 阅读 | 呼出菜单 |
|:---:|:---:|:---:|
| <img src="images/app-01-shelf.png" width="240"> | <img src="images/app-02-reader.png" width="240"> | <img src="images/app-03-reader-menu.png" width="240"> |
| **目录** | **阅读设置** | **书源搜索** |
| <img src="images/app-04-catalog.png" width="240"> | <img src="images/app-05-reader-settings.png" width="240"> | <img src="images/app-06-search.png" width="240"> |
| **书源管理** | **离线下载** | **笔记** |
| <img src="images/app-07-sources.png" width="240"> | <img src="images/app-08-download.png" width="240"> | <img src="images/app-09-notes.png" width="240"> |

<p align="center"><img src="images/app-07b-sources-batch.png" width="240" alt="书源管理批量态"><br><sub>书源管理批量态（底部「批量」进入）：勾选 + 全选 + 启用 / 停用 / 检测 / 分组 / 导出 / 删除</sub></p>
<p align="center"><img src="images/app-05b-font-spacing.png" width="240" alt="字体与间距二级面板"><br><sub>二级面板「字体与间距」（一级向下收起后自底部弹出）：两列滑条（页边距/行距/段间距/字距）+ 字体卡片（宋体/黑体/楷体/系统默认）</sub></p>
<p align="center"><img src="images/app-05c-pager.png" width="200" alt="翻页方式二级面板"> <img src="images/app-05d-display.png" width="200" alt="显示设置二级面板"> <img src="images/app-05e-more.png" width="200" alt="更多设置二级面板"><br><sub>三个二级面板「翻页方式」「显示设置」「更多设置」（一级面板第 4 行入口触发；左上角 ∨ 收起回一级）</sub></p>
<p align="center"><img src="images/app-10-profile.png" width="240" alt="我的"><br><sub>我的 / 数据导入导出</sub></p>

各屏要点：

1. **书架（app-01）**：顶部标题 + 搜索/更多；「继续阅读」卡片（封面、读到第 513/761 章、58% 进度条）；筛选 chips（全部/在读/未读/已读完）；3 列封面网格（在读进度条与角标、已读完 ✓、未读无标记）；底部 3 tab（书架/书源/我的）。
2. **阅读（app-02）**：沉浸式纸感正文；顶部章节栏 44px（返回 + 章节名小字，与大标题留 16px 间距）；正文区底部留 16px 内边距，底部状态栏独立成行不压正文；底部进度条 + 「第 513 章 · 本章 2,843 字 · 58%」；点击正文呼出菜单。字体/字号/行距由设置控制。
3. **呼出菜单（app-03）**：顶部书名栏（返回、书名/作者、换源胶囊，与底部面板同色、比正文深一档形成分界）；底部暖黄纸感主题面板（默认羊皮纸主题，配色跟随阅读主题，无蒙层、无阴影、直角硬边，点正文区域收起；顶栏自上滑入、面板自下滑入，收起反向滑出；浮层覆盖在阅读页之上，底层正文排版与阅读页一致、不重排不挤压）：第 1 行章节进度（第 513 章 / 共 761 章）；第 2 行「‹ 上一章 — 胶囊滑轨 + 白色圆点 — 下一章 ›」（进度与上下章同一行）；最后一排 6 个圆形功能按钮（目录 / 设置 / 笔记 / 缓存 / 换源 / 夜间·日间；6 个按钮统一样式、无高亮主入口；点「设置」进入起点式阅读设置面板；点「夜间/日间」在 夜间 ↔ 默认日间主题（羊皮纸）间切换）。
4. **目录（app-04）**：整页跟随阅读主题（纸色底、面板色进度卡、控件底开关与排序胶囊、选中行 `--row-sel` + 强调色左条与「当前」标签、图例圆点同主题变量）；书名 + 共 761 章；已读 443/761 进度条；「只看未读」开关与正序/倒序；章节列表三态（已读次级色+✓、当前章强调色加粗+「当前」标签、未读正文色）；底部图例；右上进入离线下载。进入自右滑入、离开向右滑出（页面栈式，露出下层呼出菜单或阅读页）。
5. **阅读设置一级面板（app-05，起点式底部面板）**：占屏约 1/3 的暖黄纸感面板（默认羊皮纸主题，自底部滑入、收起下滑出），上方正文保持清晰（与阅读页同排版）；第 1 行亮度（小太阳—滑条—大太阳胶囊 + 随系统/护眼开关）；第 2 行字号（`− 19 +` 胶囊 + 「字体与间距 ›」入口）；第 3 行主题圆点（羊皮纸/米黄/夜间/省电/护眼，默认选中羊皮纸，点击切换 5 套主题并实时生效，选中环 + 强调色勾）；第 4 行快捷入口（翻页方式 / 显示设置 / 更多设置）。
6. **二级面板（app-05b ~ app-05e）**：点一级面板入口后，一级向下收起、二级自底部向上弹出（底部面板样式，同色系偏深、无蒙层、无阴影、直角硬边，正文保持可见）；左上角「∨」或点面板外区域 → 二级向下收起、一级自底部向上弹出；改动即时生效，无完成按钮。**字体与间距（05b）**：两列滑条（页边距 / 行距 / 段间距 / 字距）+ 字体卡片 2×2（宋体/黑体/楷体/系统默认；选中态为透明底 + 2px 强调色边框 + 强调色加粗文字/勾，无白底）；**翻页方式（05c）**：仿真/覆盖/平移/滚动/无 5 个图标卡 + 说明；**显示设置（05d）**：显示章节标题、显示状态栏、跟随系统自动夜间、保持屏幕常亮；**更多设置（05e）**：音量键翻页、点击左右区域翻页 + 点击区域三段示意（默认高亮中间「呼出菜单」）。
7. **书源搜索（app-06）**：搜索框 + 「管理」入口；状态行「已启用 1386 个源 · 命中 4 个源 · 1.8s」；聚合结果卡（封面、书名、作者/分类、最新章节、来源标签、+书架/已加入）；同书多源合并（「3 个源」角标）。
8. **书源管理（app-07）**：数量统计（1491 个 · 已启用 1386 · 失效 14）；搜索框；分组 chips（全部/优质/念心/源仓库/失效）；列表项（名称、分组标签、域名、状态点与检测文案、启用开关，失效源显示「连续失败 2 次，已自动停用」）；底部工具栏（导入 / 新建 / 检测全部 / **批量**）。
   **批量态（app-07b）**：顶部右侧「完成」、副标题「已选 3 项 · 共 1491 个」；每行左侧勾选框（已选 3 项高亮）、开关隐藏；底部批量栏「已选 3 项 / 全选」+ 启用 / 停用 / 检测 / 分组 / 导出 / 删除六个操作（删除为警示色）。
9. **离线下载（app-08）**：已缓存 12/761 章与占用；下载范围（未读 318/全部 761/自定义）；「开始下载（318 章）」主按钮；下载队列任务卡（进度、速度、剩余时间、暂停/取消）；后台下载通知提示；仅 Wi-Fi 开关。
10. **笔记（app-09）**：筛选 chips（全部/按书）；笔记卡（书与章节标签、原文摘录引用块、想法、时间、跳转正文）；底部提示「阅读时长按选字，可摘录原文并写想法」。
11. **我的（app-10）**：头像/本地读者 + 「离线优先 · 数据只保存在这台设备」；统计（书架 10 / 已读章节 443 / 笔记 4 / 书源 1491）；本地存储卡（1.20 GB 分段条、书库/缓存/其他、清理缓存与存储位置）；**数据导入导出卡**（与插件/网页版互通、导出数据包 / 导入数据包、支持仅记录与含书籍缓存、兼容 v1/v2）；列表（书源管理、离线下载、阅读历史）。

---

## 13. 权限与合规

| 权限 / 配置 | 用途 | 说明 |
|---|---|---|
| `INTERNET` | 书源搜索/抓取、在线封面 | 必需 |
| `ACCESS_NETWORK_STATE` | 仅 Wi-Fi 下载判断 | 必需 |
| `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_DATA_SYNC` | 离线下载前台服务 | Android 14+ 需声明类型并在通知中说明 |
| `POST_NOTIFICATIONS` | 下载进度/完成通知 | Android 13+ 运行时申请，拒绝则仅应用内显示进度 |
| `WAKE_LOCK`（可选） | 长下载期间保持 CPU | 短时 wakelock，随服务结束释放 |
| 存储权限 | **不需要** | 全部走 SAF / 系统分享，不申请 `READ/WRITE_EXTERNAL_STORAGE` |
| cleartext HTTP | 兼容 `http://` 书源（554/1491） | 通过 `networkSecurityConfig` 允许明文；提示用户风险 |

合规：

- 不内置任何书源、不内置书城/榜单/内容分发；书源由用户自行导入，仅用于个人阅读。
- 不提供绕过付费、DRM、登录墙的能力；不做账号与内容上传。
- 无第三方统计/广告 SDK；无账号体系；所有数据保存在设备本地；卸载即清除（导出数据包除外）。
- 隐私政策与用户协议在设置/关于里提供静态页面（上架需要）。

---

## 14. 性能、质量与测试验收

### 14.1 性能目标（中端机，如骁龙 7 系 / 天玑 8000 级）

| 指标 | 目标 |
|---|---|
| 冷启动到书架可交互 | ≤ 1.2 s |
| 打开书籍（本地 TXT，已解析）到首屏正文 | ≤ 300 ms |
| 章节翻页（分页模式） | ≤ 16 ms/页，无掉帧 |
| 目录滚动（761 行） | 稳定 60 fps（LazyColumn + 固定行高） |
| 书源列表（1491 条）滚动/筛选 | 无卡顿；搜索筛选 ≤ 100 ms |
| 搜索（30 个源并发，超时 10 s） | 首个结果 ≤ 2 s；整体 ≤ 12 s（可取消） |
| 离线下载 | 3 并发；100 章 1 MB 级正文 ≤ 3 分钟（视站点）；失败可重试 |
| 安装包（release，R8） | ≤ 12 MB（不含书源与数据） |

### 14.2 测试层级

1. **JVM 单测（`novel-core`）**
   - 规则一致性夹具全量通过（与 TS 端同一目录、同一断言）；
   - 差分测试：真实书源静态 HTML 快照在 TS 引擎与 Kotlin 引擎上输出一致；
   - 编码识别、分章解析、URL 拼接、bundle v1/v2 编解码与合并幂等、进度映射。
2. **Android 仪器测试**：Room 迁移与 DAO、DataStore、SAF 导入导出、下载任务恢复。
3. **端到端手动用例（M3 验收，用真实数据）**
   - 导入 1491 个书源 → 搜索「飞剑问道」→ 命中源数量与桌面端一致 ± 差异清单；
   - 加入书架 → 抓目录 → 阅读 3 章 → 进度保存 → 杀进程重启后恢复；
   - 未读 318 章离线下载 → 断网阅读 → 通知栏控制；
   - 导入桌面端 v1 数据包（书架 10 本、笔记 4 条、历史 9 条、书源 1491 条）→ 数量与进度核对；
   - 导出 v2（含书籍）→ 桌面端导入 → 桌面端书架、进度、书源、笔记一致；
   - 笔记摘录 → 导出 → 桌面端可见 → 再导出回 App 无重复。
4. **回归**：每次引擎改动跑夹具；每次发版跑端到端清单。

---

## 15. 分阶段实施计划

| 阶段 | 内容 | 验收标准 |
|---|---|---|
| **M0 骨架与规则内核** | Gradle 工程（`:app` / `:novel-core` / `:novel-data`）；书源模型与 raw 透传；`rules` 引擎（evalRule/css/html/jsonPath/url/模板/正则）；QuickJS 沙箱 + polyfill；`fixtures/rule-conformance` 建立与 TS 端接入；OKHttp 源 HTTP 与编码 | 夹具在 TS 与 Kotlin 两端全绿；20–30 个真实书源快照差分一致率 ≥ 98%（差异有清单）；`@js` 书源样本可执行 |
| **M1 本地阅读闭环** | TXT 导入（SAF/分享）、编码识别、分章落库；书架（继续阅读/筛选/三态）；阅读器（分页/滚动、主题/字号/行距/边距）；目录三态与只看未读；进度/已读保存；阅读设置 | 10 本真实书架 TXT 导入并阅读，进度与桌面端一致；章节数与 `novelParser` 一致；阅读设置生效 |
| **M2 在线书源** | 书源管理（列表/分组/搜索/导入导出/启停/删除/检测/失效自动停用）；搜索聚合与结果页；在线详情/目录/正文；加入书架；换源；在线缓存 | 导入 1491 个真实书源；搜索命中与桌面端同源对比；连续失败自动失效；「暂不支持」源标记正确 |
| **M3 离线下载与数据互通** | 前台服务下载 + 通知 + 任务恢复；仅 Wi-Fi；离线阅读；导出 TXT；bundle v1 导入/导出 + v2（zip、bookId、含书籍）；桌面端 `dataBundle.ts` 兼容 v2 读取（配套小改） | 第 11.5 节互测清单全部通过；导入/导出幂等；进度映射正确 |
| **M4 打磨与发布** | 笔记（长按摘录/想法/跳转定位）；历史；书签；我的（存储统计/清理/导入导出结果页）；性能优化；无障碍（字号/对比度/朗读不做）；隐私政策；release 签名与 R8；侧载 APK/上架准备 | 性能目标达标；端到端回归通过；可安装 release 包 |
| **M5 可选增强** | 仿真翻页动画、书架分组与自定义封面、自定义点击区、导出 TXT 样式、选做公共目录（SAF 目录授权） | 按反馈排序 |

估算：M0 是关键路径（规则引擎对齐），其余阶段依赖 M0/M1；建议 M0 与 M1 的界面骨架并行推进。

---

## 16. 风险与开放问题

| 风险 | 影响 | 应对 |
|---|---|---|
| Kotlin 规则引擎与 TS 行为差异 | 部分书源在 App 上失效或结果不同 | 一致性夹具 + 真实书源快照差分 + 「暂不支持」显式标记；引擎代码按 TS 文件一一对应便于比对 |
| `@js` 兼容性（QuickJS 与 Rhino/Node 语义差异、老式 JS 写法） | 约 51% 书源受影响 | polyfill 与 `sandbox.ts` 保持同源；执行超时/内存上限；差分样本覆盖含 JS 的 10–20 个真实书源 |
| 书源站点网络环境差异（UA、Cookie、TLS、反爬） | 搜索/正文失败率 | 网络参数与桌面端 `sourceHttp.ts` 对齐；允许用户自定义 UA；不引入绕过验证码的能力 |
| 书源格式后续扩展需要双端同步 | 维护成本 | 变更矩阵 + 夹具门禁 + `raw_json` 透传 + 能力位；长期可评估 KMP/Rust 单内核（第 4.4 节） |
| bundle v2 需要桌面端一次小改 | 旧端无法直接读 v2 | 「仅记录」默认导出 v1（旧端直接可读）；仅「含书籍与缓存」才用 v2；桌面端 v2 读取改动列入 M3 |
| 本地 TXT 跨设备绑定失败 | 导入后书找不到 | 指纹/书名作者匹配 + 待匹配占位 + 引导选文件 |
| 版权与合规 | 上架/分发风险 | 不内置书源与内容；仅本地离线阅读工具定位；隐私政策；应用商店如限制则侧载分发 |
| 包体与启动（Compose + QuickJS） | 首版偏大 | R8、资源压缩、按需加载 QuickJS；保留基线配置（baseline profiles） |

### 原待确认问题（已在开发手册 §0.3 定稿）

1. 包名与最低系统版本 → `com.rnovel.reader`，minSdk 26、targetSdk 35。
2. 应用内接收系统分享 → 做：`ACTION_SEND/SEND_MULTIPLE/VIEW` 的 `text/plain`（.txt）；`.rnbundle` 导入走应用内 SAF 选择文件。
3. 书源检测并发与超时 → 并发 6（与搜索一致）、单源超时 12s、关键词「我的」（对齐桌面端检测）。
4. 导出默认 → 「仅记录」v1 JSON 为默认；「含书籍与缓存」v2 zip 为可选。

---

## 附录 A：相关文件索引

| 内容 | 路径 |
|---|---|
| 可点击原型 | `docs/prototype/app-prototype.html` |
| 原型界面图（23 张，780×1688，2x） | `docs/images/app-01-shelf.png` … `app-10-profile.png`、`app-05b-font-spacing.png`、`app-05c-pager.png`、`app-05d-display.png`、`app-05e-more.png`、`app-07b-sources-batch.png`、主题图 `app-11-theme-night-reader.png` ~ `app-18-theme-night-catalog.png`（夜间 5 张：阅读/菜单/设置/字体与间距/目录 + 护眼/米黄/省电各 1 张；默认态为羊皮纸） |
| 规则一致性夹具（规划） | `fixtures/rule-conformance/` |
| 现有书源模型 | `packages/core/src/bookSource.ts` |
| 现有规则引擎 | `packages/core/src/rules/` |
| 现有在线抓取 | `packages/core/src/online/` |
| 现有 JS 沙箱契约 | `packages/core/src/rules/sandbox.ts`、`packages/host/src/rules/jsSandbox.ts` |
| 现有数据包 | `packages/host/src/dataBundle.ts` |
| 现有测试 | `apps/vscode/scripts/test-rules-*.js`、`test-js-sandbox.js`、`test-source-*.js` 等 |
