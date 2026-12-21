# r-novel Android App 实施计划与设计评审

> 评审对象：`docs/app-migration-design.md`（v1.0，2026-12-16）
> 评审日期：2026-12-16 ｜ 状态：待确认（本文档不含开发动作，无代码改动）
> 结论：方案 A 方向成立、可以按此推进；但进入 M0 前有 5 项阻断项必须先修订设计，10 项重要项须在对应阶段前落定。

---

## 0. 结论摘要

**总体判断**：纯原生 Kotlin + Compose 的选型、双引擎（TS + Kotlin）+ 一致性夹具的工程手段、数据包离线互通的边界，这几条主干是成立的。文档数据质量高：抽查的 20 余处文件、常量、行数、字段与现有代码基本一致（见 §1）。

**必须先解决的问题**：

| 级别 | 数量 | 代表问题 |
|---|---|---|
| 阻断（改设计才能开工） | 5 | jsoup 不是 legado 规则语法的"超集"；主题/字体/设置 ID 无跨端映射；笔记/历史的 bookPath 跨端未定义重写；关键数据不可复现；QuickJS 选型与 16KB 页对齐未验证 |
| 重要（对应阶段前落定） | 10 | 搜索并发/耗时指标自相矛盾；前台服务超时未兜底；targetSdk 可能过期；包体/字体预算冲突；仿真翻页"又砍又在面板里"；v1 导入无指纹可匹配等 |
| 建议（可顺手改进） | 6 | 差分验收口径；书签没有 bundle 字段；字段归属表；上架预期定调等 |

**工作量**：M0–M4 合计约 **145–180 人日**。2 人并行约 **19–22 周**；1 人约 **32–36 周**。M5 可选增强另计。明细见 §4。

---

## 1. 评审依据：文档声明 vs 代码事实

逐项打开代码核对过，下表只列对结论有影响的关键项：

| 文档声明 | 代码事实 | 判定 |
|---|---|---|
| `bookSource.ts` 678 行、`FAIL_THRESHOLD=2`、`isDead` 以 `deadAt>0` 为唯一事实源 | 完全一致（`bookSource.ts:13-17`） | ✅ |
| `evalRule.ts` 384 行，`RuleErrorKind = unsupported/syntax/empty/network/js`，不支持 XPath | 完全一致（`evalRule.ts:19`） | ✅ |
| `sandbox.ts` 226 行，`UNSUPPORTED` 清单与 `java.*` 契约 | 一致，另有 `base64DecodeToByteArray` 单独抛出 | ✅ |
| `packages/core/src/online/*` 共约 1006 行 | 实测 327+137+325+133+84 = 1006 | ✅ |
| 数据包 v1 合并键（书架 filePath / 笔记 id / 历史 kind+filePath / 书源 id） | 一致（`dataBundle.ts:299-343`） | ✅ |
| "仅记录"仍写 `formatVersion: 2`，桌面端要小改才能读 | 桌面端 `parseBundle` 对 `formatVersion !== 1` **直接抛错**（`dataBundle.ts:203`） | ⚠️ 影响 §2 B4 |
| 搜索"Semaphore(16~24)"、"30 个源并发，整体 ≤12s" | 现状：`CONCURRENCY = 6`、单源 10s、`MAX_TOTAL = 1000`、全量启用源轮询、`onBatch` 流式回传、`SearchControl` 支持暂停/取消（`searchService.ts:122-125, 296`） | ⚠️ 影响 §2 A3 |
| 主题 5 套、默认羊皮纸、默认宋体 | 桌面端现为 **7 套预设**（white/beige/xuan/sepia/green/blue/dark）+ 3 类动态主题（province/term/festival）；**6 种字体**（system/songti/heiti/kaiti/fangsong/yahei）；默认 `theme=sepia`、`fontFamily=heiti`（黑体） | ⚠️ 影响 §2 B1 |
| 笔记字段、`bookPath` 为分组键 | `NoteItem.bookPath` 是"实际读取路径"且为笔记分组键（`notes.ts:13-31`） | ⚠️ 影响 §2 B2 |
| 原型 15 个页面（10 屏 + 4 二级面板 + 1 批量态）、23 张图 | 一致（`docs/prototype/app-prototype.html` 的 `data-go` 共 15 项） | ✅ |
| "CI 门禁：夹具两端通过才允许合并" | 仓库**没有任何 CI 配置**（无 `.github`/`.gitee` workflows），只有 `npm test` 本地脚本 | ⚠️ 影响 §2 C2 |
| 1491 个书源、758 个含 JS 等统计 | 来源是开发机 `C:/ProgramData/r-novel/book-sources.json`，**本机不存在该文件，仓库也未收录** | ⚠️ 影响 §2 C1 |

---

## 2. 问题清单

### 2.1 总表

