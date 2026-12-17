# r-novel Android App 开发文档（实施手册）

> 方案 A：纯原生 Kotlin + Jetpack Compose，纯离线本地存储，仅 Android  
> 对应设计稿：`docs/app-migration-design.md`（v1.0）｜交互原型：`docs/prototype/app-prototype.html` + `docs/images/app-*.png`  
> 版本：v1.0 ｜ 2026-12-17 ｜ 状态：开发前实施手册（`apps/android` 尚未创建，按本文第 2 节搭建）

---

## 0. 开始之前

### 0.1 这份文档怎么用

- 本文是**开发执行依据**：环境、工程脚手架、数据表、规则引擎移植、每个功能的行为规格、验收标准、任务拆解都在这里。
- `docs/app-migration-design.md` 是**设计依据**：功能范围、技术选型、原则、风险，不再重复抄写；两者冲突时以本手册为准（冲突修订见第 13 节）。
- 原型 `docs/prototype/app-prototype.html` 是**视觉与交互参考**（用浏览器打开，顶部可切换页面与 5 套主题）。原型里的占位 toast、未实装功能在本文第 13 节逐项说明；不要把占位当规格。

### 0.2 回家开工的最低准备

代码已经在 Gitee，不需要带公司电脑上的任何本地文件：

1. 在家 `git clone https://gitee.com/rich-woman-hugs-me-to-sleep/r-novel.git`（或 `git pull`），确认 `docs/app-development-guide.md`、`docs/app-migration-design.md`、`docs/prototype/` 都在。
2. 可选：从公司电脑插件「存储位置 → 数据同步 → 导出数据包」导出一个 `rn-bundle-*.json` 带回家（用于真实数据互测）；不带也能开发——仓库已带 `fixtures/android-samples/` 合成素材（书源/文本/数据包），见 §10.4。
3. 安装 **Android Studio**（新版稳定版即可，带 JDK 17）与 **Android SDK Platform 35 / Build-Tools 35.0.0**；另装 **Node.js 20 LTS**（仅用于跑仓库根目录的 TS 端基线测试与生成夹具，App 本身不依赖 Node）。
4. 按第 2 节创建 `apps/android` 工程，先跑通空壳 App，再按第 12 节顺序做 M0（规则引擎）与 M1（本地阅读）。

### 0.3 已拍板默认值（不用等确认，全部按此执行）

| 项 | 决定 | 依据 |
|---|---|---|
| 包名 / 应用 ID | `com.rnovel.reader` | 设计稿 §16 建议值 |
| 最低 / 目标 SDK | minSdk **26**，compileSdk/targetSdk **35** | Android 8.0+ 覆盖，API 35 为当前商店要求 |
| 模块 | `:app`、`:novel-core`（纯 JVM）、`:novel-data` | 设计稿 §5；不单独建 `engine-rules` 模块（见 §13） |
| 数据库 / 偏好 | Room（SQLite）+ DataStore Preferences | 设计稿 §2.3 |
| 规则引擎 | Kotlin 重写，`@js` 用 QuickJS，纯 JVM 侧通过 `JsEngine` 抽象注入 | M0 首日 spike 验证 QuickJS 库与超时能力 |
| 默认阅读主题 | 羊皮纸（`parchment`） | 与原型、设计稿一致 |
| 默认字号 / 字体 | 19sp / 宋体 | 原型；导入桌面设置时夹到 14–28sp |
| 行距 / 段间距 / 字距 / 页边距 | 各 5 档离散滑条，见 §6.4 | 原型为滑条；设计稿“3 档”过粗 |
| 搜索 / 检测并发 | 6（与桌面端搜索一致），单源超时 10s（检测 12s） | 对齐 `packages/core/src/online/searchService.ts` 与桌面端检测实现 |
| 下载并发 | 3，源级自适应节流（参数见 §7.6） | 对齐 `packages/host/src/offline/downloadService.ts` 实测参数 |
| 数据互通 | 「仅记录」导出 v1 JSON（兼容现有桌面端）；「含书籍与缓存」导出 v2 `.rnbundle` zip | 见 §8（修订了设计稿“仅记录也写 v2”） |
| 接收系统分享 | 做：`ACTION_SEND` / `SEND_MULTIPLE` / `VIEW` 的 `text/plain`（.txt） | 成本低、移动端刚需 |
| 自动备份 | 关闭（`allowBackup=false`、`dataExtractionRules` 全排除） | 数据只留本机，导出包是唯一迁移方式 |

### 0.4 关于“有疑问询问我”

本手册已把设计稿遗留的 4 个待确认项（§16）与自检发现的冲突全部拍板为默认值并写明理由（§0.3、第 13 节）。开发中若遇到**产品取舍级**的新问题（例如要改数据格式、要加新权限），再提问；实现细节（命名、组件拆分、文案措辞）按本文档与原型自行决定。

---

## 1. 环境与工具链

### 1.1 必须安装

| 工具 | 版本 / 说明 |
|---|---|
| Git | 2.40+；配置 Gitee SSH 公钥或 HTTPS 凭据 |
| Android Studio | 最新稳定版（建议 2024.2 Ladybug 或更新）；使用内置 JBR 17 |
| JDK | 17（`sourceCompatibility` / `jvmTarget` 均为 17；不要用 JDK 21 编译） |
| Android SDK | Platform `android-35`、Build-Tools `35.0.0`、Platform-Tools、Emulator（可选） |
| 设备 | 真机 Android 8.0+（推荐，QuickJS/前台服务/通知必须以真机验收）或 AVD API 35 |
| Node.js | 20 LTS（只在仓库根跑 `npm ci && npm test` / 生成夹具时用） |

不需要单独安装 Gradle（用工程内 wrapper），不需要安装 VS Code。

### 1.2 验证命令

```bash
git --version
java -version                # 期望 17.x（Android Studio 自带 JBR 也可）
node -v                      # 期望 v20.x
# 仓库根目录（可选）：确认现有 TS 端基线全绿
npm ci && npm test
```

网络：首次同步需访问 `dl.google.com`、`repo.maven.apache.org`、`plugins.gradle.org`；若公司/家庭网络慢，可在 `settings.gradle.kts` 的 `pluginManagement` 与 `dependencyResolutionManagement` 里加阿里云镜像，但**不要提交镜像地址**到仓库（本地临时改）。

### 1.3 回家开发需要从公司电脑带走的（可选）

| 内容 | 用途 | 不带怎么办 |
|---|---|---|
| 一个真实数据包 `rn-bundle-*.json`（桌面端导出，可选含笔记/历史/书源） | 验证 bundle 导入、书源导入、进度映射 | 第 10.4 节给了构造 3 本书/20 个书源的最小合成夹具 |
| 真实书源 `book-sources.json`（1491 条） | 验证搜索/检测/性能 | 用数据包里的 `sourcesText` 或自己准备 10–20 个书源 |
| 真实 TXT 小说若干（UTF-8 与 GB18030 各至少 1 本） | 验证编码识别、分章 | 用公版小说或自己拼大文本（≥5MB 测大数据量） |

> 这些数据不要提交进 Git 仓库（含个人阅读记录与第三方书源）；放本机任意目录，按需通过 SAF 导入。

---

## 2. 仓库结构与工程搭建

### 2.1 现有仓库（已存在，不要改动结构）

```
r-novel/
  package.json            # npm workspaces: packages/* + apps/*（apps/android 不放 package.json 即被忽略）
  packages/core/          # 平台无关 TS 核心（书源模型、规则引擎、在线抓取、TXT 解析、设置模型…）
  packages/host/          # Node 宿主（VS Code / 浏览器共用：数据包、离线缓存、下载队列、共享存储）
  packages/ui/            # Vue 3 界面（插件/浏览器）
  apps/vscode/            # VS Code 扩展薄壳
  apps/browser/           # 浏览器版本地服务
  docs/                   # 设计稿、原型、图片、本手册
  fixtures/               # 跨端一致性夹具 + 合成素材（已提交：rule-conformance / txt-conformance / android-samples，见 fixtures/README.md）
```

### 2.2 新建 Android 工程（放在 `apps/android/`）

`apps/android` 下不放 `package.json`，避免被 npm workspaces 扫描。目录与职责：

```
apps/android/
  settings.gradle.kts
  build.gradle.kts
  gradle.properties
  gradle/libs.versions.toml
  gradlew, gradlew.bat, gradle/wrapper/...
  app/                                  # Android 应用：Compose UI、平台适配、DI 装配
    build.gradle.kts
    src/main/AndroidManifest.xml
    src/main/res/                       # strings.xml（全部中文文案）、xml/network_security_config.xml、xml/file_paths.xml…
    src/main/kotlin/com/rnovel/reader/
      RNovelApp.kt                      # Application：创建 AppContainer、安装 JsEngine 工厂
      MainActivity.kt                   # 单 Activity：edge-to-edge、导航、分享 Intent 入口
      AppContainer.kt                   # 手写 DI 容器（DB、Prefs、Repo、Http、SearchService、DownloadManager）
      js/QuickJsEngine.kt               # QuickJS 实现 ::novel-core 的 JsEngine 接口（平台层，唯一接触 QuickJS 的类）
      ui/theme/                         # 非阅读页的浅色主题 + 间距/字号 tokens
      ui/components/                    # 通用组件：AppBar、SectionCard、SettingRow、Switch、Tag、Cover、Chips、EmptyState…
      ui/shelf/                         # 书架
      ui/reader/                        # 阅读器、呼出菜单、设置一级/二级面板（自定义浮层，非系统 Dialog）
      ui/catalog/                       # 目录
      ui/search/                        # 搜索 + 在线书详情
      ui/sources/                       # 书源管理（普通态/批量态）
      ui/download/                      # 离线下载
      ui/notes/                         # 笔记列表
      ui/profile/                       # 我的 / 数据导入导出 / 历史 / 存储
      download/DownloadService.kt       # 前台服务
      share/ShareIntents.kt             # 解析 ACTION_SEND/VIEW
    src/androidTest/kotlin/...          # Room、SAF、通知、QuickJS 真机测试
  novel-core/                           # 纯 Kotlin/JVM（无 Android SDK 依赖，可单测）
    build.gradle.kts
    src/main/kotlin/com/rnovel/core/
      model/                            # BookSource、RuleSearch/Toc/Content/BookInfo、ShelfBook、Note、HistoryEntry、Settings…
      rules/                            # EvalRule、Html、Css、JsonPath、Url、Entities、Sandbox、SandboxPolyfillRecorder
      online/                           # SourceHttp、HttpClient、SearchUrl、RuleApply、OnlineBook、SearchService、OnlinePath
      txt/                              # NovelParser、TextEncoding
      bundle/                           # BundleModels、BundleCodec、BundleMerge、BookFingerprint
      util/                             # Hash（md5/hmac/sha1/base64）、Async、Json
      sandbox/JsEngine.kt               # 引擎抽象接口（由 :app 注入 QuickJS 实现；JVM 测试可用 Rhino）
    src/main/resources/sandbox-polyfill.js   # 与 TS sandbox.ts 默认实现同源的 JS polyfill
    src/test/kotlin/...                 # 单测 + 夹具测试
  novel-data/                           # Android 库：Room / DataStore / 文件 / Repository
    build.gradle.kts
    src/main/kotlin/com/rnovel/data/
      db/AppDatabase.kt, Entities.kt, Dao 文件, Converters.kt
      prefs/SettingsStore.kt, AppSettings.kt
      file/LocalFiles.kt, OfflineStore.kt, OnlineCacheStore.kt, SourceHttpStore.kt, CacheExporter.kt
      repo/ShelfRepository.kt, SourceRepository.kt, NoteRepository.kt, HistoryRepository.kt, DownloadTaskRepository.kt
      bundle/BundleExporter.kt, BundleImporter.kt
    src/androidTest/kotlin/...          # Room 迁移/DAO/SAF
```

### 2.3 依赖方向与硬规则

```
:app  ──►  :novel-data  ──►  :novel-core
  │                              ▲
  └──────────────────────────────┘（只允许使用的 core 类型/引擎；不允许 app 直接依赖 Android 以外的新方言）
```

- `:novel-core` 只用 `kotlin("jvm")` + `java-library`，**禁止**任何 `android.*`、Room、DataStore、QuickJS AAR 依赖；依赖仅：coroutines-core、serialization-json、okhttp、jsoup、jsoup 自身依赖。测试依赖 JUnit 4、coroutines-test、Rhino（仅测试用 `testImplementation`）。
- `:novel-data` 依赖 `:novel-core` + Room / DataStore / AndroidX。
- `:app` 依赖两者；QuickJS 引擎封装在 `:app`，启动时调用 `SandboxEngines.install(QuickJsEngine.Factory)`（core 里的 JVM 测试注入 Rhino 实现，行为夹具相同）。
- 全部 Kotlin 包名：`com.rnovel.core.*`、`com.rnovel.data.*`、`com.rnovel.reader.*`。

### 2.4 Gradle 版本与配置（基线，可直接抄）

`gradle/libs.versions.toml`：

```toml
[versions]
agp = "8.7.3"
kotlin = "2.0.21"
ksp = "2.0.21-1.0.28"
composeBom = "2024.12.01"
activityCompose = "1.9.3"
lifecycle = "2.8.7"
navigationCompose = "2.8.5"
room = "2.6.1"
datastore = "1.1.1"
coroutines = "1.9.0"
serialization = "1.7.3"
okhttp = "4.12.0"
jsoup = "1.18.1"
coil = "2.7.0"
quickjs = "0.9.2"          # M0 首日验证；见 §5.4 备选
junit = "4.13.2"
androidxTestJunit = "1.2.1"
espresso = "3.6.1"

[libraries]
androidx-activity-compose = { module = "androidx.activity:activity-compose", version.ref = "activityCompose" }
androidx-lifecycle-runtime-compose = { module = "androidx.lifecycle:lifecycle-runtime-compose", version.ref = "lifecycle" }
androidx-lifecycle-viewmodel-compose = { module = "androidx.lifecycle:lifecycle-viewmodel-compose", version.ref = "lifecycle" }
androidx-navigation-compose = { module = "androidx.navigation:navigation-compose", version.ref = "navigationCompose" }
androidx-compose-bom = { module = "androidx.compose:compose-bom", version.ref = "composeBom" }
androidx-compose-ui = { module = "androidx.compose.ui:ui" }
androidx-compose-ui-tooling-preview = { module = "androidx.compose.ui:ui-tooling-preview" }
androidx-compose-material3 = { module = "androidx.compose.material3:material3" }
androidx-compose-ui-tooling = { module = "androidx.compose.ui:ui-tooling" }
androidx-compose-ui-test-junit4 = { module = "androidx.compose.ui:ui-test-junit4" }
androidx-room-runtime = { module = "androidx.room:room-runtime", version.ref = "room" }
androidx-room-ktx = { module = "androidx.room:room-ktx", version.ref = "room" }
androidx-room-compiler = { module = "androidx.room:room-compiler", version.ref = "room" }
androidx-datastore-preferences = { module = "androidx.datastore:datastore-preferences", version.ref = "datastore" }
kotlinx-coroutines-core = { module = "org.jetbrains.kotlinx:kotlinx-coroutines-core", version.ref = "coroutines" }
kotlinx-coroutines-android = { module = "org.jetbrains.kotlinx:kotlinx-coroutines-android", version.ref = "coroutines" }
kotlinx-coroutines-test = { module = "org.jetbrains.kotlinx:kotlinx-coroutines-test", version.ref = "coroutines" }
kotlinx-serialization-json = { module = "org.jetbrains.kotlinx:kotlinx-serialization-json", version.ref = "serialization" }
okhttp = { module = "com.squareup.okhttp3:okhttp", version.ref = "okhttp" }
jsoup = { module = "org.jsoup:jsoup", version.ref = "jsoup" }
coil-compose = { module = "io.coil-kt:coil-compose", version.ref = "coil" }
quickjs-android = { module = "app.cash.quickjs:quickjs-android", version.ref = "quickjs" }
junit = { module = "junit:junit", version.ref = "junit" }
rhino = { module = "org.mozilla:rhino:1.7.15" }
androidx-test-junit = { module = "androidx.test.ext:junit", version.ref = "androidxTestJunit" }
androidx-test-espresso = { module = "androidx.test.espresso:espresso-core", version.ref = "espresso" }

[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
kotlin-android = { id = "org.jetbrains.kotlin.android", version.ref = "kotlin" }
kotlin-jvm = { id = "org.jetbrains.kotlin.jvm", version.ref = "kotlin" }
kotlin-serialization = { id = "org.jetbrains.kotlin.plugin.serialization", version.ref = "kotlin" }
kotlin-compose = { id = "org.jetbrains.kotlin.plugin.compose", version.ref = "kotlin" }
ksp = { id = "com.google.devtools.ksp", version.ref = "ksp" }
```

`settings.gradle.kts`：

```kotlin
pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories { google(); mavenCentral() }
}
rootProject.name = "r-novel-android"
include(":app", ":novel-core", ":novel-data")
```

`gradle.properties`：

```properties
org.gradle.jvmargs=-Xmx3g -Dfile.encoding=UTF-8
android.useAndroidX=true
kotlin.code.style=official
android.nonTransitiveRClass=true
```

`:novel-core/build.gradle.kts` 要点：

```kotlin
plugins {
    `java-library`
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
}
java { toolchain { languageVersion = JavaLanguageVersion.of(17) } }
kotlin { jvmToolchain(17) }
dependencies {
    api(libs.kotlinx.coroutines.core)
    api(libs.kotlinx.serialization.json)
    implementation(libs.okhttp)
    implementation(libs.jsoup)
    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.rhino)
}
// 让单测直接读取仓库根 fixtures 下的两套夹具（跨 TS/Kotlin 共用同一批 JSON）
sourceSets.test {
    resources.srcDir("../../../fixtures/rule-conformance")
    resources.srcDir("../../../fixtures/txt-conformance")
}
tasks.test {
    useJUnit()
    systemProperty("fixtures.dir", "../../../fixtures/rule-conformance")
    systemProperty("txtFixtures.dir", "../../../fixtures/txt-conformance")
}
```

`:app/build.gradle.kts` 要点：

