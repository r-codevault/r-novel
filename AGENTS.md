# AGENTS.md — 给接手开发的 AI 的入口说明

本仓库是 r-novel（小说阅读器）：VS Code 插件 + 浏览器本地版为现状；**Android App（方案 A：纯原生 Kotlin + Jetpack Compose，仅离线本地存储）尚未开始编码，在 `apps/android/` 从零搭建**。

## 先读这些（按顺序）

1. `docs/app-development-guide.md` — **开发实施依据**（环境/脚手架/数据表/规则引擎移植/功能规格/测试验收/M0–M5 任务拆解/自检）。与设计稿冲突时以它为准。
2. `docs/app-migration-design.md` — 设计稿 v1.1（范围、选型、架构、风险、视觉规范）。
3. `fixtures/README.md` — 跨端共享夹具与合成素材的协议和运行方式。
4. `docs/prototype/app-prototype.html` + `docs/images/app-*.png` — 交互与视觉原型（23 张图）。

## 已提交的素材（别重复造，缺什么先看这里）

- `fixtures/rule-conformance/`：48 条规则引擎跨端夹具（TS 已跑通；Kotlin 单测读同一批文件）。
- `fixtures/txt-conformance/`：12 条编码识别 / 分章夹具（同上）。
- `fixtures/android-samples/`：5 个合成书源 `sources.sample.json`、4 章短篇《雾港来信》及 4 种编码文本、`sample-bundle-v1.json` 合成数据包、`gen-large-text.js`（5MB 压测文本生成脚本）。
- `docs/images/app-*.png`：23 张 780×1688 原型图；`docs/images/shelf.png`、`reader-light.png` 等为产品 README 截图。
- 真实书源（1491 条）/真实小说/个人阅读数据**不在仓库内**（隐私与版权原因，不要提交）；联调时按开发手册 §10.4 用合成素材或从用户桌面端导出的数据包。

## 常用命令（仓库根目录）

```bash
npm ci && npm test              # TS 端全量基线（构建 + 测试 + 夹具 + 浏览器 smoke）
npm run test:conformance        # 只跑跨端夹具（TS 端）
npm run build                   # 构建 core/host/ui/vscode/browser
```

Android 工程建立后（`apps/android/`）：`./gradlew :app:assembleDebug`、`./gradlew :novel-core:test`、`./gradlew :app:testDebugUnitTest`、`./gradlew connectedDebugAndroidTest`。

## 不可违反的约定

- **仅 Android**（`com.rnovel.reader`，minSdk 26，targetSdk 35），不接云存储/账号/同步；数据只存本机，通过与桌面端互导 `.json`（仅记录，bundle v1）或 `.rnbundle`（含书籍与缓存，bundle v2 zip）互通。
- **规则引擎双实现共享行为不共享代码**：TS（`packages/core`）与 Kotlin（`:novel-core`）读同一批 `fixtures/`；改任一方引擎必须同步更新夹具并让两端全绿。未知书源字段必须原样透传（`raw_json`）。
- **设置互通**：只映射共享字段（主题 id 映射见开发手册 §4.4），桌面独有字段保存在 `legacy.settingsRaw` 随导出回写；App 独有设置放 `novelReader.appSettings`，不要塞进 `novelReader.settings`。
- **默认导出「仅记录」是 v1 JSON**（旧桌面端可直接读）；只有「含书籍与缓存」才用 v2 zip。
- **不要提交**：真实书源 JSON、真实小说全文、个人阅读数据、cookie、签名 keystore、`*.miora` 预览临时文件、构建产物（`dist*`、`*.vsix`）。
- Git：主推 `origin`（Gitee，配置了双 pushurl 到 GitHub 镜像）；提交信息沿用 `docs(app): / feat(...) / fix(...)` 风格。不要做 `push --force` / `reset --hard` 等破坏性 Git 操作。
- 当前仓库历史里 `README.md`、`apps/browser` 等是已有产品；做 Android 时不要顺手改它们的行为。
- 开发文档中的“自检修订”都是有意决定（如默认导出 v1、默认 UA 与桌面一致、首版不显示「仿真」翻页与「更多主题」圆点），不要凭旧设计稿改回去。