| 编号 | 级别 | 位置（原文档） | 问题 | 处理建议 | 归属 |
|---|---|---|---|---|---|
| A1 | 🔴 阻断 | 2.3 / 7.3 / 16 | QuickJS 选型未做可用性验证；无 JS 源基线成功率；未考虑 16KB 页对齐与库维护状态 | M0 前做 spike，定验收标准 | P0 |
| A2 | 🔴 阻断 | 7.2 | "jsoup 选择器是 css.ts 超集"**不成立**：legado 语法（`class.x@tag.a`、`.N`、`:contains`、`@text` 后缀）jsoup 不认 | 改为"jsoup 作底层 DOM+标准 CSS，翻译层必须自写" | M0 |
| B1 | 🔴 阻断 | 6.1 / 6.3 / 8.1 / 8.1.2 | 主题、字体、设置 ID 与桌面端集合不一致且无映射表（7+3 vs 5；6 vs 4；默认字体黑体 vs 宋体；id 命名分叉） | 增补双向映射表 + "未知键原样保留回写"规则 | P0 + M3 |
| B2 | 🔴 阻断 | 11.1 / 11.3 | 笔记 `bookPath`、历史 `ref` 跨端未定义重写规则，互导后分组/去重失效 | 定义稳定 `bookId` 与重写规则 | M3 前 |
| C1 | 🔴 阻断 | 3 / 4.3 / 14.2 | 核心统计与验收语料依赖开发机绝对路径，仓库不可复现；差分快照含版权正文且未入库 | 固化统计脚本 + 脱敏夹具样本入库 | P0 |
| A3 | 🟠 重要 | 7.4 / 9.2 / 14.1 | 搜索范围、并发、耗时指标三处互相矛盾（现状 6 并发/全量源 vs 文档 16~24 并发/30 源/≤12s）；漏掉流式增量、暂停/取消对齐 | 重定搜索策略与指标 | M2 前 |
| A4 | 🟠 重要 | 10 | 未考虑 Android 15+ `dataSync` 前台服务 6 小时/24h 时限与 `onTimeout` 兜底 | 加超时保存与恢复策略 | M3 前 |
| A5 | 🟠 重要 | 2.3 | targetSdk 35 在发布窗口可能已过时（Play 2026-08 起要求 36）；native 库 16KB 页对齐未列约束 | targetSdk 定 36；16KB 纳入 M0 spike | P0 |
| A6 | 🟠 重要 | 2.1 / 8.1 / 14.1 | 包体 ≤12MB 与"宋体/黑体/楷体"字体需求冲突（安卓无内置宋体/楷体，需打包字库 3–10MB/款） | D5 二选一：系统字体映射，或放宽包体并单独分包字体 | P0 |
| A8 | 🟠 重要 | 8.1 vs 8.1.1 | 仿真翻页"首版不做"与设置面板里已有 5 选 1 的"仿真"选项矛盾；"翻页模式/滚动模式"与"翻页方式含滚动"口径重复 | 首版面板移除仿真；统一枚举 | M1 |
| B3 | 🟠 重要 | 11.3 | v1 数据包没有指纹字段，写"bookId 相同→…"的匹配顺序会让实现者误以为 v1 也能指纹匹配 | 注明 v1 仅按书名+作者+总章数 | M3 |
| B4 | 🟠 重要 | 11.2 | "仅记录也写 v2"迫使桌面端改代码或加"v1 兼容开关"，徒增成本 | 改为：仅记录→v1；含书籍→v2 zip（桌面端改动变可选） | P0 决策 |
| A7 | 🟠 重要 | 8.1.1 | 亮度面板的"随系统/护眼"语义未定义实现路径（安卓无通用护眼色温 API） | 写清实现定义（窗口亮度 / 应用内暖色叠层） | M1 |
| C2 | 🟠 重要 | 4.3 / 14.2 | 文档多处要求"CI 门禁"，但仓库无 CI | 先落本地双命令门禁，再决定是否接 CI | P0 |
| C4 | 🟠 重要 | 14.1 | 部分性能指标口径混淆或不现实（"章节翻页 ≤16ms/页"混淆分页耗时与帧耗时；冷启 1.2s 对 Compose+Room 偏紧） | 按"帧/分页耗时"拆开重写 | M1/M4 |
| B5 | 🟡 建议 | 6.1 | 桌面专属字段（`province/term/festival`、`shortcut*`、`sideNavMode` 等）与 App 专属字段混列在"对齐字段"，且未约定导出时保留未知键 | 增字段归属表（见附录 A）+ 往返无损规则 | M3 |
| C3 | 🟡 建议 | 15 (M0) | "差分一致率 ≥98%"按什么粒度算没定义 | 按"槽位完全一致率 + 关键字段 100%"双口径 | M0 |
| C6 | 🟡 建议 | 6.1 / 15 (M4) | 书签是新功能，但 bundle v1/v2 均无字段，导出即丢 | 书签列入 M5 并随 v2 字段扩展 | M4/M5 |
| D1 | 🟡 建议 | 13 / 15 (M4) | 上架预期含糊（一边写"上架需要"，一边写"如限制则侧载"） | 明确定调：侧载分发为主、不排期上架 | P0 |
| D2 | 🟡 建议 | 8.1.1 / 12 | 原型主题圆点顺序、面板文字与正文描述有多处小出入（如 5 项圆点排序） | 以原型为准，文档文字回填 | M1 |
| C5 | 🟡 建议 | 8.3 / 15 (M1) | "10 本真实书架 TXT"未定义语料来源与覆盖的编码/标题变体 | 复用 `test-parser.js`/`test-encoding.js` 用例转夹具 | M1 |

### 2.2 阻断项详细说明

#### A2 · "jsoup 选择器是超集"不成立（文档 7.2）

现有 `packages/core/src/rules/css.ts`（426 行）实现的不是标准 CSS，而是 **legado 方言**：

- 选择器链用 `@` 连缀：`class.book@tag.a@text`（`css.ts` 的 `normalizeLegadoGroup` 负责把 `class.a@tag.b` 转成 `.a b`）；
- 结果集伪类 `:eq/:gt/:lt/:first/:last` 与 `.N`/`.-N` 序号（jsoup 的 `Selector` 不支持）；
- 取值后缀 `text/ownText/html/href/src/attr=` 挂在链尾，且规则可带前缀 `@css:`/`@json:`；
- `:contains(text)`、`:not(simple)`、`[attr~=v]`、`[attr|=v]` 等。

jsoup 的 `Selector` 只认标准 CSS 子集，`class.book@tag.a` 直接交给 `select()` 会抛选择器语法异常。**必须**在 Kotlin 侧自己写两层：① legado 规则 → 标准 CSS 片段 + 结果集过滤的翻译层（对照 `css.ts` 逐条移植）；② 取值后缀提取层。文档按"超集"描述，会让实现者低估工作量、跳过夹具覆盖。

**建议**：7.2 改为"jsoup 作为底层 DOM + 标准 CSS 引擎，legado 选择器语法由 `LegadoSelector.kt` 翻译层实现（对照 `css.ts` 426 行逐条移植）"。同时补充已知差异点清单：jsoup 会自动补全 `<tbody>`/`<html><body>`、解码实体、统一标签名大小写、修改不规范嵌套——这些与自实现 `html.ts`（273 行）的宽松解析行为不同，差分测试里要单独列一节。

#### A1 · QuickJS 选型缺少可用性验证与基线