```kotlin
plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ksp)
}
android {
    namespace = "com.rnovel.reader"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.rnovel.reader"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    buildFeatures { compose = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    buildTypes {
        release { isMinifyEnabled = true; isShrinkResources = true; proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro") }
    }
}
dependencies {
    implementation(project(":novel-core")); implementation(project(":novel-data"))
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui); implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.ui.tooling.preview); debugImplementation(libs.androidx.compose.ui.tooling)
    implementation(libs.androidx.activity.compose); implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose); implementation(libs.androidx.navigation.compose)
    implementation(libs.androidx.room.runtime); implementation(libs.androidx.room.ktx)
    ksp(libs.androidx.room.compiler)
    implementation(libs.androidx.datastore.preferences)
    implementation(libs.kotlinx.coroutines.android); implementation(libs.kotlinx.serialization.json)
    implementation(libs.okhttp); implementation(libs.jsoup); implementation(libs.coil.compose)
    implementation(libs.quickjs.android)
    testImplementation(libs.junit); androidTestImplementation(libs.androidx.test.junit)
    androidTestImplementation(libs.androidx.test.espresso); androidTestImplementation(libs.androidx.compose.ui.test.junit4)
}
```

`:novel-data/build.gradle.kts` 要点：插件 `com.android.library`（`android-library`）+ `kotlin-android` + `ksp`；`namespace = "com.rnovel.data"`、`compileSdk = 35`、`minSdk = 26`；依赖 `project(":novel-core")`、Room（runtime / ktx / ksp compiler）、DataStore Preferences、coroutines-android、serialization-json；`ksp { arg("room.schemaLocation", "$projectDir/schemas") }` 并把生成的 `schemas/` 提交到 Git。

`proguard-rules.pro` 至少保留：kotlinx.serialization 的 serializer（`-keepattributes *Annotation*, InnerClasses`、`-keepclassmembers class **$$serializer { *; }` 等按官方规则）、QuickJS 类与其 JNI 方法、jsoup 不混淆。Room/OkHttp 自带 consumer rules。

> 版本说明：以上是 2026-12 的一组兼容基线。若 Android Studio 建议升级，允许小版本更新 AGP/Kotlin，但**同一里程碑内不要跨大版本**；升级后跑一遍 `:novel-core:test` 与空壳启动即可。QuickJS 依赖若 Maven Central 拉不到，M0 首日按 §5.4 备选方案处理，不要卡住后续。

### 2.5 AndroidManifest 与资源（精确要求）

```xml
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET"/>
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE"/>
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE"/>
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC"/>
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>
    <uses-permission android:name="android.permission.WAKE_LOCK"/>

    <application
        android:name=".RNovelApp"
        android:allowBackup="false"
        android:fullBackupContent="false"
        android:dataExtractionRules="@xml/data_extraction_rules"
        android:networkSecurityConfig="@xml/network_security_config"
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:supportsRtl="true"
        android:theme="@style/Theme.RNovel">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:launchMode="singleTask"
            android:configChanges="orientation|screenSize|keyboardHidden|uiMode"
            android:windowSoftInputMode="adjustResize">
            <intent-filter>
                <action android:name="android.intent.action.MAIN"/>
                <category android:name="android.intent.category.LAUNCHER"/>
            </intent-filter>
            <!-- 接收系统分享/打开 .txt -->
            <intent-filter>
                <action android:name="android.intent.action.VIEW"/>
                <category android:name="android.intent.category.DEFAULT"/>
                <data android:mimeType="text/plain"/>
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND"/>
                <category android:name="android.intent.category.DEFAULT"/>
                <data android:mimeType="text/plain"/>
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND_MULTIPLE"/>
                <category android:name="android.intent.category.DEFAULT"/>
                <data android:mimeType="text/plain"/>
            </intent-filter>
        </activity>
        <service
            android:name=".download.DownloadService"
            android:exported="false"
            android:foregroundServiceType="dataSync"/>
        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="${applicationId}.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data android:name="android.support.FILE_PROVIDER_PATHS" android:resource="@xml/file_paths"/>
        </provider>
    </application>
</manifest>
```

- `res/xml/network_security_config.xml`：`<base-config cleartextTrafficPermitted="true">` + 系统信任锚（554/1491 个真实书源是 `http://`，必须允许明文；不装用户 CA 绕过校验）。
- `res/xml/data_extraction_rules.xml`：`cloud-backup` 与 `device-transfer` 的 `exclude domain="root" path="."`（数据由用户主动导出）。
- `res/xml/file_paths.xml`：`<files-path name="exports" path="r-novel/exports/"/>`（分享导出包用）。
- 不需要 `READ/WRITE_EXTERNAL_STORAGE`；所有外部文件走 SAF `ACTION_OPEN_DOCUMENT` / `ACTION_OPEN_DOCUMENT_TREE` / `ACTION_CREATE_DOCUMENT`。
- 所有用户可见文案放 `res/values/strings.xml`（中文），不散落硬编码（原型里的演示文案照抄成正式文案）。

### 2.6 验收（M0 第 0 步）

`./gradlew :app:assembleDebug` 通过；真机安装启动显示底部 3 个 tab（书架 / 书源 / 我的）空态；`./gradlew :novel-core:test` 可运行。

---

## 3. 架构与编码约定

### 3.1 分层

```
Compose Screen ──► ViewModel（StateFlow<UiState>，Intent 函数）──► Repository（suspend）
                                                                     ├─► Room DAO / DataStore / LocalFiles
                                                                     └─► :novel-core 引擎（SearchService / OnlineBook / RuleEngine / BundleCodec / NovelParser）
平台适配（app 模块）：OkHttp 配置、QuickJS、SAF、通知、前台服务、网络监听、亮度/常亮
```

- 单向数据流（UDF）：UI 只读 `UiState`、只调 `ViewModel.onXxx()`；ViewModel 不持有 `Context`（Application 上下文只放在 Repository/Container）。
- 协程调度：
  - Room / DataStore / 文件读写：`Dispatchers.IO`（Room suspend DAO 自带 IO 调度）。
  - 规则引擎与解析：`Dispatchers.Default`（CPU 密集）；**网络并发搜索 / 下载在 `Dispatchers.IO`**。
  - Compose 状态更新：`viewModelScope`（Main）。
  - 禁止在 Main 线程做网络、文件、正则回溯、QuickJS 执行。
- 取消：所有长任务（搜索、检测、批量导入、下载）接受 `Job` 取消；页面离开/点击取消立即中断在途请求（OkHttp `Call.cancel()` 绑定 `CancellationSignal` 或在协程取消时取消）。
- 时间与 id：时间戳统一毫秒 `System.currentTimeMillis()`；笔记 id 用 `java.util.UUID.randomUUID().toString()`（与桌面一致）；书源 id = `sha1Hex(bookSourceUrl.trim().toLowerCase()).take(12)`（与 TS `sourceIdFor` 一致）；在线书伪路径 = `online://<sourceId>/<sha1(bookUrl.trim()).take(16)>`（与 `onlinePath.ts` 一致）。
- 错误处理：`:novel-core` 定义 `RuleError(kind, message)` / `UnsupportedRuleError` / `JsSandboxError` / `HttpError(kind, status)`；UI 层映射为中文提示（见 §5.2 表），不把堆栈暴露给用户。
- 日志：`android.util.Log` 统一 tag（`RNovel:<领域>`）；书源检测/搜索失败保留最近 300 字符错误信息入库。

### 3.2 导航与页面

单 Activity（`MainActivity`）。使用 Navigation Compose，路由表：

| 路由 | 页面 | 备注 |
|---|---|---|
| `shelf` | 书架（tab 1） | 启动默认；底部 3 tab 仅在顶层显示 |
| `sources` | 书源搜索（tab 2） | 顶部有「管理」进 `sourceManage` |
| `profile` | 我的（tab 3） | 数据导入导出、历史、离线下载管理等入口 |
| `reader/{bookKey}` | 阅读页 | 沉浸式：隐藏系统栏与底部 tab；可带 `chapter` query 或从进度恢复 |
| `catalog/{bookKey}` | 目录 | 从阅读页呼出菜单进入；页面栈式右滑进入/退出 |
| `download/{bookKey}` | 离线下载 | 从目录右上或阅读菜单缓存进 |
| `notes` | 笔记列表 | 可带 `bookKey` 过滤 |
| `sourceManage` | 书源管理 | 含普通态/批量态（同屏状态切换，不新路由） |
| `history` | 阅读历史 | 我的页进入 |
| `bundleResult` | 导入/导出结果 | 用参数/共享 VM 传摘要，不传大 JSON |

- 返回键规则：阅读页先关设置面板 → 再关呼出菜单 → 再回书架；目录返回回呼出菜单（若由菜单进入）；其余页面正常 pop。
- 启动行为：**每次冷启动固定进书架 tab（不自动打开上次阅读页）**；书架顶部「继续阅读」卡片恢复上次阅读进度（`books` 按 `updated_at` 最大且 `chapter_index >= 0` 的书）；桌面设置里的 `restoreOnStartup` 只影响桌面端，App 不读取也不改写它。
- 顶部状态栏：全局 `enableEdgeToEdge()`；普通页用 `Scaffold` + `WindowInsets.systemBars`；阅读页隐藏系统栏（`WindowInsetsControllerCompat.hide(systemBars())`，`BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE`），点屏幕/返回手势重新显示系统栏的时机：呼出菜单显示时恢复系统栏（与原型一致：阅读页无状态栏，呼出菜单显示状态栏）。
- 方向：MVP 只支持竖屏阅读；`android:screenOrientation` 不锁死（允许旋转但阅读分页按宽高重算缓存）；若时间紧可先锁 portrait，在 M4 评估。

### 3.3 手写 DI 容器（`AppContainer`）

```kotlin
class AppContainer(app: Application) {
    val db = AppDatabase.build(app)                       // Room
    val files = LocalFiles(app.filesDir)                  // r-novel/ 目录管理
    val settings = SettingsStore(app)                     // DataStore
    val httpPool = SourceHttpPool()                       // 每书源 OkHttp 客户端 + CookieJar
    val sourceRepo = SourceRepository(db.sourceDao(), files.sourceFile())
    val shelfRepo = ShelfRepository(db, files, settings)
    val searchService = SearchService(sourceRepo, httpPool)
    val online = OnlineBookService(sourceRepo, files, httpPool)
    val downloader = DownloadManager(db.downloadTaskDao(), files, online, notifier)
    val bundles = BundleService(db, files, settings, sourceRepo)
}
```

初始化顺序：创建 files 子目录 → 打开 Room → 加载 DataStore → 安装 `JsEngine` 工厂（`QuickJsEngine`）→ 创建各 Repo → 若存在未完成的下载任务，在用户回到 App 后提示/恢复（见 §7.6）。所有依赖显式传构造参数，不用反射/注解 DI。

### 3.4 组件与样式约定

- 间距只取 8pt 栅格：`4 / 8 / 12 / 16 / 20 / 24 / 32 dp`；可点击目标最小 48×48dp（图标本身 22–24dp，按钮 36–44dp）。
- 圆角：卡片 12–16dp；胶囊 999dp；阅读器呼出菜单与设置面板、目录卡片外的阅读浮层**必须直角（0）且无阴影、无蒙层**（设计稿 §8.1.1 / §8.1.2）。
- 非阅读页（书架/搜索/书源/我的/目录之外）沿用浅色 chrome，不随阅读主题变化：`bg #FAF7F1`、`card #FFFFFF`、`ink #2C2620`、`ink2 #6B6156`、`ink3 #9A8F82`、`accent #B54A2A`、`accentSoft #F6E3D9`、`accentDeep #9A3B1F`、`line #EDE5D8`、`green #3E7D59`、`amber #C98A2B`。字体用系统 `sans-serif`（`FontFamily.Default`）。
- 阅读主题页（阅读页 / 呼出菜单 / 设置面板 / 目录）只用 `ReaderTheme` 语义 token（§6.7），**禁止**在这些 composable 里写 `Color(0x...)` 或复用 chrome 色。

---

## 4. 数据层规格

### 4.1 本地目录（与桌面端缓存布局逐字节对齐）

根目录 = `context.filesDir/r-novel/`。布局必须与桌面端 `offlineStore.ts` / `onlineCache.ts` 一致，这样 bundle 里的缓存路径在两端可直接互认：

```
filesDir/r-novel/
  novel-books/<原文件名>.txt                         # 导入的 TXT 原文（重名自动加 " (2)"）
  offline-cache/<sourceId>/<hash16>/manifest.json    # OfflineManifest v1（字段同 packages/host/src/offline/offlineStore.ts）
  offline-cache/<sourceId>/<hash16>/done.log         # 每行一个已完成章节序号
  offline-cache/<sourceId>/<hash16>/ch-000012.txt    # 离线正文，段落以 "\n\n" 分隔（6 位零填充）
  online-cache/<sourceId>/<hash16>/toc.json          # {v:1, fetchedAt, tocUrl, chapters:[{index,title,url}]}
  online-cache/<sourceId>/<hash16>/ch-0.txt          # 在线正文（段落以 "\n" 分隔，读入时过滤空行）
  exports/                                           # 待分享/保存的数据包临时文件
  imports/                                           # 导入解压临时目录（启动时清空）
  book-sources.json                                  # 书源快照 {v:1, items:[...]}（原子写，供导出/检查）
```

- `<sourceId>` 只允许 `[a-zA-Z0-9_-]`；`<hash16>` 为 16 位小写 hex；用 `parseOnlinePath` 的规则反解，不接受任意路径（防目录穿越）。
- `manifest.json` 字段与桌面 `OfflineManifest` 保持一致（`v:1, sourceId, sourceName, bookUrl, bookTitle, author, tocUrl, tocFetchedAt, chapters, totalChapters, createdAt, updatedAt, range?, failed?`）。
- 所有 JSON 写盘用「写 `.tmp` + `rename` 原子替换」；`done.log` 追加写需串行（Android 上多协程同时 append 同一文件同样可能丢行）。
- 启动清理：`imports/` 整个清空；`exports/` 中超过 24 小时的文件删除；`online-cache/<sourceId>` 对应书源已删除时保留到「清理缓存」由用户清（或清缓存时一并清）。

### 4.2 Room 实体与 DDL（v1）

约定：列名 snake_case；JSON 字段用 TEXT 存字符串（kotlinx.serialization 编解码）；`book_key` 是 App 内书架唯一键。

**`books`**

| 列 | 类型 | 约束 / 说明 |
|---|---|---|
| `id` | INTEGER | PK AUTOINCREMENT（Room 内部 id） |
| `book_key` | TEXT | NOT NULL UNIQUE：`local:<bookId>` / `pending:<sha1(title\|author)>` / `online://<sourceId>/<hash16>` |
| `format` | TEXT | NOT NULL：`local` / `online` |
| `title` | TEXT | NOT NULL |
| `author` | TEXT | NOT NULL DEFAULT '' |
| `file_name` | TEXT | 本地书相对文件名（`novel-books/` 下）；未绑定文件为 NULL |
| `source_path` | TEXT | 从数据包导入时桌面端原始 `filePath`（仅展示/重新匹配用） |
| `source_id`, `book_url`, `toc_url`, `cover_url`, `intro`, `kind`, `last_chapter` | TEXT | 在线书元信息（本地书除 cover/intro 外为 NULL） |
| `word_count` | INTEGER | NOT NULL DEFAULT 0 |
| `total_chapters` | INTEGER | NOT NULL DEFAULT 0 |
| `chapter_index` | INTEGER | NOT NULL DEFAULT -1（-1=未开始） |
| `scroll_ratio` | REAL | NOT NULL DEFAULT 0 |
| `chapter_ratios_json` | TEXT | NOT NULL DEFAULT '{}'：`{ "章节序号": 0~1 }` |
| `read_chapters_json` | TEXT | NOT NULL DEFAULT '[]'：升序去重整数数组 |
| `toc_fetched_at` | INTEGER | 在线目录抓取时间（毫秒） |
| `added_at`, `updated_at` | INTEGER | NOT NULL，毫秒 |
| `extra_json` | TEXT | NOT NULL DEFAULT '{}'：扩展字段（书源/封面等未知信息） |

索引：`INDEX(updated_at)`、`INDEX(format)`、`INDEX(source_id)`、`INDEX(file_name)`。

**`chapters`**（本地 TXT 导入时写入全部章节；在线书写入目录元数据，正文走缓存文件）

| 列 | 类型 | 说明 |
|---|---|---|
| `book_id` | INTEGER | PK 之一；FK → books(id) ON DELETE CASCADE |
| `idx` | INTEGER | PK 之一；0 基 |
| `title` | TEXT | 章节标题 |
| `content` | TEXT | 本地书：整章正文（`\n` 分段）；在线书：NULL |
| `url` | TEXT | 在线章节地址 |
| `word_count` | INTEGER | 净字数（去空白），本地书与桌面 `countWords` 一致 |
| `cached_path` | TEXT | 可选：离线/在线缓存相对路径 |
| `fetched_at` | INTEGER | 在线正文最近缓存时间 |

主键：`PRIMARY KEY(book_id, idx)`；索引：`INDEX(book_id)`（Room 主键前缀已覆盖，可省）。

**`sources`**（列表/筛选用派生列 + 完整原文 `raw_json`）

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | TEXT | PK：`sha1Hex(bookSourceUrl.trim().lowercase()).take(12)` |
| `name`, `url` | TEXT | NOT NULL：`bookSourceName`、`bookSourceUrl`（去尾部 `/`） |
| `group_name` | TEXT | NOT NULL DEFAULT ''：`bookSourceGroup` |
| `enabled` | INTEGER | NOT NULL DEFAULT 1 |
| `search_url` | TEXT | NOT NULL DEFAULT '' |
| `charset` | TEXT | 可空 |
| `custom_order` | INTEGER | NOT NULL DEFAULT 0 |
| `added_at` | INTEGER | NOT NULL |
| `last_check` | INTEGER | 最近检测时间 |
| `last_check_ok` | INTEGER | 0/1 |
| `last_check_message` | TEXT | 最近检测信息（截 300 字） |
| `fail_streak` | INTEGER | NOT NULL DEFAULT 0 |
| `dead_at` | INTEGER | >0 即失效 |
| `dead_reason` | TEXT | 失效原因 |
| `raw_json` | TEXT | NOT NULL：完整书源对象（未知字段原样保留，导出/规则引擎读取都从此反序列化） |