- 文档写的 `app.cash.quickjs` 已长期未更新，社区 AAR 对 ABI、NDK、16KB page size 的支持参差不齐。Android 15（API 35）起设备支持 16KB 页大小，Google Play 自 2025-11 起要求 targetSdk 35+ 的应用原生库按 16KB 对齐；未对齐的 `.so` 在部分新设备上无法安装/启动。
- 文档只证明了"758 个源含 JS，必须内嵌 JS 运行时"，但**没有给出这些 JS 在现有 TS 沙箱上的成功率基线**。如果现有实现本身就只跑通其中 60%，那么"对齐 `sandbox.ts`"的目标上限也就是 60%。没有基线，M0 的"可执行"验收就是空话。
- 备选：Rhino（legado 本身用它跑书源 JS，对老式写法兼容最好，但慢、体积大）；QuickJS-ng 自行交叉编译（可控但要维护 NDK 构建链）；GraalJS 太重不采用。

**建议**：M0 第一件事做 3 天 spike，对候选运行时按硬指标打分：`API 26–36 真机可加载`、`16KB page 对齐`、`可设 5s 指令超时与内存上限`、`JS 语法覆盖 ES2020`、`包体积 ≤1.5MB/ABI`。同时写一个统计脚本把 `book-sources.json` 的 JS 源分类（纯表达式 / 需 `java.*` / 需 Rhino 特有 API / 需 WebView），把"JS 可用率 ≥ 现有 TS 实现"写进 M0 验收。

#### B1 · 主题/字体/设置 ID 跨端映射缺失

| 维度 | 桌面端（代码） | App 文档 | 冲突 |
|---|---|---|---|
| 预设主题 | 7 套：`white` 纯净白 / `beige` 米白 / `xuan` 宣纸 / `sepia` 羊皮纸 / `green` 护眼绿 / `blue` 浅蓝 / `dark` 黑夜 | 5 套：羊皮纸 / 米黄 / 护眼 / 夜间 / 省电 | App 原型 id 是 `parchment/paper/green/night/black`，与桌面 id 完全不同；桌面独有的 white/xuan/blue 进 App 后无对应 |
| 动态主题 | `theme=province｜term｜festival`（地域/节气/节日） | 无 | 导入后 `theme` 值非法 → 需回退规则 |
| 字体 | 6 种：`system/songti/heiti/kaiti/fangsong/yahei` | 4 种：宋体/黑体/楷体/系统默认 | `fangsong/yahei` 无映射 |
| 默认字体 | `heiti`（黑体）（`settings.ts:305`） | 衬线宋体（8.1） | 互通后同一本书两端默认观感不一致 |
| 其他 | `province/term/festival/shortcut*/sideNavMode/widthRatio/contentWidth/uiFontSize/fab*/restoreOnStartup` | 6.1 全部列为"对齐字段" | App 无对应语义，直接"JSON 直接映射"会覆盖为默认值或写回垃圾值 |

**建议**：
1. App 内部主题 id **沿用桌面 id**：`sepia/beige/green/dark` + 新增 `black`；原型的 `parchment/paper/green/night/black` 仅作原型变量名。
2. 加"未知值回退"规则：导入遇到 `theme` 为 `white/xuan/blue/province/term/festival` → 回退 `sepia`，导入摘要中提示"N 项桌面主题已回退为羊皮纸"。
3. 字体：未打包字库时（见 A6 / D5）`fangsong/yahei` → 映射 `serif/sans-serif` 并在 UI 标注"由系统字体近似"；导出时保留原 id 还是写映射值需二选一并写进 11 节。
4. **往返无损规则**：App 导入设置时保存完整原始 JSON（含桌面专属键），导出时以原始 JSON 为底、只覆盖 App 实际支持的字段。否则"桌面导出→App 导入→App 导出→桌面导入"这一圈会把桌面专属设置清零。
5. 默认字体统一：要么 App 默认宋体且桌面默认也改宋体（影响现有用户），要么 App 默认跟桌面 `heiti`。推荐后者（不动桌面）。

#### B2 · 笔记/历史的路径身份跨端未定义

`NoteItem.bookPath` 是笔记的分组键（"实际读取路径"）；`history` 的合并键是 `kind+filePath`（`history.ts:21-37`、`dataBundle.ts:330-341`）。App 上：
- `bookPath` 若写 App 私有路径 `/data/user/0/…/novel-books/xxx.txt`，导出到桌面端后桌面找不到这个文件，笔记会挂到"未知书籍"分组；再导回来也匹配不上。
- 历史同理：App 的 `filePath` 与桌面 `D:\…\xxx.txt` 不同，合并键不同 → 同一本书出现两条历史。

**建议**：引入稳定标识 `bookId`（§11.3 定义的指纹，如 `sha1(size + 文件名 + 前64KB)` 的短哈希）：
- App 书架主键用 `bookId`；`notes.bookPath` / `history.ref` 对本地书写 `local://<bookId>`（或相对路径 `novel-books/<filename>`），对在线书写 `online://<sourceId>/<hash>`（沿用现有约定）。
- Bundle 导入导出时按同一套绑定规则双向重写 `bookPath`/`ref`：进入端用本端路径，导出端写出可移植标识 + `title/author/totalChapters` 辅助字段。
- 合并键升级：历史优先 `bookId`，笔记沿用 `id`（uuid 不冲突）。

#### C1 · 关键数据不可复现

`1491 个书源 / 758 个含 JS / 554 个 http` 支撑了"必须内嵌 JS 运行时""必须允许 cleartext"两个选型结论，以及 M0/M2 的验收基线（"导入 1491 个真实书源"）。但 `C:/ProgramData/r-novel/book-sources.json` 是开发机绝对路径，本机（本次评审环境）不存在该文件，仓库也没收录，其他人和未来的 CI 无法复现，也无法确认这些数字。

**建议**（P0 前置任务）：
1. 写统计脚本 `tools/scripts/source-stats.mjs`：输出 `{total, withJs, withJsLib, withSearchUrlJs, withTemplate, withRegex, httpCount, xpathCount, jsBaseline:{ok,unsupported,fail}}`，结果落盘 `fixtures/source-stats.json` 入库，文档数字改引用该文件。
2. 从书源库挑选并固化 **60–80 条代表性样本**（覆盖：纯 CSS、legado 连缀、`##正则##`、`{{}}`、`@json:`、`@js:` 简单/复杂、`jsLib`、`searchUrl` 含 JS、XPath 不支持样本），脱敏后入 `fixtures/sources/sample-sources.json`，作为两端引擎的共同输入。
3. 差分快照 20–30 个：**只保留单页规则所需的最小 HTML 片段**（章节正文改为占位文本，避免版权与体积），单文件 ≤200KB，入 `fixtures/sources/snapshots/`；不要全站正文。

---

### 2.3 重要项要点说明

- **A3 搜索策略**：现状是"所有启用且未失效的源全量轮询、6 并发、单源 10s、结果流式 `onBatch`、可暂停/取消/单源重试、聚合上限 1000 条"。文档 7.4 写 16~24 并发、14.1 写"30 个源并发…整体 ≤12s"，与"1386 个启用源"的现实不符（1386/6×10s 最坏 38 分钟）。建议：① App 沿用流式增量 + 可取消 + 暂停/继续（对齐 `SearchControl`）；② 给出分层策略：默认先搜"优质/常用分组"或前 N 个源（N 可配，建议 30–50）并在状态行显示"已搜 x/y 源"，提供"全量搜索"入口；③ 指标改为"首批结果 ≤2s、可随时取消、单源 ≤10s、30 个源 ≤12s"，不再承诺"全量 ≤12s"。
- **A4 前台服务**：Android 15 起 `dataSync` 类型 FGS 24 小时内累计运行上限 6 小时，超时触发 `Service.onTimeout`，不处理会被系统强停（ANR 风险）。任务表已有 `status/done/failed_json`，补 `finally` 落盘 + 通知"已暂停，点此继续" + 恢复时从 `offline-cache` 续传即可。同时在文档 10 节写明：`POST_NOTIFICATIONS` 被拒时用户只能回 App 内看进度（通知渠道创建失败不阻塞服务）。
- **A6 字体/包体**：Android 设备通常只有 Noto Sans CJK / Noto Serif CJK（厂商差异大），"宋体/楷体"效果靠系统字体拿不到；若打包字体子集（常用 3500 字 + 标点，woff2/ttf 约 1.5–3MB/款），Compose + Material3 + OkHttp + jsoup + Room + kotlinx + QuickJS 双 ABI 的基础包体（实测通常 12–16MB）再加 3–9MB 就明显超出 12MB。建议 D5 二选一，且包体目标改为按 ABI 拆分后单包 ≤20MB，或保留 ≤12MB 目标但只用系统字体（`serif/sans-serif/cursive`）并在 UI 上直接标"系统字体"而非宋体/楷体。
- **A8 翻页方式**：8.1 写"仿真翻页列为 M5 可选，首版先不做"，8.1.1 与原型 05c 的翻页方式面板却是 5 张卡（仿真/覆盖/平移/滚动/无）。首版面板改为 4 项（覆盖/平移/滚动/无），M5 加仿真。另外把"滚动"统一归到"阅读方式"枚举（翻页 / 滚动），不再一边叫"两种阅读模式"一边叫"翻页方式含滚动"。
- **A7 亮度语义**：`随系统` = 窗口亮度跟随系统设置（`screenBrightness = BRIGHTNESS_OVERRIDE_NONE`）；`护眼` = App 内叠暖色滤镜层（无系统 API，仅本应用窗口生效，退出阅读页恢复），并注明"不改变系统色温"。这些写进 8.1.1，避免实现时再猜。
- **B3 v1 匹配**：v1 bundle 的 shelf 项只有 `filePath/title/author/totalChapters/chapterIndex/scrollRatio/chapterRatios/readChapters/addedAt/updatedAt`，没有 size/sha1，所以 v1 导入只能走"书名+作者+总章数 → 书名相似度"；v2 才带 `fingerprint`。
- **B4 导出格式**：采纳"仅记录 → `formatVersion:1`；含书籍与缓存 → `formatVersion:2` zip"。桌面端不需要改代码就能读"仅记录"包；v2 兼容读取（`dataBundle.ts` 的 `parseBundle` 放行 `formatVersion:2` 并忽略 `books`/`novel-books`）作为 M3 的可选增强，不阻塞互通。这样也省掉"v1 兼容导出开关"。同时 `parseBundle` 的版本检查需要从"必须 ===1"改为"1 或 2"，并在桌面端把 v2 zip 解出的 `novel-books/*.txt` 落到书库。
- **C2 CI 门禁**：现仓库无 CI。建议 P0 落 `npm run test:conformance`（TS 侧读夹具）+ `./gradlew :novel-core:test`（Kotlin 侧读同一批夹具）两个命令，并在 `CONTRIBUTING` 写明"改引擎必须同时过这两条"；如果后续接 Gitee Go / GitHub Actions，再把两条命令搬上去，文档里的"CI 门禁"改为"门禁命令"。
- **C4 性能指标改写建议**：
  - 翻页："翻页帧耗时 p95 ≤16ms（无掉帧）"；"整章分页（3000 字）≤200ms，异步补全不阻塞首屏"；
  - 冷启："冷启动首帧 ≤1.5s，书架可交互 ≤2.0s（中端机）"；
  - 搜索见 A3；
  - 书源筛选：输入防抖 150ms + 后台线程过滤，结果返回 ≤100ms；
  - 目录 761 行 60fps 保留；
  - 包体见 A6。
- **D1 分发定调**：可导入书源的小说阅读器在国内应用商店基本无法上架，且 554 个书源是明文 http。建议直接写"分发方式：APK 侧载 + 自用；不排期上架 Google Play/国内商店；隐私政策与用户协议仍保留为关于页静态文本"。M4 的"上架准备"改为"release 签名/混淆/安装包自测"。

---

## 3. 对原设计文档的修订清单