索引：`INDEX(group_name)`、`INDEX(dead_at)`、`INDEX(enabled)`、`INDEX(custom_order)`。
写入规则：新增/导入/更新/检测都用 `raw_json` 为主更新派生列；`enabled/added_at/last_check*/fail_streak/dead*` 规则与桌面 `BookSourceStore` 完全一致（同 id 更新时保留这些运行态字段）。

**`notes`**

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | TEXT | PK，UUID |
| `book_key` | TEXT | 可空：关联 books.book_key（未匹配到书时为空） |
| `book_path` | TEXT | NOT NULL：桌面端 `bookPath` 语义（导入时保留原值；App 新建时为导出用路径 `novel-books/<fileName>`） |
| `book_title` | TEXT | NOT NULL |
| `chapter_title` | TEXT | NOT NULL |
| `chapter_index` | INTEGER | NOT NULL |
| `paragraph_index` | INTEGER | NOT NULL（段落序号，定义见 §6.8） |
| `quote` | TEXT | NOT NULL，截断到 4000 字符 + `…` |
| `text` | TEXT | NOT NULL DEFAULT ''，截断到 5000 字符 + `…` |
| `created_at`, `updated_at` | INTEGER | NOT NULL |

索引：`INDEX(book_key)`、`INDEX(updated_at)`。

**`history`**

| 列 | 类型 | 说明 |
|---|---|---|
| `kind` | TEXT | PK 之一：`local` / `online` |
| `ref` | TEXT | PK 之一：本地为展示/导出用 `filePath`（`source_path` 优先，否则 `novel-books/<fileName>`）；在线为 `online://...` |
| `book_key` | TEXT | 可空，反查 books |
| `title`, `author` | TEXT | NOT NULL DEFAULT '' |
| `chapter_index`, `total_chapters` | INTEGER | NOT NULL DEFAULT 0 |
| `last_read_at` | INTEGER | NOT NULL |
| `source_id`, `source_name`, `book_url` | TEXT | 在线书元信息 |

主键：`PRIMARY KEY(kind, ref)`；索引：`INDEX(last_read_at)`。每端最多保留 1000 条/类（与桌面 `HISTORY_MAX_PER_KIND` 一致）。

**`download_tasks`**

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | INTEGER | PK AUTOINCREMENT |
| `book_key` | TEXT | NOT NULL |
| `book_title` | TEXT | NOT NULL |
| `mode` | TEXT | NOT NULL：`unread` / `all` / `custom` |
| `from_idx`, `to_idx` | INTEGER | NOT NULL；0 基含端点 |
| `total` | INTEGER | NOT NULL：范围章数 |
| `done` | INTEGER | NOT NULL DEFAULT 0 |
| `failed_json` | TEXT | NOT NULL DEFAULT '{}'：`{ "章节序号": "错误信息" }`，最多 200 条 |
| `status` | TEXT | NOT NULL：`queued` / `running` / `paused` / `completed` / `failed` / `cancelled` |
| `created_at`, `updated_at` | INTEGER | NOT NULL |

索引：`INDEX(book_key)`、`INDEX(status)`。App 被杀后重启不自动跑任务：任务保持 `running`/`queued` 时在启动后标记为 `paused`，用户进入下载页点「继续」恢复（Android 后台限制下更可预期）。

**`bookmarks`**（M4）

| 列 | 类型 |
|---|---|
| `id` INTEGER PK AUTOINCREMENT、`book_key` TEXT、`chapter_index` INTEGER、`paragraph_index` INTEGER、`note` TEXT、`created_at` INTEGER |

Room 只保留 schema v1；`exportSchema = true` 且 `schemas/` 目录提交到 Git；首次发版前无迁移。任何表结构改动只加列（带默认值）并写 `Migration`，禁止 destructive 迁移上线后使用。

### 4.3 DataStore（App 设置）

文件名 `r_novel_prefs`（Preferences）。所有值单键存储：

| 键 | 类型 | 默认 | 范围 / 说明 |
|---|---|---|---|
| `settings.fontSize` | Int | **19** | 14–28，步进 1（sp） |
| `settings.fontFamily` | String | `songti` | `songti` / `heiti` / `kaiti` / `system`（映射见 §4.4） |
| `settings.lineHeight` | Float | **1.8** | 5 档：1.4 / 1.6 / 1.8 / 2.0 / 2.2（对应 紧凑/较紧/标准/较松/宽松） |
| `settings.paragraphSpacing` | Float | **0.8** | 5 档：0.4 / 0.6 / 0.8 / 1.0 / 1.2（em，对应同上标签） |
| `settings.letterSpacing` | Float | **0.04** | 5 档：0 / 0.02 / 0.04 / 0.06 / 0.08（em，App 独有） |
| `settings.pageMarginDp` | Int | **24** | 5 档：16 / 20 / 24 / 28 / 32（dp，App 独有；标签 窄/较窄/中/较宽/宽） |
| `settings.theme` | String | `parchment` | `parchment` / `paper` / `green` / `night` / `black` |
| `settings.pageAnim` | String | `cover` | `cover` / `slide` / `scroll` / `none`（`sim` 仿真列 M5，首版不出现） |
| `settings.tapTurnEnabled` | Boolean | true | 点击左右区域翻页开关 |
| `settings.volumeKeyPage` | Boolean | false | 音量键翻页 |
| `settings.showChapterTitle` | Boolean | true | 阅读页顶部章节名 |
| `settings.showStatusBar` | Boolean | true | 阅读页底部状态栏（共享字段，映射见 §4.4） |
| `settings.autoNight` | Boolean | false | 跟随系统深色模式自动切夜间 |
| `settings.keepScreenOn` | Boolean | true | 阅读时保持常亮 |
| `settings.brightnessFollowSystem` | Boolean | true | 随系统亮度 |
| `settings.brightness` | Float | 0.5 | 0.0–1.0（内存/DataStore 均可，退出阅读页恢复系统亮度） |
| `settings.wifiOnlyDownload` | Boolean | true | 仅 Wi-Fi 下载 |
| `legacy.settingsRaw` | String | `""` | 导入数据包时原始 `novelReader.settings` JSON（保留桌面独有字段，导出时合并回去） |

App 独有字段（`letterSpacing`、`pageMarginDp`、`pageAnim`、`tapTurnEnabled`、`volumeKeyPage`、`showChapterTitle`、`autoNight`、`keepScreenOn`、`wifiOnlyDownload`）**不写进** `novelReader.settings`，导出时写到独立键 `novelReader.appSettings`（见 §4.4）；桌面端 `dataBundle.ts` 的 `mergeState` 会原样保留其它 `novelReader.*` 键（已核对源码），不会干扰其设置解析。

### 4.4 与桌面端设置字段的映射（重要）

桌面 `packages/core/src/settings.ts` 的 `normalizeSettings` 只认识自己的字段，App 若直接把 `parchment` 或新键写进 `novelReader.settings`，桌面会丢失/覆盖。规则：

**导出到 `novelReader.settings` 时**：以 `legacy.settingsRaw` 解析出的 JSON 为底（无则空对象），仅覆盖下列共享字段，其余桌面字段（`shortcutPrev/Next`、`widthRatio`、`province`、`term`、`festival`、`uiFontSize`、`contentWidth` 等）**原样保留**：

| App 设置 | 写入 `novelReader.settings` | 说明 |
|---|---|---|
| `fontSize` | `fontSize`（Int，px） | 同值 |
| `fontFamily` | `fontFamily` | 同名 id：`songti/heiti/kaiti/system` |
| `lineHeight` | `lineHeight`（Float） | 同值（桌面允许 1.2–2.8） |
| `paragraphSpacing` | `paragraphSpacing`（Float） | 同值（桌面 clamp 0–2） |
| `showStatusBar` | `showStatusBar`（Boolean） | 同值 |
| `theme` | `theme` | **必须映射**：`parchment→sepia`、`paper→beige`、`green→green`、`night→dark`、`black→dark` |

**导入 `novelReader.settings` 时**：整段原始 JSON 存 `legacy.settingsRaw`；按下表映射进 App 设置：

| 桌面值 | App 值 |
|---|---|
| `fontSize` | 取整并 clamp 到 14–28 |
| `fontFamily` | 识别 `songti/heiti/kaiti/system`；`yahei`→`heiti`；`fangsong` 及其余回退 `songti` |
| `lineHeight` | clamp 到 1.4–2.2 后吸附最近的 5 档 |
| `paragraphSpacing` | clamp 到 0.4–1.2 后吸附最近的 5 档 |
| `showStatusBar` | 取 Boolean（缺失保持默认 true） |
| `theme` | `sepia→parchment`；`beige/white/xuan/blue/未知→paper`；`green→green`；`dark→night`（`black` 为 App 独有，桌面会变 `dark`，往返有损）；`province/term/festival` 非 App 主题 → `paper` |

**导出 `novelReader.appSettings`**（v1/v2 都带，旧端忽略未知键）：

```json
{
  "v": 1,
  "letterSpacing": 0.04,
  "pageMarginDp": 24,
  "pageAnim": "cover",
  "tapTurnEnabled": true,
  "volumeKeyPage": false,
  "showChapterTitle": true,
  "autoNight": false,
  "keepScreenOn": true,
  "wifiOnlyDownload": true
}
```

导入时若存在 `novelReader.appSettings` 且 `v==1`，逐字段合并覆盖；不存在则保持本机默认。

### 4.5 书籍标识与 `book_key`

- **本地书指纹（fingerprint.v1）**：
  ```
  head64 = sha1Hex(文件前 65536 字节原始字节)
  bookId = sha1Hex( fileSize.toString() + "|" + fileName + "|" + head64 )   // 小写 hex，40 位
  book_key = "local:" + bookId
  ```
  `fileName` 只取 basename（不含路径），保留扩展名与全角字符。
- **占位书**（从数据包导入但本机没有 TXT）：`book_key = "pending:" + sha1Hex(title + "|" + author).take(20)`；`file_name = NULL`；UI 显示「待导入文件」并可点选文件绑定（§8.5）。绑定成功后重算指纹并更新 `book_key`（同时迁移 notes/history 关联）。
- **在线书**：`book_key = onlineKey(sourceId, bookUrl)`（与桌面 `onlinePath.ts` 完全一致），`format=online`，`file_name=NULL`。
- 书架去重：本地按 `book_key`；导入桌面 v1 数据包时按 `filePath` 匹配已有 `source_path` 或文件名/书名作者匹配。

### 4.6 合并语义（bundle 导入，必须幂等）

与桌面 `mergeState` + `BookSourceStore.importText` 一致：

| 数据 | 合并键 | 规则 |
|---|---|---|
| 书架 | `book_key`（跨端先按指纹/书名作者/进度匹配绑定，§8.5） | 导入端覆盖同键条目；本端独有保留；同时写 progress 字段（`chapterIndex/scrollRatio/chapterRatios/readChapters`） |
| 笔记 | `id` | 同 id 导入端覆盖；截断 quote 4000 / text 5000 |
| 历史 | `(kind, ref)` | 同键取 `lastReadAt` 较大的；每类保留最新 1000 条 |
| 书源 | `id` | 同 id：规则体以导入端为准，但**保留本端** `enabled/addedAt/lastCheck*/failStreak/dead*`（与 `BookSourceStore.importText` 相同） |
| 设置 | 字段级 | 共享字段按 §4.4 覆盖；桌面未知字段合并进 `legacy.settingsRaw`；不导入 `novelReader.cachePath`、`novelReader.legacyLibraryPrompted`、`novelReader.libraryPath` |
| 缓存 | 相对路径 | 导入端覆盖同路径文件，本端其他文件保留 |
| 连续导入两次 | — | 结果完全一致（幂等）；用脚本单测覆盖 |

---

## 5. 书源规则引擎（Kotlin）开发规格

移植原则：**逐个 TS 文件 1:1 对应 Kotlin 文件**，先照语义直译，不做“顺手优化”；每个模块的差异由 `fixtures/rule-conformance` 决定。把 TS 源码当规格书，遇到 TS 里的边界判断必须同样保留。

### 5.1 文件对照与移植顺序

| 顺序 | TS 源（`packages/core/src/`） | Kotlin 目标（`com.rnovel.core`） | 说明 |
|---|---|---|---|
| 1 | `util/hash.ts` | `util/Hash.kt` | md5Hex、hmacHex(sha1/md5/sha256)、sha1Hex、base64Encode/Decode（UTF-8；decode 失败返回空串语义与 TS 对齐） |
| 3 | `rules/entities.ts` | `rules/Entities.kt` | 命名实体 + 数字实体解码、`collapseSpace`（`[\s\u00a0\u3000]+`→单空格并 trim） |
| 4 | `rules/url.ts` | `rules/Url.kt` | 绝对/相对/协议相对/`../` 解析；失败返回空串，不抛异常 |
| 5 | `rules/jsonPath.ts` | `rules/JsonPath.kt` | 子集：`$.a.b`、`a.b`、`[0]`、`[-1]`、`[*]`、`..key`、`['key']`、`["key"]`、切片 `[0:2]`；不支持过滤表达式（抛 `JsonPathError`） |
| 6 | `rules/html.ts` | `rules/Html.kt` | 用 jsoup 解析；`HtmlNode` 适配层提供 `text/ownText/innerHtml/outerHtml/attr`；保留 `nodeText` 语义：后代文本拼接、`<br>` 换行、块级标签之间补 `\n`、`own=true` 只取直接文本子节点 |
| 7 | `rules/css.ts` | `rules/Css.kt` | 先 `normalizeLegadoSelector`（`class.x→.x`、`id.x→#x`、`tag.h5→h5`、`a@b` 逐级下降），再用 jsoup `Selector.select`；`//`、`/html` 开头抛不支持 |
| 8 | `rules/evalRule.ts` | `rules/EvalRule.kt` | 核心入口，规则见 §5.2 |
| 9 | `rules/sandbox.ts` + `sandbox-polyfill.js` | `rules/Sandbox.kt` + `sandbox/JsEngine.kt` + `resources/sandbox-polyfill.js` | 见 §5.4 |
| 10 | `http.ts`、`online/sourceHttp.ts` | `online/SourceHttp.kt` | OkHttp 实现同语义：每源 CookieJar、同一源重定向 ≤5 跳并收集 Set-Cookie、超时、8MB 上限、编码嗅探、`{{baseUrl}}` header 插值 |
| 11 | `online/searchUrl.ts` | `online/SearchUrl.kt` | `URL, {method,body,headers}` 选项、`@js:`/`<js>`、`[[表达式]]` 内联脚本、`{{key}}/{{page}}/{{baseUrl}}`、缺 key 自动追加 `key=`、相对 URL 按 `bookSourceUrl` 补全 |
| 11 | `online/ruleApply.ts` | `online/RuleApply.kt` | 搜索页解析：HTML 节点逐项或 JSON 列表逐项求值；缺 title/bookUrl 丢弃；每源最多 50 条；结果按 bookUrl 去重；`resultKey` = `(title+"|"+author)` 去除所有空白并小写；`relevanceScore` 排序同 TS；`cleanIntro` 截 120 字 |
| 12 | `online/onlineBook.ts` | `online/OnlineBook.kt` | `fetchToc`（最多 20 页目录、最多 5000 章、支持 `nextTocUrl` 与 JSON 目录）、`fetchChapter`（`nextContentUrl` 最多 5 页、`contentToParagraphs`、标题用 `ruleContent.title` 或回退）、空正文抛 Unsupported |
| 13 | `online/searchService.ts` | `online/SearchService.kt` | 并发 6、单源超时 10s、结果总数上限 1000、防抖批量回传、暂停/取消、失败回写 `failStreak`/`deadAt`（阈值 2，成功清零） |
| 14 | `onlinePath.ts` | `online/OnlinePath.kt` | `onlineKey/bookHash/isOnlinePath/parseOnlinePath`（`SHA1(trim(bookUrl)).take(16)`） |
| 15 | `bookSource.ts` | `model/BookSource.kt`、`source/BookSourceStore.kt` | 书源模型、`normalizeSource`、`parseSourceText`、启停/导入/导出/检测回写 |
| 16 | `encoding.ts` | `txt/TextEncoding.kt` | BOM(UTF-8/UTF-16LE/BE) → 严格 UTF-8（出现 U+FFFD 即失败）→ GB18030 回退；与 `decodeBuffer` 同序 |
| 17 | `novelParser.ts` | `txt/NovelParser.kt` | 分章规则见 §6.2；标题提取/作者提取/字数统计/告示与目录块过滤逐条照搬 |

> `packages/core` 还有 `settings.ts` 的节日/省份主题等桌面专属逻辑，App 不移植（设置只保留 §4.4 共享字段 + App 独有字段）。

### 5.2 `EvalRule` 求值顺序（必须完全一致）

函数签名（Kotlin）：

```kotlin
data class RuleContext(
    val bookUrl: String? = null,
    val html: String? = null,
    val json: JsonElement? = null,
    val node: HtmlNode? = null,
    val baseUrl: String,
    val key: String? = null,
    val page: Int? = null,
    val book: Map<String, String>? = null,
    val sourceName: String? = null,
    val http: SandboxHttp? = null,
    val vars: Map<String, String> = emptyMap(),
)
suspend fun evalRule(rule: String?, ctx: RuleContext, depth: Int = 0): List<String>
suspend fun evalRuleOne(rule: String?, ctx: RuleContext, depth: Int = 0): String
suspend fun evalRuleList(rule: String?, ctx: RuleContext): RuleListResult // Html(nodes) | Json(items)
```

单条候选规则处理顺序（与 `evalRule.ts` 逐条对齐）：