| 章节 | 需修改 |
|---|---|
| 0 / 2.3 | targetSdk 改 36；JS 运行时补"待 spike 确认"标记；包体估算重估 |
| 2.1 | "ts core 是超集"类表述不涉及，保持；包体列 6–9MB 改为区间并注明不含字体 |
| 4.3 | "CI 门禁"改为"门禁命令 + 可选 CI"；补"数据基线脚本" |
| 6.1 | 设置字段拆"共享 / 仅桌面 / 仅 App"，增字段归属表（附录 A 可直接引用）；补"未知键保留回写" |
| 6.3 / 11 | 增主题/字体/设置值映射表（附录 B）；明确未知主题回退 `sepia` |
| 7.2 | 删"jsoup 超集"，改为"jsoup 底层 + LegadoSelector 翻译层"，列解析差异清单 |
| 7.3 | 补 spike 硬指标、JS 源基线定义、超时/内存上限数值来源 |
| 7.4 / 9.2 | 搜索策略重写（分层源选择、并发值、流式增量、暂停/继续/取消、单源重试） |
| 8.1 / 8.1.1 | 仿真翻页移出首版面板；统一"阅读方式"枚举；补亮度/护眼语义；默认字体与桌面一致 |
| 10 | 补 dataSync 6h/24h 时限与 onTimeout 兜底；通知权限被拒行为 |
| 11.1–11.3 | v1 无指纹；仅记录导出 = v1、含书籍 = v2；bookPath/ref 重写规则；书签暂不导出 |
| 14.1 | 性能指标按 §2.3 C4 重写 |
| 15 | 按本计划 §4 的 WBS 与估算替换；M4 去掉"上架准备" |
| 16 | 待确认问题按 §5 替换 |

---

## 4. 实施计划

### 4.1 前置决策（P0，进入 M0 前需拍板）

| 编号 | 决策项 | 可选 | 建议 | 备注 |
|---|---|---|---|---|
| D1 | 包名 / SDK | `com.rnovel.reader`；minSdk 26 | **targetSdk 36**（非 35） | 2026-08 起 Play 新应用要求 36；16KB 对齐同批处理 |
| D2 | 分发定位 | 侧载 / 上架 | **侧载为主，不排期上架** | 合规上仍保留隐私政策静态页 |
| D3 | JS 运行时 | QuickJS 社区 AAR / QuickJS-ng 自编译 / Rhino 4.x | **先 spike 再定**，硬指标见 A1 | 决定 M0 工期 ±1 周 |
| D4 | 导出格式 | 仅记录也写 v2 / 仅记录写 v1 | **仅记录→v1；含书籍→v2 zip** | 桌面端零改动可读，去掉"v1 兼容开关" |
| D5 | 字体策略 | 打包字库 / 系统字体映射 | **系统字体映射**（保住 ≤12MB 目标）；打包列为 M5 可选 | 选打包则包体目标改 ≤20MB |
| D6 | 仿真翻页 | 首版做 / M5 做 | **M5**；首版面板 4 项 | 与文档 8.1 对齐 |
| D7 | 书签 | 首版做 / M5 做 | **M5**（随 v2 字段扩展） | 首版不做 `bookmarks` 表，避免导出丢数据 |
| D8 | 主题 id | 用原型新 id / 沿用桌面 id | **沿用桌面 id + 新增 `black`** | 未知主题回退 `sepia` |

### 4.2 工作量估算汇总

> 口径：人日为 1 名熟悉 Kotlin/Compose 的开发者的净工作日；不含需求评审与等待时间；区间下沿=顺利，上沿=有返工。

| 阶段 | 内容摘要 | 人日 | 依赖 | 关键交付物 |
|---|---|---|---|---|
| **P0** 准备 | 8 项决策、数据基线脚本、样本固化、JS 运行时 spike、设计文档修订 | 6–8 | — | 决策记录、`source-stats.json`、样本集、spike 报告、设计 v1.1 |
| **M0** 骨架与规则内核 | Gradle 三模块、书源模型+raw 透传、规则引擎全套、JS 沙箱、源 HTTP、夹具与 TS 接入、差分工具 | 35–45 | P0 | `:novel-core` + 夹具 100% 双端绿 + 差分报告 |
| **M1** 本地阅读闭环 | TXT 导入、解析/编码、Room/DataStore、书架、分页阅读器、5 主题+设置面板、目录、进度 | 38–46 | M0 部分 | 可读书架 APK（本地书） |
| **M2** 在线书源 | 书源管理（含批量）、检测与失效、搜索聚合与流式控制、在线详情/目录/正文、换源、在线缓存 | 28–34 | M0 | 在线搜索/阅读可用 |
| **M3** 下载与互通 | 前台服务下载队列与恢复、仅 WiFi、离线阅读、导出 TXT、bundle v1 读写、v2 zip+bookId+绑定、桌面端 v2 兼容 | 24–30 | M1, M2 | 互测清单全过 |
| **M4** 打磨发布 | 笔记摘录、历史、我的/存储、导入导出结果页、性能优化与基线、隐私页、签名 R8、回归 | 20–26 | M3 | 可安装 release 包 |
| **M5** 可选增强 | 仿真翻页、书架分组/自定义封面、自定义点击区、导出 TXT 样式、SAF 公共目录、书签、打包字库 | 按反馈 | — | — |
| **合计** | M0–M4 | **145–180 人日** | | |

### 4.3 阶段 WBS

#### M0 骨架与规则内核（35–45 人日）

| # | 任务 | 人日 | 产出 / 验收 |
|---|---|---|---|
| 0.1 | JS 运行时 spike（D3）：候选库编译/接入空壳工程，跑 5 个样本脚本 | 3–5 | 选型结论 + 16KB 对齐验证记录 |
| 0.2 | Gradle 三模块骨架（`:app` / `:novel-core` / `:novel-data`）、依赖与版本目录、`npm run test:conformance` 占位 | 3 | 空工程可 assembleDebug + `gradlew test` |
| 0.3 | 书源模型 `BookSource` + `raw_json` 透传 + `book-sources.json` `{v,items}` 读写 + 去合并 | 3 | JVM 单测：导入导出往返字段不丢 |
| 0.4 | HTML 语义层封装（`HtmlNode`）+ legado 选择器翻译层（对照 `css.ts` 426 行） | 8–10 | 夹具 css-* 全绿 |
| 0.5 | `EvalRule` 主流程（384 行逐条移植）+ `JsonPath` + `Url` + 模板/正则/兜底 | 6–8 | 夹具 eval-* 全绿 |
| 0.6 | `Sandbox`：QuickJS bridge + `sandbox-polyfill.js` + 超时/内存上限 + `UNSUPPORTED` 对齐 | 6–8 | `@js` 样本可执行；不支持清单一致 |
| 0.7 | `SourceHttp`（OkHttp + CookieJar + 编码嗅探 + 重定向）+ `TextEncoding` 移植 | 4 | 编码夹具 + 3 个真实站点抓取 |
| 0.8 | `fixtures/rule-conformance/` 建立：TS 端脚本接入 + 迁移现有 `test-rules-*.js` 断言 | 4 | TS 侧 `npm run test:conformance` 全绿 |
| 0.9 | 差分测试工具：样本快照加载 → 两端输出 → 逐槽位 diff 报告 | 3 | 报告模板 + 首轮 20 源差分结果 |