1. **`a||b` 兜底**：按顶层 `||` 切分（尊重引号与 `()`/`[]` 嵌套），前一段有非空结果即返回；全部失败抛出最后一个错误（`UnsupportedRuleError` 等）；全部空返回空 list。
2. **`{{...}}` 插值**（`interpolate`）：表达式支持 `key`、`page`、`baseUrl`、`bookUrl`、`{{$.jsonpath}}`、`{{book.xxx}}`、`{{source.name}}`、`{{vars 里的键}}`；未知变量原样保留；`{{@@规则}}` 在当前节点/JSON 上递归求值（深度 ≤3）。
3. **`##正则##替换` 后处理**：按 `##` 切分，`pattern = parts[1]`、`replacement = parts[2..]` 以 `##` 拼回（`##pattern##` 无替换=删除）；用 Kotlin `Regex(pattern).replace(value, replacement)`；非法正则不影响原值（保留原字符串）；`$1` 反向引用要支持（Kotlin 里用 `Regex.replace` 时注意 `$` 转义等价）。
4. **`@js:` / `<js>…</js>`**：整段作为脚本送 `Sandbox`；输出非空后再过第 3 步正则；捕获到「暂不支持」→ `UnsupportedRuleError`，其他脚本异常 → `RuleError('js')`。
5. **XPath 拒绝**：规则以 `@xpath:`、`//`、`/html` 开头 → `UnsupportedRuleError`。
6. **提取后缀**：规则末尾 `@text`、`@ownText`、`@html`、`@href`、`@src`、`@attr=xxx`（属性名 `[A-Za-z0-9_:-]+`）。先剥离后缀再做选择器求值；`@href`/`@src` 经 `resolveUrl(baseUrl, attr)`；`@html` 用 innerHtml；`@text`/默认用 `nodeText(node).trim()`。
7. **裸规则**：`href|src|html|ownText`（不带 `@`）与 `text` 取当前节点对应内容（等价于后缀为空时对当前节点取值）。
8. **前缀/内容类型**：`@css:` 强制 CSS；`$` 开头或 `@json:` 强制 JSONPath（忽略 html/node）；无前缀时按上下文选择（与 TS 相同：有 json 且无 html/node → JSONPath；否则 HTML/CSS；既有 json 又有 html 时按规则是否像路径判断）。
9. **空值与剪裁**：结果列表每项 `trim()` 后过滤空字符串；`evalRuleOne` 取第一个。

**错误类型**（`RuleErrorKind`）：`unsupported` / `syntax` / `empty` / `network` / `js`。UI 映射：

| kind | 用户文案（书源检测/阅读失败提示） |
|---|---|
| `unsupported` | 「暂不支持该规则：<message>」；书源列表展示「暂不支持」标签 |
| `network` | 「网络请求失败（<host 或超时>）」 |
| `syntax` | 「规则语法错误」 |
| `js` | 「脚本执行失败」 |
| `empty` | 「解析结果为空（可能站点改版或源已失效）」 |

### 5.3 HTML/CSS/JSONPath 实现细节

- jsoup 解析：`Jsoup.parse(html, baseUrl)`（容错解析与浏览器接近）；`HtmlNode` 保留父子关系。注意 jsoup 会把 `<script>/<style>` 内容作为 DataNode，`nodeText` 遍历时**跳过** script/style（与 TS 解析器行为一致，需在夹具中固化）。
- `nodeText`：文本节点原样拼接；`<br>` 输出 `\n`；块级标签集合与 TS 的 `BLOCK_FOR_TEXT` 保持一致（移植时直接复制集合）；递归子节点后若块级且结果不以 `\n` 结尾补 `\n`；不做空白折叠（折叠由上层 `collapseSpace`/`trim` 负责）。
- CSS 选择器直接用 jsoup 的 `Selector.select(rootElement, selector)`；已知 jsoup 比 TS 的 `css.ts` 能力更强（如 `:nth-child`、属性选择器），这是允许的超集，任何差异以夹具为准；若选择器非法抛 `CssSyntaxError`→`RuleError('syntax')`。
- 列表规则默认 `@css:`/`@json:`：`evalRuleList` 在 HTML 模式下返回节点列表（不是文本），按 `evalRule` 同规则拆前缀与兜底；JSON 模式返回数组元素或对象列表。
- JSONPath 仅支持 TS 子集（见 §5.1），过滤表达式 `[?(@.x)]` 抛 `JsonPathError` → `syntax/unsupported`（按 TS 归类保持一致，写入夹具）。

### 5.4 QuickJS 沙箱（方案 A 最大技术风险，M0 第 1 天 spike）

**架构（避免把 Android AAR 拖进纯 JVM core）**

- `:novel-core` 定义接口：

```kotlin
interface JsEngine : AutoCloseable {
    /** 执行脚本并返回最后表达式的字符串化结果（null/undefined → ""） */
    fun evaluate(script: String, timeoutMs: Int): String?
}
fun interface JsEngineFactory { fun create(): JsEngine }
object JsEngines {                      // 全局注入点，App 启动时安装 QuickJS 工厂
    fun install(factory: JsEngineFactory) { ... }
}
```

- 所有 `java.*`/全局对象由 **同一份 `sandbox-polyfill.js`** 建立（放 `novel-core/src/main/resources/`，TS 的 `sandbox.ts` 默认实现是它的写法参照）。JS 里只调用一个 host 回调 `__hostCall(name, argsJson)` 同步返回字符串，由 `JsSandboxRunner`（core，负责占位符重放）与 `HostBridge`（Kotlin 实现 md5/base64/hmac/timeFormat/random 等）处理。
- 执行模板（`JsSandboxRunner` 生成）：
  ```js
  (function () {
    /* sandbox-polyfill.js 内容：定义 sandbox 作用域对象（key/page/baseUrl/result/book/source/console/java/globals） */
    var __scope = createSandboxScope(<optsJson>);
    with (__scope) {
      return eval(<JSON.stringify(userScript)>);
    }
  })()
  ```
  `__hostCall` 在 `:app` 的 `QuickJsEngine` 里通过 QuickJS 的 Java interface / native 绑定注册；名字必须与 polyfill 对齐。
- **占位符 + 重放**（与 `runJsScriptDefault` 语义相同）：
  1. `JavaBridge.ajax(url)`：命中缓存返回缓存文本；未命中记录 pending 并返回 `""`；`connect` 视为 ajax 记录。`ajaxAll` 与 `getString` 按 TS 默认实现直接返回 `""`（不记录 pending）。
  2. 每轮执行完，若 `pending` 非空，取前 **20** 个 URL 并发请求（每 URL 超时 10s，失败记空串缓存），再重跑脚本；最多 **3** 轮。
  3. `timeoutMs`：单次脚本执行默认 **5000ms**（规则配置可放宽至 10000ms）；由引擎中断实现（见下）。总规则耗时上限 = 3 轮 × 5s + 网络时间，搜索单源 10s 超时会兜底取消。
- **`java.*` 支持清单**（与 `sandbox.ts` 一致）：
  - 支持：`ajax`、`ajaxAll`、`connect`、`put`、`get`、`log`、`md5Encode`、`md5Encode16`（md5 的 8–24 位）、`base64Encode`、`base64Decode`、`encodeURI`、`HMacHex(algo, data, key)`（含 sha256 → SHA-256，含 md5 → MD5，否则 SHA-1）、`HMacBase64`、`timeFormat(ms, fmt)`（`yyyy/MM/dd HH:mm` 默认）、`random(n=1000)`、`getString`（返回 ""）。
  - 明确不支持（抛 `JsSandboxError("暂不支持: java.xxx")`）：`base64DecodeToByteArray`、`androidId`、`downloadFile`、`importScript`、`webView`、`startBrowser`、`startBrowserAwait`、`getWebViewUA`、`htmlFormat`、`strToBytes`、`bytesToStr`、`hexDecodeToString`、`hexEncodeToString`、`t2s`、`s2t`、`toast`。
  - 全局：`key`、`page`、`baseUrl`、`result`（初始空串）、`book`（map）、`source.{bookSourceName,getKey,getVariable,setVariable}`、`console.log`、JSON 列表项标量字段作为全局（合法标识符且不与已定义全局冲突）；`globalThis` 指向沙箱本身。
- **QuickJS 选型与 spike（M0 第 1 天，半天内出结论）**：
  - 首选 `app.cash.quickjs:quickjs-android:0.9.2`（Maven Central）；能 `evaluate`、支持注册 Java 回调即可。
  - 备选 1：JitPack 的 `com.github.taoweiji.quickjs:quickjs-android`（确认版本与 ABI）。
  - 备选 2：把官方 QuickJS（`quickjs.c` 等，MIT）用 NDK/CMake 打进 `:app`，自己 JNI 暴露 `evaluate` + 一个 host 回调 + interrupt handler；包体约增 1.5–2 MB/ABI。
  - **必须验证三件事**：① 能注册同步 host 回调（`__hostCall` 返回 String）；② 能中断/超时死循环（`JS_SetInterruptHandler` 或等价能力）；③ 异常信息能带回 Kotlin（变成 `JsSandboxError`）。若首选库缺 ② 或 ③，直接切备选 2，不要等。
  - 线程：每个并发 worker 持有自己的 `JsEngine`（`ThreadLocal` 池或每次新建——QuickJS context 创建开销约毫秒级，先每次新建、测试慢再池化）；JS 执行不跨线程。内存上限建议 32 MB/实例（如库支持）。
- **JVM 测试**：`novel-core` 的 sandbox 测试用 Rhino 实现 `JsEngine`（`testImplementation rhino`），或在 CI 里用真机 instrumented 测试跑 QuickJS 的 `sandbox-smoke`；两者都必须通过同一批 `sandbox` 用例。Rhino 仅测试用，不进 APK。

### 5.5 网络层（OkHttp）

每个书源一个逻辑客户端（`SourceHttpPool`）：**共享同一个基础 OkHttpClient 的连接池/线程池**，用 `baseClient.newBuilder().cookieJar(源独立 jar).build()` 派生（不要给 1491 个源各建独立连接池）。CookieJar 按域名在内存中存，并持久化到 `filesDir/r-novel/cookies.json`（导出数据包不包含 cookie）：

| 参数 | 值 |
|---|---|
| connectTimeout | 10s |
| readTimeout / writeTimeout | 15s |
| callTimeout | 单次搜索/检测 10s（检测 12s）；正文 15s；`nextContentUrl` 每页独立 15s |
| 重定向 | 手工跟随（`followRedirects(false)`），最多 5 跳；每跳把 `Set-Cookie` 写入该源 jar；Location 相对地址解析 |
| 默认请求头 | `User-Agent` **默认与桌面端 `http.ts` 完全一致**（`Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36`）——移动 UA 常让站点返回不同 HTML 导致现有书源规则失配，MVP 不启用移动 UA；`Accept: text/html,application/json,application/xhtml+xml,*/*;q=0.8`；`Accept-Language: zh-CN,zh;q=0.9,en;q=0.6`；书源 `header` JSON 最终覆盖（`{{baseUrl}}` 替换为 `bookSourceUrl`） |
| body | 非空且未设置 Content-Type 时默认 `application/x-www-form-urlencoded` |
| 响应体积 | 默认上限 **8 MB（8×1024×1024 字节）**（`maxBytes`），超出抛 `HttpError('tooLarge')` |
| 解码 | 顺序照搬 `http.ts` 的 `decodeBody`：`书源 charset（opts.charset）` → `Content-Type charset=` → 前 4KB HTML `<meta charset=>`（三者取第一个非空，`gb2312/gbk/gb18030→gb18030`、`utf8→utf8`）；取到的名字不是 UTF-8 时按该名字 `TextDecoder.decode`（失败再走嗅探）；否则/为空/为 UTF-8 时走 `decodeBuffer`（BOM → 严格 UTF-8 → GB18030 兜底） |
| 错误分类 | `badUrl / timeout / abort / network / http / tooLarge`（保持同名）；HTTP 4xx/5xx 抛 `HttpError('http', status)`，429/503 由下载器识别为限流 |
| 线程 | OkHttp 异步回调转 `suspendCancellableCoroutine`，协程取消时 `call.cancel()` |

### 5.6 搜索与在线书籍

- **搜索**（`SearchService.search(keyword, page, opts)`）：
  - 参与源 = `enabled && deadAt == null`；按 `customOrder` 升序、`bookSourceName` 中文排序（同列表页顺序）。
  - 并发 6 个 worker；单源超时 10s；每源最多 50 条；全局最多 1000 条（超出置 `truncated`）；结果按 `resultKey` 聚合，同书保留「书源顺序更靠前」的那条（并发回流顺序不影响最终结果）；排序先按 `relevanceScore(标题, 关键词)`，再按源顺序。
  - 单源失败：记录错误计入 `failStreak`（`ok=false`）并抛出错误列表；**解析结果为空不算失败**（与桌面一致）；成功则清零并自动恢复失效。一次搜索结束**只写盘一次**。
  - 批量回传：每 8 个源或结束时通过 `onBatch` 回传新增结果，UI 流式展示。
  - 取消：协程取消 → 取消所有在途 OkHttp 请求；搜索页离开自动取消。
- **检测书源**（对齐桌面 `checkBookSources`）：关键词固定 **「我的」**，`buildSearchRequest(source, "我的", 1)` → `fetchForSource(timeoutMs=12000)` → `parseSearchPage`；请求成功且解析无异常 → `ok=true`（命中 0 条也算成功，message 为「可请求, 但未命中结果」）；异常 → `ok=false`，message 为错误文本。并发 6（桌面为串行，App 可并发但结果语义相同），完成后一次性 `recordResults`（`failStreak+1`，达到 2 置 `deadAt`；成功清零并恢复）。检测不修改 `enabled`。
- **在线书**：
  - 搜索「加入书架」：先插入 `books`（`format=online`, `book_key=onlineKey(...)`, `total_chapters=0`），再后台抓目录写 `chapters` 与 `online-cache/<sourceId>/<hash16>/toc.json`，更新 `total_chapters/toc_fetched_at`；抓目录失败提示但保留书架条目（可重试）。
  - 打开结算/目录：若 `toc.json` 存在且新鲜（`now - tocFetchedAt < 10 分钟` 且 `total_chapters>0`）直接用缓存；用户下拉「刷新目录」强制重抓。
  - 读正文：先查 `online-cache` 的 `ch-<idx>.txt`（离线缓存若有则优先读 `offline-cache` 的 `ch-XXXXXX.txt`）；无则 `fetchChapter`（`maxPages=5`），写缓存并回写 `chapters.fetched_at/cached_path`。
  - 换源：保留书名/作者与当前章进度；新源搜索结果同名书加入书架后，按旧进度比例映射新章号 = `round(oldProgress * (newTotal - 1))`，夹到合法范围；若正文抓取失败回退到该源第一章最近可读章。
  - 书源删除/失效后，已加入书架的在线书仍可读已缓存章节；未缓存章节提示「书源已失效/已删除，可换源或离线缓存」。
- **搜索结果 UI 状态**：搜索中显示「已启用 N 个源」进度；完成后状态行「命中 M 个源」；底部/顶部 toast 可取消；空结果区分「全部源失败（可查看失败列表）」与「无匹配」。

### 5.7 书源规范化、导入与存储

- `normalizeSource(raw, now)` 与 TS 完全一致：`bookSourceUrl` 必须 `^https?://`，去尾部 `/`；`bookSourceName` 空则用 URL；`header` 非字符串→`""`；`enabled` 缺省 true；`searchUrl` 非字符串→`""`；`customOrder` 非数字→0；`addedAt` 缺省 now；`failStreak` 取非负整数；`deadAt>0` 保留；`deadReason` 截 300；`ruleSearch/ruleToc/ruleContent/ruleBookInfo` 为对象则保留。**其余未知字段全部保留**（raw_json 原样）。
- `parseSourceText(text)` 容错顺序：整体 JSON（数组或 `{items|bookSources|data|sources:[...]}` 包裹）→ 去整行 `//` 注释再解析 → 扫描平衡 `{...}` 对象逐个 parse → 全部失败返回空 + 错误。导入结果统计 `added/updated/skipped/errors/total`；同一批中同 id 只取第一个；无效源计入 skipped（例：URL 不是 http/https）。
- 导入入口：粘贴文本、SAF 选文件（`.json`/`.txt`）、剪贴板、系统分享（若为 JSON 文本则提示导入书源）。导入完成刷新列表并显示摘要。
- 导出：`BookSourceStore.exportText(ids)` 去除运行态字段（`lastCheck/lastCheckOk/lastCheckMessage/failStreak/deadAt/deadReason`）后输出 `JSON.stringify(items, null, 2)`；批量导出为所选子集。
- 「检测全部」默认范围 = 启用且未失效源；批量态另有「检测所选」。

### 5.8 跨端一致性夹具（已随仓库提交，直接消费/扩展）

两套夹具在仓库根 `fixtures/`，**TS 端测试与此后 Kotlin 单测读取同一批 JSON**：

| 目录 | 用途 | TS 执行器（已接入 `npm test`） | 当前用例数 |
|---|---|---|---|
| `fixtures/rule-conformance/` | 规则求值 / 列表 / `@js` 沙箱 / `{{}}` 插值 | `apps/vscode/scripts/test-rules-conformance.js` | 48 |
| `fixtures/txt-conformance/` | 编码识别（BOM/UTF-8/GB18030）+ TXT 分章 | `apps/vscode/scripts/test-txt-conformance.js` | 12 |

- 文件为单个用例对象或对象数组；每条须有全局唯一 `id` 与 `kind`（`eval` / `interpolate` / `evalList` / `sandbox` / `encoding` / `parser`）。完整字段说明与示例见 `fixtures/README.md`。
- 错误类型归一化（两端一致）：`UnsupportedRuleError` / 消息含「暂不支持」→ `unsupported`；`JsonPathError` / `CssSyntaxError` → `syntax`；其余脚本异常 → `js`。
- TS 端：`npm test` 已包含两条；也可单独 `npm run test:conformance`。
- Kotlin 端：`:novel-core` 的 `src/test` 读取同一目录（注意配置 `src/test/resources` 或系统属性指向 `../../../fixtures/rule-conformance` 与 `../../../fixtures/txt-conformance`，见 §2.4）；`RuleConformanceTest` / `TxtConformanceTest` 参数化逐条执行，断言语义与 TS 执行器一致（`values` / `value` / `error` / `kind` / `count` / `httpRequests`，解析用例只比较期望中出现的字段）。
- 当前规则夹具覆盖：CSS 选择与 legado 链式选择器、相对/协议相对 URL、`@attr`/`@text` 等后缀、HTML 实体、`##regex##` 删除/捕获/非法正则、`||` 兜底（含跳过 XPath）、`{{@@}}` 嵌套模板、JSONPath（通配/递归/负索引/显式前缀优先/过滤不支持）、`@js`（encodeURI / md5 / base64 / 多语句 / return / ajax 重放 / 不支持 API / 异常）、列表规则（HTML / JSON / 显式 JSON）、`sandbox`（java.* / ajax 重放请求序列 / 越权拒绝）、插值（key/page/book/source/未知保留）、编码 5 种、分章 7 组（重复标题 / 伪标题 / 英文与特殊标记 / 目录块剔除 / 结束标记 / 前言元信息）。`fixtures/README.md` 有完整协议说明。
- 继续补充（M0）：从现有 `apps/vscode/scripts/test-rules-*.js`、`test-js-sandbox.js`、`test-parser.js` 尚未迁入的边界用例再迁一批（至少覆盖现有断言 80%）；新增品类只往两个目录加 JSON，不改执行器协议。
- **golden 差分测试**（M0）：从真实书源挑 20–30 个（CSS / JSON / `@js` / 相对 URL / GBK / 分页目录），保存脱敏后的静态 HTML 快照到 `fixtures/rule-golden/<sourceId>/`（不要带 cookie/个人信息，不要放进 `android-samples`），TS 与 Kotlin 单测各自输出 JSON 结果比对；M0 验收一致率 ≥98%，差异逐条登记原因。
- 门禁：改规则引擎必须同时改夹具，`npm test` 与 `./gradlew :novel-core:test` 两侧全绿；同一 `id` 的期望只存在一份（在 `fixtures/` 中），不允许两端各写一套。