**DoD**：夹具在 TS 与 Kotlin 两端 100% 通过；20–30 个快照差分"槽位完全一致率 ≥98%"且每个差异有结论；`@js` 样本可用率不低于 TS 基线；4 项 MS0 退出评审通过。

#### M1 本地阅读闭环（38–46 人日）

| # | 任务 | 人日 | 产出 / 验收 |
|---|---|---|---|
| 1.1 | `NovelParser`/编码移植 + TXT 语料夹具（GBK/UTF-16/无标题/卷名/空章） | 4 | 章节数/标题与 `test-parser.js` 断言一致 |
| 1.2 | TXT 导入（SAF 文件 / 分享接收 / 目录批量）+ 重名去重 + 大文件进度 | 4 | 10 本真实 TXT 导入成功 |
| 1.3 | Room schema + DAO + 迁移测试；DataStore 设置读写（含"未知键保留"） | 4 | 迁移/DAO 仪器测试通过 |
| 1.4 | 书架页（继续阅读卡、筛选 chips、3 列网格、三态标记、排序） | 5 | 原型 app-01 对齐 |
| 1.5 | 阅读器分页（TextMeasurer 二分 + LRU 页表 + 滚动模式 + 点击区 + 音量键 + 返回栈） | 10–12 | 翻页帧耗时/分页耗时达标 |
| 1.6 | 5 套主题 token（沿用桌面 id）+ 亮/护眼语义 + 呼出菜单浮层动画 | 6–7 | 主题切换实时生效、对比度脚本校验 |
| 1.7 | 设置面板一级/二级（字体与间距、显示设置、更多设置；翻页方式 4 项） | 7–8 | 原型 05–05e 对齐（去掉仿真卡） |
| 1.8 | 目录页（三态、只看未读、进度卡、滑入滑出动画） | 4 | 原型 04 对齐 |
| 1.9 | 进度/已读/恢复（`chapterIndex/scrollRatio/chapterRatios/readChapters`） | 3 | 杀进程重启后恢复原位 |

#### M2 在线书源（28–34 人日）

| # | 任务 | 人日 | 产出 / 验收 |
|---|---|---|---|
| 2.1 | 书源管理页：列表（LazyColumn）、分组 chips、搜索、编辑、启停 | 6 | 1491 条流畅；筛选 ≤100ms |
| 2.2 | 批量态（多选、全选、启用/停用/检测/分组/导出/删除二次确认） | 4 | 原型 07b 对齐 |
| 2.3 | 导入导出（粘贴/文件/剪贴板/分享接收，`id` 去重合并且保留未知字段） | 3 | 导入 1491 个样本后数量一致 |
| 2.4 | 单源/批量检测 + 失效语义（`FAIL_THRESHOLD=2`、`failStreak/deadAt` 对齐） | 4 | 连续失败 2 次自动失效，成功 1 次复活 |
| 2.5 | 搜索服务：分层源选择 + 并发上限 + 单源超时 + 流式 `onBatch` + 暂停/继续/取消 + 单源重试 | 6–7 | 30 源搜索首批 ≤2s、可取消 |
| 2.6 | 搜索结果页（聚合、来源标签、+书架、已加入）与详情/换源 | 3–4 | 原型 06 对齐 |
| 2.7 | 在线书：目录抓取（`nextTocUrl`）、正文抓取（`nextContentUrl`）、`online-cache` 写入与读取 | 5 | 断网可读已缓存章节 |

#### M3 离线下载与数据互通（24–30 人日）

| # | 任务 | 人日 | 产出 / 验收 |
|---|---|---|---|
| 3.1 | 下载队列：任务表、并发 3、重试 2、前台服务 + 通知 + `onTimeout` 兜底 + 进程重启恢复 | 8 | 100 章下载可暂停/恢复/杀进程续传 |
| 3.2 | 仅 WiFi 自动暂停/恢复、完成通知、失败重试入口 | 2 | 断网/切网用例通过 |
| 3.3 | 离线阅读接入 + 缓存大小统计与清理 | 3 | 缓存计入"我的→本地存储" |
| 3.4 | 导出 TXT（对齐 `exportTxt.ts`） | 2 | 导出文件章节标题/正文一致 |
| 3.5 | Bundle v1 读写与合并（按 v1 合并键；笔记/历史 `bookPath/ref` 重写；设置未知键保留） | 5 | 互测 §4.7 的 1/3/4 项通过 |
| 3.6 | Bundle v2：zip 容器、`bookId` 指纹、`novel-books` 打包、绑定匹配（指纹→书名+作者+总章数→相似度）、待匹配占位 | 5–6 | 互测 2 项通过；导入幂等 |
| 3.7 | 互通 UI：导出选项弹层（仅记录/含书籍）、导入预览摘要、结果页 | 3 | 原型 app-10 导入导出卡对齐 |
| 3.8 | 桌面端 v2 兼容（可选增强）：`parseBundle` 放行 2、解 zip 落 `novel-books/` | 2–3 | 桌面端导入 App 导出的 zip |

#### M4 打磨与发布（20–26 人日）

| # | 任务 | 人日 | 产出 / 验收 |
|---|---|---|---|
| 4.1 | 笔记：长按选字（SelectionContainer + 自定义 Toolbar）、摘录/想法编辑、笔记列表与跳转高亮 | 6–7 | 原型 09 对齐 |
| 4.2 | 历史页 + 清空/删除 | 2 | 与桌面端历史字段一致 |
| 4.3 | 我的页：统计、存储分段条、清理缓存、导入导出入口 | 4 | 原型 10 对齐 |
| 4.4 | 性能优化：baseline profile、启动/profile、列表稳定性、包体压缩 | 4–5 | 达标 §14.1 新指标 |
| 4.5 | 隐私政策/关于/协议静态页 + 设置整理 | 2 | — |
| 4.6 | release：签名、R8、防混淆规则、安装自测、端到端回归 | 3 | 可安装 release APK |