---

## 6. 本地 TXT 与阅读器规格

### 6.1 导入流程（TXT / 分享 / 文件夹）

1. 入口：书架右上「+」→「从文件导入」「从文件夹导入」「接收分享」；系统分享/打开 `.txt` 直接进入导入确认页（多个文件 `SEND_MULTIPLE` 逐个处理）。
2. 读取：通过 `ContentResolver.openInputStream(uri)` 读字节（上限 100 MB，超出提示；读流带取消）；编码识别（§5.1 第 16 项）→ 文本。
3. 解析：`NovelParser.parse(text, path, encoding)`（见 §6.2）；若识别为无章节文本（chapters 为 0 或 1 且无标题匹配）仍导入整本作为一章「正文」，不拒绝导入。
4. 文件落盘：复制原始字节（**保留原始编码字节**，不要转码后存）到 `novel-books/<清理后的文件名>.txt`（碰撞自动加 ` (2)`、` (3)`；文件名去掉非法字符 `\ / : * ? " < > |`，最长 80 字符，保留 `.txt`）。
5. 落库（单事务）：插入 `books`（`file_name`、指纹 `book_key`、`title` 来自解析 `bookTitle` 或文件名去扩展名、`author`、`total_chapters`、`word_count`、`added_at/updated_at`）+ 批量插入 `chapters`（每条含 `content/title/word_count`）。
6. 重复检测：若计算出的 `book_key` 已存在，弹窗「已在书架：更新进度 / 重新导入 / 取消」；文件名相同但内容不同（指纹不同）视为新书。
7. 进度 UI：解析大文件在 IO/Default 异步执行，显示「解析中…」进度（可按文件数/已读字节）；完成后 toast「已导入《书名》共 N 章」并刷新书架。
8. 文件夹导入：`OpenDocumentTree` 获取目录 URI，遍历支持的 `.txt`（递归一层或全部 `.txt`，优先简单遍历），显示「发现 N 个 TXT 文件」确认后逐个导入；每个失败单独记录不阻断其余。
9. 失败：编码无法解码/文件为空/读流异常 → 明确中文错误；已复制但解析失败时清理目标文件，不留脏数据。

### 6.2 分章规则（必须与 `novelParser.ts` 逐条一致）

- 中文标记：`第[\s\d零一二三四五六七八九十百千两]+[章回卷节部篇]`；特殊：`序章|楔子|引子|尾声|终章|后记|番外篇?`（后接空白/《/「/【/结尾）；英文：`^(chapter|vol|volume)\s*\.?\s*[\divxlc]+`（忽略大小写）。
- 正文引用排除：`第X章` 后紧跟 `的是在和与里中被把向从到这其该` 之一不算标题；「篇/部/卷」为从严组：长度 ≤24 且不含 `，。`，否则不算；其它组排除以 `。` 结尾的行；标题总长 ≤60。
- 重复标题剔除（站点导出的标题后重复行）：行首缩进更深（`rawIndent` 统计半角/全角空白各计 1）或同编号（`chapterKey`，去空白）或标题文字相同 → 跳过该行，不开启新章。
- 结束标记行（`（本章完）` 等 6 种，含全角/半角括号与方括号）丢弃。
- 空章合并：连续 ≥5 个无正文章节的行块视为目录页，整块丢弃；正文内 `\n{3,}` 折叠为 `\n\n` 并 trim；`wordCount` = 去空白后的字符数；`preface` = 第一章前的行；书名/作者从 `《...》` / 前言中的 `作者[:：]` 提取（`deriveTitleAuthor` 逻辑照搬），否则取文件名去扩展名、作者为空。
- 单元测试：把 `apps/vscode/scripts/test-parser.js` 的输入/期望迁入 fixtures；再补「第202章的内容很有趣」「第一篇…结束」「GBK 文件」「UTF-16 BOM」等用例。

### 6.3 阅读页布局与测量

尺寸（dp，除注明外；屏幕宽度 `W`，可用高度 `H`）：阅读页沉浸式隐藏系统栏，内容使用全屏安全区（处理 `displayCutout`，用 `WindowInsets.displayCutout` 顶部/底部 padding）。

```
┌─ 顶部章节栏：高 44dp（返回按钮 32dp + 章节名小字 11.5sp，居中/自适应）
│   ↕ 8dp（栏底留白，正文标题上边距 8 → 小字与大标题合计间距 16dp，原型标 16px）
├─ 正文区域（可翻页或滚动）：
│   左右内边距 pageMarginDp（默认 24dp）；底部内边距 16dp（保证正文不压状态栏）
│   大标题（章名）+ 正文：fontSize（默认 19sp）、lineHeight（默认 1.8）、
│   paragraphSpacing（默认 0.8em）、letterSpacing（默认 0.04em）
├─ 底部状态栏（showStatusBar=true 时）：高 36dp
│   细进度条（2dp，左右 24dp 对齐正文）+「第 N 章 · 本章 X 字」+ 百分比
└─ 无叠层页码（已移除）
```

- 正文字体：`fontFamily` 映射 Android 字体——`songti → FontFamily.Serif`，`heiti/system → FontFamily.SansSerif`，`kaiti → FontFamily("KaiTi", FontFamily.Serif)`（Android 多数设备无楷体，自动回退 `serif`，设置卡片仍显示楷体名称；**不内置字体文件**，M5 可评估打包开源楷体）。
- 段落：`content` 按 `\n` 拆分，过滤空行；每段作为一个 `Paragraph`（`TextStyle` + `LineHeightStyle`）。段间距 `paragraphSpacing em` 通过给段落间插入 `\n` 或 `Spacer` 实现——**必须统一在分页算法里计算**：推荐用 `Paragraph` 拼 `AnnotatedString`，段间用 `ParagraphStyle` + `SpanStyle` 不可直接做段距，故按段测量、在页内逐段排版（每段独立 `TextLayoutResult`，段与段之间加 `paragraphSpacing * fontSizePx` 像素），分页时按段行推进。
- **分页算法**（翻页模式）：
  1. 输入：正文段落列表、可用宽 `maxW = screenW - 2*pageMarginDp`、可用高 `maxH = H - topArea - bottomArea - 16dp`、字号/行距/字距/字体/段距。
  2. 用 `TextMeasurer`（Compose）逐段 `measure(AnnotatedString(段文本), TextStyle(...), constraints = Constraints(maxWidth = maxW, maxHeight = Constraints.Infinity))` 得到每段总行数；逐行二分测量不可行时用 `TextLayoutResult.getLineEnd(line)`/`getLineTop` 求每行高度（行高由 `lineHeight` 决定，可直接按 `lineHeight * fontSizePx` 计算；段内每行高度一致，首行与后续行可用 `TextLayoutResult` 校准）。
  3. 按「段 → 行」贪心装入页：当前页剩余高度不足一行则开新页；最后一段剩余字不换段拆开，直接 `getLineEnd` 取当前行末尾字符切分（页与页之间无缝衔接）。
  4. 输出：每页起止「段序号 + 段内字符偏移」的 `PageBreak` 表；缓存 key = `bookKey|chapterIdx|fontSize|lineHeight|letterSpacing|paragraphSpacing|fontFamily|pageMarginDp|maxW|maxH`，LRU（内存 8 章，或按章节）。同章设置变更即失效重算。
  5. 首屏同步：打开章节时仅算第一页并显示（对长章也很快）；其余页用 `Dispatchers.Default` 异步算完并更新总页数（保证状态栏百分比不闪跳，加载中显示缓存进度）。
  6. 进度换算：`scrollRatio = (pageIndex + 0.0) / pageCount`（页模式）或 `LazyListState` 的滚动比例（滚动模式）；`chapterRatios[idx]` 仅在用户在该章滚动/翻页后写入；`books.chapter_index/scroll_ratio` 在翻页/滚动停顿 600ms 防抖写库，`updated_at` 同步更新；退出阅读页强制落盘一次。
- **滚动模式**（`pageAnim=scroll`）：`LazyColumn` 逐段显示，章节内滚动；底部状态栏百分比 = `(当前可见段索引 + 1) / 总段数` 或滚动偏移比例；到章底继续滚自动下一章（`LazyColumn` 跨章 loading 不做，先做「滚到底回弹/章节结束提示」或显示「下一章」按钮；MVP 用「滑到末尾出现下一章入口/自动加载下一章」二选一，推荐自动加载下一章为下一个 LazyList item，复杂度可控则做，否则退回按钮）。
- **阅读设置一级 / 二级面板**（严格按原型 `app-05`、`app-05b`~`app-05e`）：
  - 一级面板内容：亮度（滑条 + 随系统/护眼两个开关；护眼 = 临时叠加暖色滤镜，可用 `Window`/overlay 实现；护眼开关只作用于阅读页）；字号 `− 19 +` + 「字体与间距 ›」；主题 5 圆点（顺序：羊皮纸/米黄/夜间/省电/护眼，默认羊皮纸；**原型里的「更多」圆点不实现**）；快捷入口 3 个（翻页方式 / 显示设置 / 更多设置）。
  - 二级面板（四个）：字体与间距（4 条 5 档滑条 + 4 字体卡片，选中=透明底+2px `accentDeep` 边框+`accentDeep` 粗体+勾；卡片用对应字体渲染文字）；翻页方式（**覆盖 / 平移 / 滚动 / 无** 4 项，`仿真` 不显示）；显示设置（显示章节标题、显示状态栏、跟随系统自动夜间、保持屏幕常亮）；更多设置（音量键翻页、点击左右区域翻页两个开关 + 点击区域三段示意，中间「呼出菜单」默认高亮）。
  - 切换与动画：一级出现自底部滑入 260ms ease-out，消失下滑 240ms；一级 → 二级：一级下滑 240ms（同帧开始），二级上滑 260ms；二级 → 一级：二级下滑 240ms，一级上滑 260ms；点面板外区域：二级→一级、一级→关闭阅读面板（视当前层级），点击面板内空白不关闭。用 `AnimatedVisibility`/`AnimatedContent` + `slideInVertically`，不要用带 scrim 的 `ModalBottomSheet`。面板无圆角（`RoundedCornerShape(0.dp)`）、无阴影、背景 `panelGrad` 横跨屏幕底部；全屏透明的点击捕捉层放在面板外区域（`pointerInput` 检测点击坐标不在面板内则关闭；不要拦截面板内滚动/滑条）。
- **呼出菜单**（点阅读区中心 / 点击区域模式）：顶部书名栏（返回、书名/作者、换源胶囊；高 84dp = 状态栏 36 + 内容区 48，顶栏与底部面板同色 `panelGrad`，无圆角无阴影）+ 底部面板（三行：章节进度标签；上一章/胶囊滑条/下一章同一行；6 个功能圆钮：目录/设置/笔记/缓存/换源/夜间·日间，统一样式：`ctrlBg` 圆 + `ctrlInk` 图标 + `panelSub` 文字，**无常亮主入口**）。上滑入 240ms、下滑出 220ms；`Box` 覆盖层直接覆盖在阅读内容上，**不得改变正文 Measurement 约束**（不要用 `Column` 顶/底占位挤压正文）。呼出时显示系统栏，收起时恢复沉浸。
- **目录页**（`catalog/{bookKey}`）：整页跟随主题（`paper` 背景、`panelGrad` 进度卡、`ctrlBg` 开关/排序胶囊、`rowSel` 当前行、`accentSolid` 左条/当前标签、`readerFoot` 图例）。功能：进度卡、只看未读开关（保留当前章）、正序/倒序、章节三态（未读 `readerInk`；已读 `readerSub`+`readerIcon` 勾；当前 `rowSel` + 加粗 `accentDeep` + 左条 + 实底「当前」标签 `accentSolid`/`onAccent`）、点击章节回阅读页、顶部下载入口、返回呼出菜单。列表用 `LazyColumn`，`key = idx`；1500+ 章流畅；进入时自动滚到当前章（`scrollToItem(currentIndex - 3)`）；slide 转场 260ms 右进 / 220ms 右出。
- 长按选字：正文包 `SelectionContainer`，自定义 `TextToolbar`（复制 / 摘录 / 写笔记）：摘录取选中文本（≤4000 字）与所在段落索引；写笔记弹底部编辑框（原文引用 + 想法输入，≤5000 字），保存到 `notes` 并在当前段落显示淡下划线/标记。笔记锚点：`paragraphIndex` = 正文按 `\n` 分段后（去空行前还是后？统一：**按显示段落索引，即过滤空段后的序号**）该段在文章段落列表中的 0 基下标；`chapterIndex` 存章节序号、`chapterTitle` 存章节标题快照。
- 历史/进度：进入章节即将该章加入 `read_chapters`（立即写库，防抖 ≤ 800ms；使用 `onChapterShown` 语义与桌面一致）；读到最后一章 `chapter_index == total_chapters-1` 且已滚到底（或显示末章）显示「已读完 · 共 N 章」；`chapter_index == -1` 为「未开始」；正在读为「读到 X / N 章」。

### 6.4 设置离散档位与默认值

| 控件 | 5 档值（从低到高） | 默认 | 档位标签 |
|---|---|---|---|
| 页边距 `pageMarginDp` | 16 / 20 / 24 / 28 / 32 | 24 | 窄 / 较窄 / 中 / 较宽 / 宽 |
| 行距 `lineHeight` | 1.4 / 1.6 / 1.8 / 2.0 / 2.2 | 1.8 | 紧凑 / 较紧 / 标准 / 较松 / 宽松 |
| 段间距 `paragraphSpacing` | 0.4 / 0.6 / 0.8 / 1.0 / 1.2 em | 0.8 | 同上 |
| 字距 `letterSpacing` | 0 / 0.02 / 0.04 / 0.06 / 0.08 em | 0.04 | 同「段间距」 |
| 字号 `fontSize` | 14–28 sp，步进 1（滑条无级但不支持小数） | 19 | `−` / `+` 每次 ±1 |

滑条为 5 档离散滑动（`Slider(steps = 3)`），拖动结束即生效；拖动过程中面板外正文**实时预览**（设置项改变直接驱动 Reader 状态，无需点保存）。

### 6.5 主题与 token（实现对照，禁止写死颜色）

5 套主题全部通过 `ReaderTheme` token 提供（`CompositionLocalProvider(LocalReaderTheme provides theme)`）。下表是原型中已验证的精确值，**逐值照抄**：

| token | parchment 羊皮纸(默认) | paper 米黄 | green 护眼 | night 夜间 | black 省电 |
|---|---|---|---|---|---|
| `paper` | `#EFE0C0` | `#F6EFE0` | `#DDE8D2` | `#1B1917` | `#0B0B0A` |
| `readerInk` | `#3A2C18` | `#2B2520` | `#22301F` | `#D8CFBD` | `#CBC4B4` |
| `readerSub` | `#6E5A38` | `#6F6350` | `#52634C` | `#9A917F` | `#85806F` |
| `readerIcon` | `#6E5A38` | `#6F6350` | `#52634C` | `#9A917F` | `#85806F` |
| `readerFoot` | `#6E5A38` | `#6F6350` | `#52634C` | `#9A917F` | `#85806F` |
| `readerBarBg` | `#DCC9A2` | `#DCD0B8` | `#C3D3B4` | `#3A352E` | `#2A2825` |
| `readerBarFill` | `#8A3418` | `#A43E20` | `#2E5B36` | `#D08A5E` | `#C9714A` |
| `readerStatus` | `#4A3A22` | `#4A4136` | `#33422F` | `#C9C0AE` | `#B8B2A2` |
| `panelTop` / `panelBottom` | `#D0B78C` / `#C8AE82` | `#DCC8A2` / `#D4BE96` | `#BCCDAC` / `#B4C6A3` | `#33302A` / `#2B2822` | `#1F1E1B` / `#181715` |
| `panelInk` | `#2A1E0E` | `#2A2114` | `#1C2A19` | `#E8DFCB` | `#DDD5C3` |
| `panelSub` | `#574326` | `#57462F` | `#3F5239` | `#ADA28C` | `#9C9380` |
| `ctrlBg` | `#E4D1AB` | `#EFE3CC` | `#D4E0C6` | `#403A32` | `#292723` |
| `ctrlInk` | `#2A1E0E` | `#2A2114` | `#1C2A19` | `#EDE5D3` | `#E5DDCA` |
| `accentSolid` | `#8A3418` | `#A43E20` | `#2E5B36` | `#D08A5E` | `#D08A5E` |
| `accentDeep` | `#7A2F16` | `#8A3418` | `#234A2B` | `#E6A379` | `#E6A379` |
| `onAccent` | `#FFFFFF` | `#FFFFFF` | `#FFFFFF` | `#1F150E` | `#1F150E` |
| `trackBg` | `#B69C72` | `#C2AB82` | `#A2B591` | `#544C41` | `#3E3A34` |
| `knobBg` | `#F7EEDB` | `#FBF6EC` | `#F2F7EC` | `#E8DFCB` | `#DDD5C3` |
| `switchOff` | `#AE9670` | `#B7A480` | `#98AB87` | `#514A40` | `#3E3A33` |
| `switchKnob` | `#FFFFFF` | `#FFFFFF` | `#FFFFFF` | `#1F150E` | `#1F150E` |
| `divider` | `#BFA67B` | `#CDB88F` | `#A9BC98` | `#413B33` | `#2C2925` |
| `rowSel` | `#E1C8A8` | `#EBD6C5` | `#C5D4BC` | `#3C2D24` | `#2E2219` |

- 规则：面板无蒙层、无阴影、直角；按钮圆底用 `ctrlBg`；主文字/次文字对比度按设计稿 §8.1.2 验收；夜间主题下系统状态栏图标用浅色（`enableEdgeToEdge` 的 `SystemBarStyle` 跟随），light 主题用深色。
- 主题切换入口：设置面板主题圆点（5 个）与呼出菜单「夜间/日间」按钮。夜间按钮逻辑：若当前主题是 `night`/`black`，点按切回 `parchment`；否则切到 `night`。显示：`night/black` 时文案「日间」+ 太阳图标，否则「夜间」+ 月亮图标。`autoNight` 开启时，系统进入深色模式自动应用 `night`，回浅色恢复用户所选主题（不改写存储的 `settings.theme`）；手动点夜间/日间或选主题会关闭 `autoNight`。
- 阅读亮度：`window.attributes.screenBrightness` 设 0.0–1.0（`-1f` 表示随系统）；`brightnessFollowSystem` 时设 `-1f`；不申请系统权限；退出阅读页恢复 `-1f`；护眼开关对阅读内容加暖色叠加 `/ 降低色温`（简化：给阅读根布局叠半透明暖色层，夜间主题不叠加）。

---

## 7. 在线功能、书源管理与离线下载

### 7.1 搜索页（tab 2）

- 顶部搜索框（自动聚焦、IME 搜索键触发、可清空）；右侧「管理」进书源管理。
- 初始态：搜索历史（最多 20 条，存 DataStore 或内存，MVP 可只存最近 10 条）+ 简介提示。
- 搜索中：状态行「已启用 N 个源 · 已完成 x/N」+ 取消按钮；结果流式追加；搜索完成显示「命中 M 个源」。
- 结果卡：封面（Coil 加载，失败用书名首字生成色块封面，色块按原型 `--c1/c2` 规则或统一 `ctrlBg`）、书名、作者、分类/最新章、来源标签（同书多源合并后标签展示主源 + `共 N 源` 可选：**对齐桌面/设计：同书只留一条，来源数在角标展示**；若点击来源标签可展开来源列表，MVP 至少显示主源名称）、右侧「+ 书架 / 已加入」。
- 点击结果：进入在线书详情页或直接打开阅读页：推荐弹层/页面显示简介、目录预览，按钮「加入书架并阅读 / 仅阅读（预览，不加入书架）」；为控制范围，MVP 可简化为：点击卡片 → 若未加入书架则先异步抓目录并加入书架 → 打开阅读页（失败 toast）。**以「加入书架」为默认点击行为**，与原型 `+书架` 双按钮并存：卡片主区点击进详情，右侧按钮直接加入书架。
- 在线书详情（可选页面）：书名、作者、封面、简介、来源、最新章节、目录前 N 章（点开跳转）。若不做独立详情页则卡片直接「加入书架并打开阅读」，在 M2 验收。
- 空结果/全部失败：显示两个状态；失败列表可展开看到每个源的错误（截 100 字），提供「重试失败源」。

### 7.2 书源管理（`sourceManage`）

- 顶部：标题、数量统计「1491 个 · 已启用 1386 · 失效 14」（实时按 DB 计算，失效 = `deadAt != null`）、搜索框（名称/URL/分组模糊）。
- 分组 chips：横向滚动；第一项「全部」，随后按 count 降序取所有真实分组（`group_name` 去空），最后固定「失效」；选中分组过滤。原型里的「优质/念心/源仓库」是真实数据分组名的示例，实际动态生成。
- 列表项（`LazyColumn` + key=id）：名称（粗）、分组标签（`group_name`，空则不显示）、域名（`bookSourceUrl` 去掉协议取 host）、状态点 + 文案（可用/未检测/失效原因，如「连续失败 2 次，已自动停用」）、启用 `Switch`。点击项进入编辑（M2 可选：仅支持改名称/启用/分组；规则编辑可暂不支持，保留导入更新）；长按进入批量态并选中该项。
- 底部工具栏：`导入`、`新建`（M2：粘贴 JSON 或 URL 下载；MVP 导入优先）、`检测全部`（只测启用且未失效；显示进度与可取消）、`批量`。
- **批量态**（同屏状态 `batchMode`）：顶栏右侧「完成」退出并清空；副标题「已选 N 项 · 共 M 个」；每行左侧圆形勾选框（选中 `accentSolid` 实心 + 白勾；整行点击切换），隐藏启用开关；底部栏：
  - 信息行：「已选 N 项」+「全选 / 取消全选」（全部选中后切换文案）；
  - 操作行 6 项：**启用、停用、检测、分组、导出、删除**（删除警示红 `#B54A2A` 或更深，二次确认对话框：「将删除 N 个书源，不可恢复」）。
  - 分组：弹窗选择已有分组或输入新分组，批量写入 `bookSourceGroup`（`raw_json` 同步更新）。
  - 导出：将所选子集按 §5.7 导出文本，走 SAF `ACTION_CREATE_DOCUMENT`（默认名 `book-sources-YYYYMMDD.json`）或分享。
  - 操作完成后 toast 摘要并刷新列表；空选中时按钮禁用（全选可用）。
- 导入：弹窗/页面提供「从文件选择」「粘贴 JSON/文本」；SAF 可多选文件；调用同一解析器，结果为 `added/updated/skipped` 摘要；失败内容给出行/原因（最多 20 条）。
- 检测：单源检测（列表项菜单/编辑页）与检测全部；检测中每源状态更新（`lastCheck*`），完成 toast「检测完成：可用 X · 失效 Y · 新增失效 Z」；失效源自动从搜索排除。

### 7.3 在线缓存目录与清理策略

- 目录结构见 §4.1，完全复用桌面布局。
- 在线正文缓存为按需懒加载（读了才缓存）；`online-cache` 可在「我的 → 本地存储 → 清理在线缓存」整类清理或按书清理；`offline-cache` 只由用户主动下载产生，清理时需确认并说明「删除后需重新下载」。
- 删书架条目：删除 `books/chapters`（级联）+ 关联 `notes` 保留（仅清 `book_key` 关联，保留笔记数据）+ `history` 保留 + 删除该书的 `online-cache/<sourceId>/<hash16>` 与 `offline-cache/<sourceId>/<hash16>`（弹确认，文案说明连同离线缓存一并清理；若只移出书架保留缓存为可选增强，MVP 走一并清理）。本地 TXT 删除同时删除 `novel-books/<fileName>`。

### 7.4 离线下载 UI（`download/{bookKey}`）

- 页头：书名 + 已缓存 X / 总章 N + 占用空间。
- 范围选择：`未读章节（默认，跳过已读）`、`全部章节`、`自定义起止`（起止章号选择器）；显示将下载章数；「开始下载」主按钮。
- 方法：已缓存章数 = `offline-cache` 中实际存在且非空的 `ch-XXXXXX.txt` 数（真值以磁盘为准，不只看 done.log）；开始下载时范围 = 选定范围去掉已完成章；若已有进行中任务则按钮变为暂停/继续。
- 任务卡：状态（下载中/已暂停/已完成/已取消/已失败）、进度条（done/total）、当前章名、速度（章/秒，滑动窗口 30s）、剩余时间估算、失败章数（可点开看失败原因列表，提供「重试失败章」）、暂停/继续、取消。
- 底部提示：切后台仍继续（前台服务 + 通知）、仅 Wi-Fi 开关（默认开；非 Wi-Fi 自动暂停并说明）。
- 完成通知：「《书名》已缓存 N 章」，点击打开下载页/书籍；单章失败不影响其他章。

### 7.5 下载任务与「我的 → 离线下载」入口

- 入口：目录右上、阅读呼出菜单「缓存」、我的 → 离线下载。进入 `download/{bookKey}`；无书时显示「暂无下载任务」。
- 下载范围计算：`unread` = `0..total-1` 中不在 `read_chapters` 的章；`all` = 全部；`custom` = `[from,to]`（0 基含端点）。任务记录 `from_idx,to_idx,total`。

### 7.6 下载执行规格（对齐 `packages/host/src/offline/downloadService.ts`）

- 队列：全局同时最多 1 个下载任务（简单，避免多任务抢源）；每个任务内部并发 **3** 章。
- 源级节流（必须实现，否则整本下载会被站点 503 拦截）：同一书源维护 `SourcePacer`：
  - 基准间隔 0ms；正常不限速；
  - 被限流的章额外重试 **6** 次：每次重试回到 `gate()` 等冷却（不另加 sleep）；`rateAttempt > 6` 才判该章失败；
  - **精确算法（照搬 `SourcePacer`，不要用“每 20 章降 30%”的近似）**：
    - 状态：`interval = baseInterval(0)`、`floor = minInterval(1000)`、`nextAt = 0`、`blockedUntil = 0`、`streak = 0`、`incidents = 0`；同一书源的多个任务共用 pacer（按 `sourceId` 缓存，App 退出即重置）。
    - `gate()`：等待至 `now >= max(nextAt, blockedUntil)`（按 200ms 切片睡，保证暂停/取消 200ms 内生效）；放行时 `nextAt = now + interval`。
    - 成功 `reward()`：`streak++`；每第 8 章且 `interval > floor` → `interval = max(floor, round(interval * 0.75))`；每第 40 章 → `incidents = 0; floor = max(1000, floor - 100)`。
    - 限流 `penalize()`（429/503，或同类限流特征）：若 `now < blockedUntil`（3 个 worker 同时 503 属同一次）直接忽略；否则 `streak = 0; incidents++`；若 `incidents >= 3` → `incidents = 0; floor = min(3000, floor + 250)`；`next = if (interval > 0) interval * 2 else floor`；`interval = min(3000, max(floor, next))`；`blockedUntil = now + 4000`。
  - 普通失败重试：`attempt` 初始 0；失败后可恢复错误则 `attempt++`，等 `500 * attempt` ms（即先 500ms 再 1000ms），`attempt >= 2` 后不再重试；仅网络/超时/5xx 等可恢复错误重试，4xx 等不可恢复错误直接失败。
  - 连续 3 章最终因限流失败（`rateFailStreak >= 3`）→ 整个任务早停：状态 `failed`，错误信息「站点持续限流（HTTP 503/429），已停止下载。已下载的章节会保留，稍后再点下载会从断点继续。」；保留已下载章节不删除。
- 普通失败：网络错误/超时（单章 20s）/解析空，重试 2 次（间隔 500ms、1000ms）仍失败则记入 `failed_json` 并继续其他章（不阻断整本）；`failed_json` 最多 200 条。
- 断点续传：每章成功写入 `ch-XXXXXX.txt`（先写 `.tmp` 再 rename）+ 追加 `done.log`（串行写）；任务 `done/failed` 定期（每章/每 1s 批量）更新 DB；重启 App 后任务状态为 `running` 的改为 `paused`，用户点继续时跳过已存在章节文件。
- 前台服务：`DownloadService` `ForegroundServiceType.DATA_SYNC`；`startForeground` 通知渠道 `download`（低重要性，进度条 setOnlyAlertOnce）；通知内容「书名 · 第 X 章 · done/total」+ 取消 action（暂停可选）；Android 13+ 首次开始下载前申请 `POST_NOTIFICATIONS`（拒绝则仍可下载，通知不可见：在应用内保留进度并说明）。Android 15 `dataSync` 前台服务 6 小时限制：服务 `onTimeout` 时保存进度、暂停任务、停服务并通知「下载已暂停，点此继续」。
- 网络约束：`ConnectivityManager.NetworkCallback` 监听；`wifiOnlyDownload=true` 且当前非 Wi-Fi（`NetworkCapabilities.TRANSPORT_WIFI` 不具备）→ 自动暂停并记录暂停原因，恢复 Wi-Fi 后可自动继续（若用户未手动暂停）。
- 取消：停止调度、取消在途 OkHttp、状态置 `cancelled`（保留已有章节文件与进度记录，不删已下载章）。
- 导出 TXT（M3/M4 可选）：把某书的离线章节合并为 TXT（格式：`第N章 标题\n\n段落...\n\n`，书名/作者作为文件开头与否照 `packages/host/src/offline/exportTxt.ts`），通过 `ACTION_CREATE_DOCUMENT` 保存或分享。

### 7.7 权限申请时机

- `POST_NOTIFICATIONS`：第一次开始下载前请求（Rationale 文案：用于显示下载进度与完成提醒）；拒绝后不重复弹窗，可在系统设置里开启，应用内下载进度仍可见。
- 其余均为普通权限（manifest 声明即可）；无存储权限申请。

---

## 8. 数据互通：导出/导入（Bundle）

### 8.1 导出：两种包（修订后的最终规则）

| 选项 | 文件名 | 格式 | 内容 | 兼容性 |
|---|---|---|---|---|
| **仅记录**（默认） | `r-novel-records-YYYYMMDD.json` | bundle **v1 JSON** | 设置、书架进度、笔记、历史、书源（`sourcesText`）、可选缓存文件（默认不含缓存；可勾选「包含已缓存章节」但体积大需明确提示）；额外带 `data.appBooks` 元数据（App 绑定用，旧端忽略） | **当前桌面端可直接导入**（`dataBundle.ts` 只认 v1） |
| **含书籍与缓存** | `r-novel-full-YYYYMMDD.rnbundle` | bundle **v2 zip** | `bundle.json`（v2 清单）+ `novel-books/*.txt` + `offline-cache/…` + `online-cache/…` | 需桌面端按 §8.4 做一次小改后才能完整读取；v1 记录字段保持兼容 |

> 这修正了设计稿 §11.2「仅记录也写 `formatVersion: 2`」的问题：现有桌面端 `parseBundle` 对 `formatVersion !== 1` 直接抛错，会让所有 App 导出包在旧端不可读。现在「仅记录」保持 v1，旧端立即可用；只有需要携带书籍本体的 zip 才升 v2。

**v1 JSON**（结构同桌面 `dataBundle.ts`，App 导出 `source:"android"`）：

```jsonc
{
  "app": "r-novel", "kind": "data-bundle", "formatVersion": 1,
  "exportedAt": 1797552000000, "source": "android",
  "data": {
    "state": {
      "novelReader.settings": { /* §4.4 合并后的设置对象 */ },
      "novelReader.shelf": [ /* ShelfBook 兼容字段；在线书 filePath=online://... */ ],
      "novelReader.notes": { "v": 1, "items": [ /* NoteItem：bookPath=book_path */ ] },
      "novelReader.history": { "v": 1, "local": [], "online": [] },
      "novelReader.appSettings": { /* §4.4 的 App 独有设置，v:1 */ }
    },
    "sourcesText": "[ { /* 书源数组，已去掉 lastCheck 等运行态字段 */ } ]",
    "offlineCache": [ { "path": "offline-cache/<sourceId>/<hash16>/ch-000012.txt", "base64": "..." } ],
    "onlineCache": [],
    "appBooks": [
      {
        "bookId": "local 书指纹或 online book_key",
        "title": "飞剑问道", "author": "我吃西红柿",
        "fingerprint": { "size": 1234567, "fileName": "《飞剑问道》.txt", "sha1Head64k": "..." },
        "includeFile": false
      }
    ]
  }
}
```

- 书架 `ShelfBook` 字段（与 `packages/core/src/shelf.ts` 对齐）：`filePath,title,author,totalChapters,chapterIndex,scrollRatio,chapterRatios,readChapters,addedAt,updatedAt,online?`。App 导出时本地书 `filePath` 取 `source_path`（若从桌面导入过）否则 `novel-books/<fileName>`；在线书用 `online://...`。
- 缓存导出（若用户勾选）：遍历 `offline-cache/`、`online-cache/` 下全部文件，按相对路径 base64 写入；**默认不勾选缓存**（只读进度/书源/笔记才是“数据包”的常规用法）；导出完成后写 `exports/` 临时文件，再通过 `ACTION_CREATE_DOCUMENT` 保存（默认文件名），或 `FileProvider` 分享。
- 导出前展示摘要（将导出 N 本书进度、M 笔记、K 书源、缓存大小），可取消。

### 8.2 导入：v1 JSON

1. 选文件（`ACTION_OPEN_DOCUMENT`，接受 `.json` 文件及 `*/*` 以便选到无后缀文件）+ 应用内导入（从剪贴板粘贴 JSON 作为文本）。
2. 解析校验：`app == "r-novel"`、`kind == "data-bundle"`、`formatVersion == 1`；兼容桌面端 `source` 任意值；`data.state` 为对象。任何格式错误给明确中文错误（如「不是 r-novel 数据包」「版本不支持：2」——v2 需按 §8.3 读 zip，不在此入口）。
3. 预览摘要（先 dry-run 计算）：新增/更新书籍数（按指纹/标题作者匹配）、书源新增/更新/跳过、笔记新增/更新、历史合并、缓存文件数、设置将覆盖的字段；确认后执行。
4. 合并写入事务（§4.6）；书架本地书匹配流程见 §8.5；导入完成后刷新所有页面并展示结果页（成功/跳过/待绑定书籍列表/错误明细）。

### 8.3 导入：v2 `.rnbundle`（zip）

- 识别：文件前 2 字节 `PK` 且扩展名 `.rnbundle`/`.zip`（或用户手动选择「导入含书籍数据包」入口）；不能只看扩展名。
- zip 结构：
  ```
  bundle.json                 # v2 清单
  novel-books/<fileName>.txt  # 本地 TXT（可选，includeFile=true 的书才带）
  offline-cache/<sourceId>/<hash16>/…
  online-cache/<sourceId>/<hash16>/…
  ```
- `bundle.json` 结构（在 v1 基础上）：
  ```jsonc
  {
    "app": "r-novel", "kind": "data-bundle", "formatVersion": 2,
    "exportedAt": 1797552000000, "source": "android",
    "withBooks": true,
    "data": {
      "state": { /* 同 v1 */ }, "sourcesText": "…",
      "offlineCache": [ /* 可选：zip 内已单独存文件，路径在 zip 中即可；此处可留空 */ ],
      "onlineCache": [],
      "books": [
        { "bookId": "…", "bookKey": "local:…", "title": "…", "author": "…", "fileName": "….txt",
          "fingerprint": { "size": 123, "fileName": "….txt", "sha1Head64k": "…" }, "includeFile": true }
      ]
    }
  }
  ```