### 4.4 排期建议

假设 2 人：**A = UI/数据层/阅读器**，**B = 引擎/网络/互通**。以周为单位（W1 开始）：

| 周 | A（UI/数据） | B（引擎/网络） | 里程碑 |
|---|---|---|---|
| W1 | P0 参与决策、搭建 Gradle 空工程 | P0：统计脚本、样本固化、JS spike | P0 完成，设计 v1.1 |
| W2–W3 | Room/DataStore/schema、导入骨架、书架页静态 | 书源模型、HTML/选择器翻译层 | — |
| W4–W5 | 阅读器分页核心、主题 token | EvalRule/JsonPath/Url、夹具接入 | — |
| W6 | 设置面板、目录页 | Sandbox bridge + polyfill、SourceHttp | **M0 验收**（W6 末） |
| W7–W8 | 书架/导入/目录/进度闭环 | 搜索服务、在线书抓取、书源管理页协作 | — |
| W9–W10 | 书源管理 UI + 批量 | 检测、换源、在线缓存 | **M1 验收**（W10）、M2 收尾 |
| W11–W12 | 下载队列/前台服务 | bundle v1 读写 | **M2 验收**（W11 末） |
| W13–W14 | 离线阅读、互通 UI | bundle v2、桌面端兼容 | **M3 验收**（W14 末） |
| W15–W16 | 笔记、历史、我的 | 互通回归、性能配合 | — |
| W17–W18 | 性能优化、R8/签名、端到端回归 | 差分回归、文档收尾 | **M4 验收**（W18 末） |
| W19–W20 | 缓冲（返工/真机兼容/JS 源修复） | 同左 | 可安装 release |

> 1 人开发：按阶段串行，约 32–36 周。M0 与 M1 的界面骨架（不使用引擎的部分）可先并行，能省 2–3 周。

### 4.5 一致性工程落地

1. **夹具格式**（`fixtures/rule-conformance/*.json`）：
   ```jsonc
   {
     "id": "css-legado-01",
     "area": "css",                  // css | html | jsonpath | url | eval | sandbox
     "input": { "html": "…", "baseUrl": "https://example.com/list" },
     "rule": "class.book@tag.a@text",
     "expect": "斗破",
     "expectError": "unsupported"     // 可选：断言错误类型
   }
   ```
   `area` 字段便于两端分模块跑；错误用例用 `expectError` 而不是空字符串。
2. **TS 侧**：新增 `apps/vscode/scripts/test-rules-conformance.js`，读夹具目录逐条断言；把现有 `test-rules-*.js` 的断言迁入夹具（NODE 侧不再是唯一事实源）。
3. **Kotlin 侧**：`:novel-core:test` 的 `ConformanceTest` 读**同一目录**（Gradle 任务引用仓库根 `fixtures/`，不复制文件），JUnit 参数化逐条断言。
4. **差分测试**：`tools/scripts/diff-engine.mjs`（TS）与 `:novel-core:test` 的 `DiffGoldenTest`（Kotlin）分别把 `fixtures/sources/snapshots/*.html` 喂给引擎，输出 `{sourceId, slots:{search:[…], toc:[…], content:[…]}}` 到 `build/diff/*.json`，用 `tools/scripts/diff-compare.mjs` 逐槽位比对。差异结论分三类：`fix-kotlin` / `fix-ts` / `known-unsupported`，逐条登记在 `fixtures/sources/diff-status.json`。
5. **门禁命令**（仓库当前无 CI）：
   - `npm run test`（现有全量）
   - `npm run test:conformance`（TS 夹具）
   - `./gradlew :novel-core:test`（Kotlin 夹具 + 单测）
   - 之后接 Gitee Go 或 GitHub Actions 时把三条串起来，再在文档里称"CI 门禁"。
6. **数据基线**：`tools/scripts/source-stats.mjs --in <book-sources.json> --out fixtures/source-stats.json`，输出总源数、含 JS、jsLib、模板、正则、http、XPath 风格、JS 基线成功率等。文档数字全部改引用此文件。

### 4.6 风险台账（更新）

| 风险 | 阶段 | 触发信号 | 应对 | 责任 |
|---|---|---|---|---|
| JS 运行时不可用或不达标 | P0/M0 | spike 不通过任一硬指标 | 切 Rhino 或 QuickJS-ng 自编译；预算 +1 周 | B |
| JS 源基线成功率过低（<50%） | M0 | `source-stats.json` 基线低 | 先修 TS 基线（夹具与沙箱），再对齐 Kotlin；文档明确"对齐基线而非 100%" | B |
| legado 选择器翻译层与 TS 行为差异 | M0/M2 | 差分差异 >2% 或关键字段不一致 | 翻译层按 `css.ts` 函数一一对应；差异逐条定性 | B |
| 搜索全量源超时/耗电/站点限流 | M2 | 全量搜索用户等待 >1 分钟 | 分层源选择默认值 + 流式结果 + 可取消；不做"全量≤12s"承诺 | A+B |
| 下载服务被系统超时停止 | M3 | Android 15+ 真机 6h 触发 | `onTimeout` 落盘 + 通知恢复；限制单任务范围提示 | A |
| 跨端互通字段错位（主题/字体/笔记路径/历史） | M3 | 互测用例不通过 | 附录 A/B 映射表 + 往返无损规则 + 幂等测试 | B |
| 分享/SAF 各厂商 ROM 行为差异 | M1/M3 | 部分机型选不到文件/权限异常 | SAF 标准 API；不做文件路径假设；真机矩阵（主流 3 家） | A |
| 包体/字体超标 | M4 | release 包 > 目标 | 只保留 arm64+armv7；不打包字库；R8 资源压缩 | A |
| 版权/分发风险 | M4 | — | 不内置书源与内容；侧载分发；隐私页 | 全员 |
| 单人开发进度延迟 | 全程 | 关键路径 M0 延期 | 先砍 M5；M2 的批量/换源可后置 | 负责人 |

### 4.7 跨端互测矩阵（细化文档 11.5）