- 安全与限额：解压逐条目校验路径（禁止绝对路径、`..`、反斜杠逃逸、`novel-books/`/`offline-cache/`/`online-cache/` 之外的一律拒绝/忽略）；单文件 ≤100MB、总解压 ≤ 1GB；zip bomb/损坏 zip 给明确错误；`bundle.json` 限制 ≤ 20MB。解压到 `imports/` 临时目录，成功后按 v1 同样的合并逻辑写入并复制文件到 `novel-books`/缓存目录，最后清空 `imports/`。
- 版本兼容：`formatVersion` 大于 2 → 提示升级 App；导入 v2 记录时旧端（未改）不识别，用户可用「仅记录」导出分享给旧端。

### 8.4 桌面端配套小改（M3 与 App 并行）

- `packages/host/src/dataBundle.ts`：
  - `parseBundle` 放宽为接受 v2（zip 不能在 JSON parse 里读，需要新入口：桌面端导入 zip 时解压读 `bundle.json`；JSON 文件仍是 v1）。
  - `applyBundle` / `applyBundleToDir`：读 `data.books`：按 `bookKey` 或指纹匹配桌面已存在的 TXT（用同一 fingerprint v1 算法）；匹配则合并进度；`includeFile` 时把 zip 中的 `novel-books/*.txt` 复制到桌面 `<cachePath>/novel-books/`，再绑定 `filePath`；匹配失败进「待导入文件」提示（桌面端可先简单提示路径清单）。
  - 旧端合并 `state['novelReader.appSettings']` 已天然保留（`mergeState` 对未知 `novelReader.*` 键直接覆盖），无需改动。
- 互测：用 App → 桌面 → App 往返跑 §8.6 清单。

### 8.5 跨设备本地书绑定算法（App 导入 v1/v2）

1. **建索引**：扫描 App 已有本地书 `books`（排除占位）的 `book_key`/指纹；以及 `novel-books/` 下未被登记的文件（先按扫描结果补登记候选）。
2. **逐条匹配导入包里的书架条目**（本地书条目）：
   - ① `filePath` 命中 App 已有 `source_path` 或 `file_name` → 绑定；
   - ② `appBooks`（v1）/`books`（v2）里的 `bookId` 与 App 已有书 `book_key` 相同 → 绑定；
   - ③ 若包内含 TXT（v2）：解压到 `novel-books/` 后计算指纹 → 直接作为新书导入（无需匹配）；
   - ④ 书名（去《》、去「校对版/全本/作者：xxx」等后缀后）+ 作者 + `totalChapters` 相同 → 绑定，并按总章数比例校准 `chapterIndex`：`newIndex = round(oldIndex * (newTotal / oldTotal))`（旧端 total>0），夹到 `[-1, newTotal-1]`，同时把 `readChapters` 中越界项丢弃；
   - ⑤ 书名相似度（规范化后完全包含或编辑距离 ≤ 2）唯一命中 → 绑定并同样校准；
   - ⑥ 全失败 → 建 `pending:` 占位书，保留进度/章节数，UI 标「待导入文件」；用户点该书选择 TXT 文件（SAF）→ 计算指纹后把 `book_key` 改为 `local:<bookId>`，补 `file_name`、按章节数重新校准进度，状态变正常。书架上该书显示「待导入文件」徽标，搜索/导出的书架列表中按普通条目展示。
3. 导入的 `chapterRatios` 按比例映射到新章号（越界丢弃）；`notes`/`history` 的 `book_key` 按书名+作者匹配回填，匹配不到时 `book_key=NULL` 但仍保留展示（book_path/book_title 不变）。
4. 幂等：同一数据包连续导入两次，第二次不应产生新书（指纹/ source_path 命中已有绑定）、笔记/书源不重复。

### 8.6 端到端互测清单（M3 验收）

用真实数据（桌面端当前：书架 10 本、书源 1491、笔记 4、历史 9）：

1. 桌面导出 v1（仅记录）→ App 导入：书源 1491（同 id 数量一致）、笔记 4、历史 9；本地书 10 本中已有 TXT 的绑定并进度一致，没有的显示待导入文件。
2. App 导出 v1（仅记录）→ 当前桌面端直接导入：书架/笔记/历史/书源/设置可读，数量与内容符合 §4.6；本地书条目在桌面端 filePath 不匹配时提示（在预期内，用含书籍包或桌面重绑）。
3. App 导出 v2（含书籍与缓存）→ 更新后的桌面端导入：TXT 落到桌面 `novel-books/`、书架绑定、进度/已读章一致、缓存可离线阅读。
4. 双端各自新增 1 条笔记、1 个书源、读 1 章后再互导：合并后不丢不重；连续导入两次结果一致（幂等）。
5. 同一书源 id 两端规则不同：导入端为准，本端启用/失效态保留。
6. 设置往返：App 改主题羊皮纸/字号 19 → 导出桌面导入看到 `theme=sepia, fontSize=19`；桌面改快捷键/年份主题 → 导出 App 导入不丢桌面字段（`legacy.settingsRaw` 保留），App 导出后桌面端这些字段仍在。
7. 大文件/异常包：损坏 JSON、错误 `formatVersion`、缺少 `data.state`、损坏 zip、zip 内含 `../evil` 路径 → 全部有明确错误且不修改任何现有数据（先解析校验后写库）。

---

## 9. 界面与页面规格索引

页面与组件以原型为准，逐页要点直接引用 `docs/app-migration-design.md` §12（10 屏 + 批量态 + 4 个二级面板 + 5 套主题图，共 23 张图）。实现时对应关系：

| 页面 / 状态 | 路由 / 组件 | 原型图 | 关键交互 / 状态 |
|---|---|---|---|
| 书架 | `shelf` / `ShelfScreen` | `app-01-shelf.png` | 继续阅读卡（无阅读记录时隐藏）；筛选 chips：全部/在读/未读/已读完（口径：未开始 `chapterIndex=-1`；在读 `0 ≤ idx < total-1` 或未读完；已读完 `idx >= total-1` 且已在末章）；3 列网格；长按书籍：删除/置顶/查看笔记；空态与「+」导入入口；下拉无刷新 |
| 阅读 | `reader/{bookKey}` / `ReaderScreen` | `app-02-reader.png` | 见 §6.3；点击区域：左 1/3 上一页、中 1/3 菜单、右 1/3 下一页（`tapTurnEnabled=false` 时左右不翻页、仅中间/整屏开菜单——按「更多设置」语义：开关关=关闭点击左右区域翻页）；水平滑动翻页（阈值 48dp 或速度 400dp/s）；音量键监听 `dispatchKeyEvent`；底部进度条不可拖（仅展示） |
| 呼出菜单 | Reader 内浮层 | `app-03-reader-menu.png` | 见 §6.3；「目录」→ 目录页；「设置」→ 一级面板；「笔记」→ 笔记列表（过滤当前书）；「缓存」→ 下载页；「换源」→ 换源弹窗/搜索当前书名作者（M2；MVP 可打开搜索页带书名）；「夜间/日间」切换主题 |
| 目录 | `catalog/{bookKey}` / `CatalogScreen` | `app-04-catalog.png`、`app-18-theme-night-catalog.png` | 见 §6.3；章节点击关闭目录回阅读并跳章；「只看未读」保留当前章；正序/倒序；右上进入下载页 |
| 阅读设置 | Reader 内浮层 | `app-05`…`app-05e` | 见 §6.3、§6.4；主题圆点切换即时生效（背后阅读内容实时换色） |
| 搜索 | `sources` / `SearchScreen` | `app-06-search.png` | 见 §7.1 |
| 书源管理 | `sourceManage` / `SourceManageScreen` | `app-07-sources.png`、`app-07b-sources-batch.png` | 见 §7.2 |
| 离线下载 | `download/{bookKey}` / `DownloadScreen` | `app-08-download.png` | 见 §7.4 |
| 笔记 | `notes` / `NotesScreen` | `app-09-notes.png` | 筛选 chips：全部 / 按书（去重书清单）；笔记卡显示书名·章节标题、引文、想法、时间；点击跳转阅读页并定位到锚点；左滑或长按删除（二次确认）；空态提示「阅读时长按选字可摘录」 |
| 我的 | `profile` / `ProfileScreen` | `app-10-profile.png` | 顶部本地读者标识 +「离线优先 · 数据只保存在这台设备」；统计卡（书架本数 / 已读章节总数 / 笔记数 / 书源数，实时计算）；本地存储卡（总占用 = filesDir/r-novel 下全部文件大小；分段条：书库=所有 TXT 大小、离线缓存、在线缓存、其他；按钮「清理在线缓存」「管理离线缓存」）；数据导入导出卡（导出数据包：弹层选「仅记录 / 含书籍与缓存」→ 再选「是否包含已缓存章节（仅记录时）」→ 摘要 → 保存/分享；导入数据包：SAF 选择/自动识别 v1/v2）；列表项：书源管理、离线下载（有任务的书列表或最近一本）、阅读历史；关于（版本、隐私政策静态页、开源许可） |

通用组件与交互约定：

- 所有列表用 `LazyColumn` + 稳定 `key`。
- 非阅读页的底部 tab 栏（3 项）高 64dp + 手势条安全区；仅在 `shelf`/`sources`/`profile` 显示。
- 弹窗统一直角、无蒙层、无阴影？——**只有阅读器浮层（呼出菜单、设置面板、二级面板）要求直角无蒙层**；普通页面（搜索弹窗/确认框/导入结果）使用普通 Material 弹窗（可圆角、有 scrim），与原型一致。不要混淆两套规则。
- Toast/Snackbar：操作成功/失败用 Snackbar（带「撤销」的场景仅删除笔记/书源批量删除可考虑，MVP 二次确认即可，不做撤销）。
- 文案全部中文；空态、加载中、错误态三态齐全（每个列表/详情页都要有）。

---

## 10. 测试与验收

### 10.1 测试分层与工具

| 层 | 范围 | 位置 / 命令 |
|---|---|---|
| 纯 JVM 单测 | 规则引擎夹具、sandbox（Rhino）、TXT 解析、编码、URL/JSONPath、bundle 编解码/合并、指纹、进度校准 | `./gradlew :novel-core:test` |
| Android 单测 | ViewModel 状态机（可选 Robolectric 或纯函数 StateHolder 单测） | `./gradlew :app:testDebugUnitTest` |
| Instrumented | Room 建库/DAO、DataStore、SAF（用 `Intent` 配合真机手动/UI 测试）、QuickJS 真机 smoke、通知与前台服务、下载恢复 | `./gradlew connectedDebugAndroidTest`（真机） |
| 端到端手动清单 | 真实书源/真实 TXT/真实数据包互测（§8.6、§10.4） | 真机执行，记录结果 |
| TS 端基线 | 桌面端不受影响 + 共享夹具 | 仓库根 `npm test` |

### 10.2 M0–M4 验收清单（DoD）

**M0 骨架 + 规则内核**
- [ ] 空壳 App 可安装启动；`:novel-core:test` 可运行并接入 fixtures。
- [ ] 已有 `fixtures/rule-conformance/`（48 条）与 `fixtures/txt-conformance/`（12 条）基线；Kotlin `RuleConformanceTest` / `TxtConformanceTest` 读取同一目录全绿；再从现有 `test-rules-*.js`、`test-js-sandbox.js`、`test-parser.js`、`test-encoding.js` 补迁边界用例至覆盖现有断言 80%。
- [ ] Kotlin 引擎覆盖：`||`、`{{}}`、`##regex##`、`@css/@json/@js`、提取后缀、JSONPath、URL、实体、文本节点语义；XPath 规则按 `unsupported` 拒绝。
- [ ] QuickJS 真机 smoke：`md5Encode`、ajax 占位符重放（2 轮）、超时中断、异常回传 Kotlin 四个测试通过；超时/中断方案已验证不会崩进程。
- [ ] 20–30 个真实书源 HTML 快照差分：TS vs Kotlin 输出一致率 ≥ 98%，差异逐条登记原因。
- [ ] 书源导入/标准化/失效阈值（2 次）/恢复逻辑单测；`recordResults` 等运行态字段保留语义测试。

**M1 本地阅读闭环**
- [ ] SAF 导入单文件 TXT、系统分享 TXT（`SEND`）、文件夹导入（≥2 个）；UTF-8 无 BOM、UTF-8 BOM、GB18030、UTF-16LE/BE 各 1 个样本导入成功；章节数/标题与桌面 `test-parser` 期望一致；重复导入提示；5MB 以上文件导入进度正常。
- [ ] 书架：继续阅读卡、chips 筛选、三态、长按删除；打开书恢复上次章节与位置。
- [ ] 阅读器：翻页（覆盖/平移/无）与滚动模式；字号 14–28、4 字体回退、5 档行距/段距/字距/页边距生效并实时预览；5 套主题切换（阅读/菜单/目录/设置全部换色）；夜间/日间按钮；自动夜间；点击区域；音量键；保持常亮；亮度滑条；沉浸式与系统栏恢复。
- [ ] 呼出菜单/设置一级/二级面板动画与点击外部关闭行为符合 §6.3（无挤压正文、无蒙层、无阴影、直角）；目录三态、只看未读、正倒序、1500+ 章滚动流畅；翻页进度/已读章节保存，杀进程重启恢复；读完末章显示已读完。
- [ ] 阅读页/菜单/目录/设置在 5 套主题下的颜色与 `docs/images/app-1*.png` 对照无固定色残留（用截图比对/全局搜 `Color(0x` 检查）。

**M2 书源与在线**
- [ ] 导入 1491 个真实书源（或自己的 book-sources.json），库内计数、分组列表、搜索过滤 ≤100ms；导入摘要正确；重复导入 updated 不新增。
- [ ] 搜索「飞剑问道」：结果流式出现、状态行命中源数、取消有效、同书多源合并与桌面一致（抽样对比）；单源失败不影响整体；全部失败可重试。
- [ ] 在线书加入书架 → 抓目录 → 读 3 章 → 缓存命中；刷新目录；`nextContentUrl` 分页样本正确；换源保留进度可验证。
- [ ] 书源检测（单源/全部）行为：关键词「我的」、12s 超时、0 结果算成功、连续 2 次失败自动失效并从搜索排除、成功恢复。
- [ ] 书源批量操作：勾选/全选/取消、启用/停用/检测/分组/导出/删除（二次确认）全部生效且刷新。
- [ ] 在线缓存目录与桌面布局一致（抽查 `toc.json` / `ch-*.txt` 路径与内容格式）。

**M3 离线下载 + 数据互通**
- [ ] 下载：范围（未读/全部/自定义）正确；通知进度/暂停/取消/完成；切后台继续；Wi-Fi-only 自动暂停/恢复；源限流 503 模拟下节流生效不致整本失败；杀进程重启任务变 paused 可继续；失败章重试。
- [ ] 导出 v1（仅记录）→ 桌面端（当前代码）导入成功并核对数量；App 导入桌面 v1 成功；§8.6 清单 1–7 全部通过；幂等；异常包用例通过。
- [ ] v2 含书籍与缓存包导出/导入往返通过 zip-slip 防护测试；桌面端 v2 改动（dataBundle.ts）完成并验证。
- [ ] 导出 TXT（可选）格式正确。

**M4 打磨与发布**
- [ ] 笔记长按选字→摘录/写想法→列表筛选→点击定位高亮；笔记删除确认；历史记录展示与点击继续；书签（如实现）。
- [ ] 我的：统计口径正确、存储分段统计正确、清在线缓存/管理离线缓存生效；隐私政策/开源许可页面。
- [ ] 性能：冷启动到书架 ≤1.2s（真机中端）、打开已解析本地书首屏 ≤300ms、翻页无掉帧、目录/书源长列表滚动 60fps、搜索首个结果 ≤2s、release 包 ≤12MB（无 ABI 拆分时记录基线）。
- [ ] release 签名（本地 keystore，不进 Git）、minify 后 smoke 通过（QuickJS/序列化/Room 不被混淆破坏）；无障碍基本项（contentDescription、点击区 ≥48dp）；系统大字体下 chrome 不截断（阅读正文不使用系统字体缩放，设置内调节）。

### 10.3 性能测量方法

- 启动：`adb shell am start -W -n com.rnovel.reader/.MainActivity` 看 TotalTime（冷启动前先 `am force-stop`）；连续 5 次取中位数。
- 翻页：Macrobenchmark 或 `adb shell dumpsys gfxinfo com.rnovel.reader framestats`；检查慢帧。
- 长列表：打开 761 章目录/1491 书源，`adb shell dumpsys gfxinfo` 滚动录制；搜索过滤计时在单测/日志里打点（`System.nanoTime`）。

### 10.4 合成测试数据方案（仓库已带，无需公司电脑文件）

`fixtures/android-samples/` 已提交可直接使用的素材（总说明见 `fixtures/README.md`）：

- `sources.sample.json`：5 个合成 legado 书源（CSS / JSON / `@js` 签名 / http+GBK / 故意 XPath 不支持），域名全部 `*.example.com`，无真实站点数据。
- `texts/`：4 章合成短篇《雾港来信》（UTF-8 无 BOM）及三份编码变体（`utf8-bom-…`、`gb18030-…`、`utf16le-…`，文件名前缀区分）；`gen-large-text.js` 生成 5MB 性能测试文本（默认输出 `texts/_generated-5mb.txt`，已在 `.gitignore` 忽略，不提交）。
- `sample-bundle-v1.json`：v1 数据包合成样例（设置 + 3 条书架记录：1 本真实存在的本地书 + 1 本待导入占位书 + 1 本在线书；2 条笔记、3 条历史、5 个书源、`novelReader.appSettings` 与 `data.appBooks` 示例；本地书 fingerprint/bookId 为真实计算值 `d590ed3307fbd2466b0b86e81d055bafb5a0a31f`）。已用现有 `packages/host/src/dataBundle.ts` 的 `parseBundle` / `mergeState` 校验可解析。
- 测试用本地 mock HTTP server（OkHttp `MockWebServer`，仅测试依赖）提供静态 HTML / JSON 快照，覆盖搜索 → 目录 → 正文链路。
- 真实数据包：回家后可选在桌面端导出真实数据包（10 本书 / 1491 书源），再按 §8.6 互测清单验收。

---

## 11. 里程碑与任务拆解