| # | 方向 | 输入 | 断言 |
|---|---|---|---|
| 1 | 桌面 v1 → App | 桌面导出的仅记录包（书架/进度/书源/笔记/历史/设置） | 数量一致；未知主题回退 `sepia` 且提示；桌面专属设置键保留在原始 JSON |
| 2 | App 仅记录（v1）→ 桌面 | App 导出的 v1 包 | 桌面**零改动**可导入；数量一致；`bookPath` 重写后笔记分组正确 |
| 3 | App 含书籍（v2 zip）→ 桌面 | v2 包 | 桌面兼容改动后可读；TXT 落书库；进度按比例校准 |
| 4 | 往返无损 | 桌面 v1 → App → App 导出 v1 → 桌面 | 书架/书源/笔记/历史/设置逐字段与初始一致（除 App 明确改过的字段） |
| 5 | 幂等 | 同一包连续导入两次 | 书源/书架/笔记/历史数量不变 |
| 6 | 冲突 | 同 id 书源两边规则不同；同书两边进度不同 | 以导入端为准；导入摘要列出覆盖项 |
| 7 | 待匹配 | App 导入仅有进度、无 TXT 的 v1 包 | 生成占位卡片 + 提示选择 TXT，绑定后进度保留 |
| 8 | 设置边界 | 桌面选 `blue` 主题 + `fangsong` 字体导 App | 回退 + 提示，不崩溃；再导出原值不丢（保留原始 JSON） |

---

## 5. 待确认问题（请拍板）

| # | 问题 | 建议默认 |
|---|---|---|
| Q1 | 包名 `com.rnovel.reader`、minSdk 26、targetSdk 36？ | 是 |
| Q2 | 分发定位是否接受"侧载为主、不排期上架"？ | 接受 |
| Q3 | 导出默认方案：仅记录→v1，含书籍→v2 zip？ | 是 |
| Q4 | 字体：系统字体映射即可，还是必须打包宋体/楷体（包体目标放宽到 ≤20MB）？ | 系统映射 |
| Q5 | 仿真翻页是否移到 M5、首版设置面板只留 4 项？ | 是 |
| Q6 | 书签首版是否不做（M5 随 v2 字段一起扩）？ | 首版不做 |
| Q7 | 主题 id 是否沿用桌面（`sepia/beige/green/dark` + 新增 `black`）？ | 是 |
| Q8 | 搜索默认策略：先搜常用/优质分组或前 N 个源（N=30~50），全量另设入口？ | 是 |
| Q9 | 默认字体统一为黑体（跟桌面 `heiti`）还是让 App 默认宋体？ | 黑体 |
| Q10 | 是否接受"门禁先落为本地双命令、CI 后续再接"？ | 接受 |
| Q11 | 书源样本/快照可入库（脱敏、正文占位、单文件 ≤200KB）？ | 可以 |
| Q12 | 是否额外需要"应用内接收分享的 .txt/.rnbundle"（原待确认问题 2）？ | 做（成本低） |
| Q13 | 监测并发与超时默认值（原问题 3）：检测并发 16、单源 10s？ | 是，且搜索并发默认 8–10（非 16~24） |

---

## 附录 A：设置字段归属表（建议写入 6.1）

| 字段 | 桌面 | App | 导出/导入策略 |
|---|---|---|---|
| `fontSize` `lineHeight` `paragraphSpacing` `theme` `fontFamily` | ✅ | ✅ | 双向映射（主题/字体见附录 B） |
| `showStatusBar` | ✅ | ✅（底部状态栏） | 直通 |
| `contentWidth` | ✅（桌面内容宽度） | ❌（App 用页边距替代） | 仅桌面生效，App 原样保留 |
| `uiFontSize` `shortcutPrev` `shortcutNext` `sideNavMode` `restoreOnStartup` `widthRatio` `fabLeft` `fabTop` | ✅ | ❌ | 仅桌面生效，App 原样保留、不解释 |
| `province` `term` `festival` | ✅（地域/节气/节日动态主题） | ❌ | 仅桌面生效；`theme` 为这三值时 App 回退 `sepia` |
| App 专属（`pageAnim` `volumeKeyPage` `tapZone` `autoNight` `keepScreenOn` `wifiOnlyDownload` `pageMargin` `letterSpacing` `showChapterTitle`） | ❌ | ✅ | 写入 `novelReader.settings` 同名键；桌面 `mergeState` 按字段展开合并会原样保留 |

**规则**：App 导入 settings 时保存完整原始 JSON；导出时以原始 JSON 为底，仅覆盖 App 实际修改过的字段。保证"桌面专属键"往返不丢。

## 附录 B：主题 / 字体映射表（建议写入 6.3 / 11）

| 桌面值 | App 主题 | 说明 |
|---|---|---|
| `sepia`（默认） | 羊皮纸（默认） | 同 id；配色以 App 原型 v1 为准（`#EFE0C0 / #3A2C18`），观感与桌面 sepia 略有差异属预期 |
| `beige` | 米黄 | 同 id |
| `green` | 护眼 | 同 id |
| `dark` | 夜间 | 同 id |
| （App 新增）`black` | 省电（纯黑） | 桌面端读到此值 → 回退 `dark` 并在提示中说明 |
| `white` / `xuan` / `blue` / `province` / `term` / `festival` | — | App 回退 `sepia`，导入摘要提示 |

| 桌面字体 | App 字体 |
|---|---|
| `system` | 系统默认 |
| `songti` | 宋体（系统 `serif`） |
| `heiti`（桌面默认） | 黑体（系统 `sans-serif`，**App 默认**） |
| `kaiti` | 楷体（系统 `cursive`） |
| `fangsong` / `yahei` | 映射到 `serif` / `sans-serif`，UI 标注"近似"；导出保留原 id 还是映射值须在 D5/D8 定论后回填 |

---

## 附：本文档与代码对照的抽查命令（可复现）

```bash
grep -n "CONCURRENCY\|PER_SOURCE_TIMEOUT\|MAX_TOTAL" packages/core/src/online/searchService.ts
grep -n "formatVersion !== BUNDLE_FORMAT_VERSION" packages/host/src/dataBundle.ts
grep -n "id: \"\|name: \"" packages/core/src/settings.ts | head -20
grep -n "normalizeLegadoGroup" packages/core/src/rules/css.ts
grep -n "bookPath" packages/core/src/notes.ts
ls .github .gitee 2>/dev/null || echo "no CI config"
```