> 无日历排期承诺，按依赖顺序执行；M0 与 M1 的 UI 骨架可并行（2 条工作线），但 M1 的导入/阅读器依赖 M0 的 `encoding`/`novelParser` 移植（很小，可先做）。

### M0（关键路径）—— 工程骨架 + 规则内核
1. 创建 `apps/android` 工程与三模块（§2），空壳 App 启动、`assembleDebug` 通过。
2. **QuickJS spike**（0.5–1 天）：选库、跑通 `evaluate` + host 回调 + 超时 + 异常；结论写入 `docs/adr/0001-js-engine.md`（简短记录即可）；在 `:app` 落地 `QuickJsEngine`。
3. 移植基础模块：`Hash/Entities/Url/JsonPath`（附夹具）。
4. 移植 `Html/Css/EvalRule`（附夹具，jsoup 对齐）。
5. 实现 `Sandbox.kt` + `sandbox-polyfill.js` + `JsEngine` 抽象 + Rhino 测试实现；沙箱夹具（含 ajax 重放、未支持 API）。
6. 基于已提交的 `fixtures/rule-conformance/`、`fixtures/txt-conformance/` 与 `fixtures/README.md` 协议，补齐 Kotlin 端参数化测试并核对与 TS 结果一致；从现有测试补迁边界用例。
7. 采集 20–30 个真实书源快照（脱敏）并让 TS/Kotlin 差分跑通；差异清单与修复。
8. 移植 `SourceHttp/HttpClient/SearchUrl/RuleApply/OnlineBook/SearchService`；书源模型/规范化/存储/检测（单测 + MockWebServer）。
9. 移植 `TextEncoding/NovelParser/OnlinePath` + 夹具。
10. 完成即打 tag `m0-core`。

### M1 —— 本地闭环
1. Room schema v1（§4.2）、DAOs、AppDatabase、Demo 数据插入测试；DataStore/SettingsStore（§4.3）。
2. 文件层 `LocalFiles` + 原子写工具；`novel-books` 导入流水线（SAF/分享/文件夹）+ 解析落库 + 去重/错误处理。
3. 书架页 + 筛选 + 删除 + 空态（对原型 `app-01`）。
4. 阅读器：分页算法与缓存、滚动模式、进度保存、已读标记、底部状态栏、顶部章节栏。
5. 呼出菜单浮层 + 一级/二级设置面板 + 全部交互/动画（§6.3）；5 套主题 token 与主题切换/夜间按钮/自动夜间。
6. 目录页三态/动画/只看未读/倒序（§6.3）。
7. 将 `novelParser`/`encoding` 夹具接入；真机跑通 10 本真实 TXT 导入阅读与进度对比（验收 §10.2 M1）。
8. 完成即打 tag `m1-reader`。

### M2 —— 在线书源
1. 书源管理列表/分组/搜索/启停/导入导出/新建（§7.2）+ 批量态全套。
2. 搜索页 + SearchService 接入 + 取消/状态行/失败重试 + 结果卡。
3. 在线书加入书架、目录抓取、正文读取与缓存（`online-cache` 与桌面布局一致）；换源；删除书与缓存清理联动。
4. 书源检测单源/批量 + 失效自动停用 + 结果提示。
5. MockWebServer 测试与真实书源抽样验收；性能（1491 列表滚动）。
6. 完成即打 tag `m2-online`。

### M3 —— 离线下载 + 数据互通
1. 下载任务模型/状态机/DAO；`DownloadService` 前台服务、通知渠道与权限申请。
2. 下载执行引擎：并发 3、源级节流参数（§7.6）、重试/失败记录、断点续传、Wi-Fi-only、Android 15 超时处理、重启后暂停恢复。
3. 下载页 UI 全套 + 我的页下载入口；导出 TXT（可选）。
4. `BundleCodec`（v1/v2 读写、zip 安全校验）+ `BundleExporter/BundleImporter` + 指纹/绑定/进度校准 + 结果页/预览摘要/异常处理。
5. 桌面端 `dataBundle.ts` 兼容 v2 读取改动（在 `packages/host` + 测试）。
6. 跑通 §8.6 互测清单与 §10.2 M3；打 tag `m3-sync`。

### M4 —— 完成度与发布
1. 笔记长按选字/摘录/想法/列表/跳转定位；历史页；书签（可选）；我的页统计/存储/清缓存；关于/隐私政策。
2. 性能优化与基线测量（§10.3）；大文件/大目录/书源列表压测。
3. release 签名/R8/资源压缩/多 ABI（先 arm64-v8a + armeabi-v7a；QuickJS 若只支持某 ABI 需补 NDK 构建）；安装包体积检查。
4. 最终回归 + 侧载 APK / 商店材料；打 tag `v1.0.0` 并同步 Gitee。

### M5 —— 可选增强（按反馈排序）
仿真翻页动画（选做）、书架分组/自定义封面、自定义点击区域、内置开源楷体、导出 TXT 样式、公共目录 SAF 授权书库、搜索历史/书签增强等。

---

## 12. 已知风险与应对（开发时重点盯）

| 风险 | 触发点 | 应对 |
|---|---|---|
| QuickJS 库不可用/无超时中断 | M0 第 1 天 | 按 §5.4 的备选 2 走 NDK 自编；先验证四个 smoke 再往下做 |
| jsoup 与自研 HTML 解析行为差异 | 搜索/目录/正文夹具失败 | 不修改 jsoup，先补夹具明确期望，用 `HtmlNode` 适配层兜差异（空白、script/style、块级换行） |
| `@js` 书源依赖未实现 `java.*` | 真实书源检测「暂不支持」 | 已明确清单；统计命中频率，若某 API 出现频繁再排期补实现并同步 TS 端 |
| 源站改版/失效 | 搜索无结果 | 书源自动失效/恢复机制；App 不内置源；引导用户导入新书源 |
| 下载被限流 | 整本下载失败 | 已内置源级节流（§7.6）；失败章可重试；连续限流早停并保留已下载 |
| Android 厂商后台限制 | 下载中断/通知被清 | 前台服务 + 通知常驻；提供失败/暂停可见状态与续传；说明省电白名单（不做强制引导） |
| 桌面端 v2 未及时更新 | 含书籍包在旧端打不开 | 默认导出仅记录（v1 兼容）；含书籍导出界面明示「需新版插件/浏览器端」；桌面改动列入 M3 |
| 包体超 12MB | release 构建 | R8 + resource shrink + 排除无用 ABI + 不打包字体；记录基线，超限时优先裁依赖/按 ABI 分包 |
| 测试数据版权/隐私 | 提交夹具 | 只提交公版短文本/脱敏 HTML 快照；不提交真实书源与个人阅读记录 |

---

## 13. 自检报告：遗漏补齐与不合理设定修订

编写本手册时对设计稿逐节核对，发现以下**遗漏**与**不合理设定**，均已在本手册给出最终规则（部分同步修订了设计稿）：

### 13.1 不合理 / 冲突的设定（已修订）

| # | 设计稿原设定 | 问题 | 本手册的处理 |
|---|---|---|---|
| 1 | §11.2「App 导出仅记录时 `formatVersion` 仍写 2，旧端小改后读取」 | 现有桌面 `parseBundle` 对非 1 直接抛错，「仅记录」会让所有 App 导出包在旧端不可读；把一个本可零成本的日常导出绑定到桌面升级上，不合理 | **仅记录 → v1 JSON**（旧端直接读），可附 `data.appBooks` 元数据被旧端忽略；**只有含书籍/缓存才用 v2 zip**（§8.1）。设计稿 §11.2 已同步改写 |
| 2 | §7.4「User-Agent 默认使用移动端 UA（与桌面端区分可配置）」 | 书源规则是按桌面 HTML 结构编写的；移动 UA 常触发站点返回移动版页面，现有规则大量失配（搜索/目录/正文全空），与「行为对齐桌面端」的目标矛盾 | 默认 UA 与桌面 `http.ts` 完全一致（Chrome 桌面 UA）；书源 `header` 可覆盖；移动 UA 仅作为以后的可选项（§5.5）。设计稿 §7.4 已同步改写 |
| 3 | §6.1「App 新增设置键放进 `novelReader.settings` 的未知字段或 appSettings 段」 | 桌面 `normalizeSettings` 只认识自己的字段，App 独有键会被丢弃；且主题 id 体系与桌面完全不同（原型 `parchment/paper/green/night/black` vs core `sepia/beige/green/dark/white/xuan/blue`），直接互写会主题错乱；桌面专有字段（快捷键、省市节日主题、widthRatio、contentWidth）在 App 无对应，导入再导出会被清空 | 共享字段按 §4.4 映射表读写（含主题映射与有损说明）；App 独有设置写独立 `novelReader.appSettings`；导入时原样保留桌面 JSON 到 `legacy.settingsRaw` 再合并导出（§4.3/4.4） |
| 4 | §4.1 表格写 Kotlin 引擎在 `engine-rules` 模块，§5 只有 `:app/:novel-core/:novel-data` | 模块命名不一致，照文档会多建一个模块 | 统一三模块，规则引擎是 `:novel-core` 的 `com.rnovel.core.rules` 包；设计稿 §4.1 已改 |
| 5 | §8.1「行距 3 档」vs 原型 4 个滑条 + §8.1.1「字体卡片选中项白底 + 金色勾」 | 与原型最终版（5 档滑条；选中为透明底+2px 强调色边+强调色勾）矛盾；白底选中也违反 §8.1.2 规则 4 | 采用原型最终态：4 滑条各 5 档 + 字号步进；字体卡片选中 = 透明底+2px `accentDeep` 边框+`accentDeep` 字/勾；设计稿 §8.1.1 已改 |
| 6 | §8.1.1 翻页方式写 5 个图标卡（含仿真），§8.1 又说仿真列 M5 可选 | 首版做不出仿真却把入口画出来，点了没反应或突兀 | 首版只提供 **覆盖/平移/滚动/无** 4 项；仿真在 M5 后再加回，原型多出的卡片视为目标态（设计稿 §8.1.1 补了说明） |
| 7 | §8.1 / §8.1.2 主题作用范围与原型「更多主题」圆点 | 原型有一个「更多」圆点只弹 toast（占位），App 只有 5 套主题没有更多 | 首版**不显示「更多」圆点**；主题固定 5 套 |
| 8 | §7.4「并发 3 章，单章失败重试 2 次不退避过长」，并发搜索写「Semaphore(16~24)」 | 与桌面真实实现（搜索 6 并发；下载有实测源级节流参数：间隔 1–3s、冷却 4s、限流重试 6 次、连续 3 章限流早停）不一致；不带节流 3 并发会被站点 503 整本失败（桌面已有实测教训） | 搜索/检测采用 6 并发；下载完整移植 `downloadService.ts` 的 `SourcePacer` 参数（§5.6、§7.6） |
| 9 | §13 权限表只提到 `FOREGROUND_SERVICE_DATA_SYNC` 存在；未提 `allowBackup`、FGS 超时、通知权限拒绝的降级 | Android 15 `dataSync` 前台服务最多 6 小时/24 小时；`allowBackup` 默认开启会把本地阅读数据自动传 Google 云备份，与「纯本地」冲突 | `allowBackup=false` + `dataExtractionRules` 全排除；FGS `onTimeout` 优雅暂停；通知被拒仍可下载（§2.5/§7.6/§7.7） |
| 10 | 原型/设计稿写楷体选项，但 Android 默认无楷体 | 真机上点楷体没有任何变化会被当成 bug | 字体映射 `kaiti → "KaiTi"` 不可用即回退 `serif`；MVP 不打包字体，M5 评估开源楷体（§6.3） |
| 11 | 设计稿 §11.2 示例里 `"bookIdentity": "sha1(size + 文件名 + 前 64KB) → bookId"` | 这不是合法字段结构，照抄无法实现互通 | 定义指纹 v1 精确公式与 `bookId`（§4.5）；bundle 的元数据字段结构写死（§8.1/8.3） |

### 13.2 遗漏补齐（设计稿未写，本手册已定义）

- **环境与工程脚手架**：版本矩阵、Gradle 文件、Manifest、网络/备份配置、proguard 要点（§1–§2）。
- **导航/页面/状态规范**：路由表、返回键、方向、DI 容器、线程调度、错误映射、日志（§3）。
- **数据库最终 schema**：所有表列类型/索引/主键、内嵌章节存全文的取舍、schema 版本与迁移策略、bookmarks 表（§4.2）。
- **缓存目录对齐**：设计稿只写 `<bookId>/<idx>.txt`，本手册明确采用桌面现有 `offline-cache/<sourceId>/<hash16>/…` 与 `online-cache/<sourceId>/<hash16>/…` 真实布局与 `manifest.json`/`toc.json` 结构，保证 bundle 缓存跨端直接可用（§4.1）。
- **App 独有设置默认值与档位**（§4.3/§6.4），及自动夜间、亮度、护眼的精确语义（§6.5）。
- **书源检测的确切动作**：关键词「我的」、12s 超时、解析空算成功、失败阈值 2、成功恢复、不修改 enabled（§5.6，对齐桌面 `checkBookSources`）。
- **书源导入的合并/运行态保留规则、导出剔除运行态字段**（§5.7，原设计只写「按 id 去重」）。
- **规则引擎逐文件移植清单、EvalRule 全流程、错误文案映射、sandbox 的 JsEngine 抽象与 QuickJS 落地方式（含超时/内存/线程）、ajax 重放 3 轮×20、全部 java.* 支持/不支持清单**（§5.1–§5.5）。
- **分页算法、进度 ↔ 章节映射、段落索引定义、字数/章节解析细则、重复导入与失败清理**（§6.1–§6.3）。
- **下载状态机、源级节流精确参数、失败与断点续传、重启后 paused 策略、通知权限降级、Android 15 FGS 限制**（§7.6）。
- **数据包安全边界**（zip-slip、大小上限、损坏包不改数据）、导入 dry-run 预览摘要、导出文件名与 SAF 流程（§8）。
- **逐页 UI 的三态与交互细节**（空态/加载/错误）、阅读器浮层与普通弹窗两套样式规则的边界（§9）。
- **测试与验收**：合成测试数据方案、性能测量命令、各里程碑可勾选 DoD、发布前 R8/签名/体积检查（§10）。
- **数据层幂等与边界**：合并幂等、占位书绑定、删除书是否保留笔记/历史的明确口径（§4.6、§7.3、§8.5）。

### 13.3 本次未改动的设计稿内容（仍有效）

功能范围、方案 A 选型理由、规则一致性夹具与 golden 差分思路、整体架构图、原型视觉规范（配色/间距/动画/直角无蒙层）、里程碑划分与风险清单均保持有效；本手册在其上细化与修订，不另起炉灶。

---

## 附录 A：关键常量速查

| 常量 | 值 | 来源 |
|---|---|---|
| `FAIL_THRESHOLD` | 2（连续失败） | `bookSource.ts` |
| 搜索并发 / 单源超时 | 6 / 10 000 ms | `searchService.ts` |
| 搜索每源结果上限 / 总上限 | 50 / 1000 | `ruleApply.ts` / `searchService.ts` |
| 书源检测关键词 / 超时 | 「我的」 / 12 000 ms | `extension.ts` `checkBookSources` |
| HTTP 连接 / 读 / 单请求超时 | 10 s / 15 s / 15 s；响应上限 8 MB | `http.ts` |
| 目录最大页数 / 最大章节 | 20 / 5000 | `onlineBook.ts` |
| 正文续页 `nextContentUrl` 上限 | 5 页 | `onlineBook.ts` |
| 下载并发 / 单章超时 / 普通重试 | 3 / 20 s / 2 次（间隔 500 ms、1000 ms） | `downloadService.ts` |
| 源限流节流 | 初始间隔 0、被限流后 `interval` 翻倍（夹在 floor 1000 与 3000 之间）、冷却 4 s、限流重试 6 次、连续 3 章限流早停；成功每 8 章 interval×0.75（不低于 floor）、每 40 章 floor−100（不低于 1000） | `SourcePacer` |
| sandbox 重放 | 最多 3 轮 × 每轮 20 URL；脚本超时默认 5 s | `sandbox.ts` / 本手册 |
| 笔记 quote / text 上限 | 4000 / 5000 字符 | `notes.ts` |
| 历史每类上限 | 1000 条 | `history.ts` |
| 书源 id / 在线书路径 | `sha1(url).take(12)` / `online://<sourceId>/<sha1(bookUrl).take(16)>` | `bookSource.ts` / `onlinePath.ts` |

## 附录 B：关键文件索引

| 内容 | 路径 |
|---|---|
| 本手册 | `docs/app-development-guide.md` |
| 设计稿 | `docs/app-migration-design.md` |
| 可点击原型 | `docs/prototype/app-prototype.html` |
| 原型截图（23 张） | `docs/images/app-01-shelf.png` … `app-18-theme-night-catalog.png` |
| 现有 TS 规则引擎（规格源） | `packages/core/src/rules/*.ts` |
| 在线抓取与搜索 | `packages/core/src/online/*.ts`、`packages/core/src/http.ts` |
| 书源模型与存储 | `packages/core/src/bookSource.ts`、`packages/core/src/onlinePath.ts` |
| TXT 解析与编码 | `packages/core/src/novelParser.ts`、`packages/core/src/encoding.ts` |
| 桌面数据包（v1）实现 | `packages/host/src/dataBundle.ts` |
| 桌面离线下载/节流实现 | `packages/host/src/offline/downloadService.ts`、`offlineStore.ts` |
| 桌面在线缓存布局 | `packages/host/src/onlineCache.ts` |
| 桌面设置/主题/字体预设 | `packages/core/src/settings.ts` |
| 现有测试脚本（夹具来源） | `apps/vscode/scripts/test-rules-*.js`、`test-js-sandbox.js`、`test-parser.js`、`test-encoding.js`、`test-data-bundle.js` 等 |
| 跨端一致性夹具（已提交） | `fixtures/rule-conformance/*.json`（48 条）、`fixtures/txt-conformance/*.json`（12 条） |
| 夹具执行器与协议（已提交） | `apps/vscode/scripts/test-rules-conformance.js`、`test-txt-conformance.js`、`fixtures/README.md` |
| Android 合成素材（已提交） | `fixtures/android-samples/sources.sample.json`、`texts/`、`sample-bundle-v1.json`、`gen-large-text.js` |
