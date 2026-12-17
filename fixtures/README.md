# fixtures/ — 跨端共享测试夹具

本目录只放**合成/公版**测试素材，不包含真实书源、真实小说全文或个人阅读记录。
所有内容均为测试用途，域名统一使用 `example.com`。

| 目录 | 用途 | TS 端执行器 | 后续 Kotlin 端 |
|---|---|---|---|
| `rule-conformance/` | 规则引擎跨端一致性夹具（`eval` / `evalList` / `sandbox` / `interpolate`） | `apps/vscode/scripts/test-rules-conformance.js` | `:novel-core` 的 `RuleConformanceTest`（读取同一目录） |
| `txt-conformance/` | TXT 编码识别（`encoding`）与分章解析（`parser`）夹具 | `apps/vscode/scripts/test-txt-conformance.js` | `:novel-core` 的 `TxtConformanceTest` |
| `android-samples/` | 回家开发/联调用的合成素材：5 个书源、样例小说（UTF-8 / UTF-8 BOM / GB18030 / UTF-16LE）、一份 v1 数据包、5MB 大文本生成脚本 | 手工导入/App 联调用 | 同左 |

## 运行（TS 基线）

```bash
npm test   # 已包含 test-rules-conformance.js 与 test-txt-conformance.js
# 或单独运行（需先在仓库根 build 过 core/host）：
node apps/vscode/scripts/test-rules-conformance.js
node apps/vscode/scripts/test-txt-conformance.js
```

## 规则夹具格式（`rule-conformance/*.json`）

文件可以是单个用例对象，或用例对象数组；每条必须有全局唯一 `id` 与 `kind`：

```jsonc
// kind = eval：一条规则对上下文求值
{
  "kind": "eval", "id": "eval-css-text-list",
  "input": { "html": "<h3 class='name'><a href='/b'>遮天</a></h3>", "baseUrl": "https://www.example.com" },
  "rule": "h3.name a@text",
  "expect": { "values": ["遮天"] }
  // 期望报错时: "expect": { "error": "unsupported" | "syntax" | "empty" | "js" }
}

// kind = interpolate：只测 {{}} 插值
{ "kind": "interpolate", "id": "…", "input": { "baseUrl": "…", "key": "…", "page": 2 },
  "template": "https://x/?q={{key}}&p={{page}}", "expect": { "value": "…" } }

// kind = evalList：列表规则（HTML 节点或 JSON 条目）
{ "kind": "evalList", "id": "…", "input": { "html": "…", "baseUrl": "…" },
  "ruleList": ".list li",
  "expect": { "kind": "html", "values": ["2", "3"] } // 或 { "kind": "json", "count": 2 } / values: [...]
}

// kind = sandbox：直接跑 @js 脚本
{ "kind": "sandbox", "id": "…", "input": { "baseUrl": "…", "key": "…", "http": { "url": "body" } },
  "script": "java.ajax(baseUrl + '/token')",
  "expect": { "value": "…", "httpRequests": ["…"] } // 或 { "error": "unsupported" | "js" }
}
```

- `input` 可用字段：`html`、`json`、`baseUrl`、`key`、`page`、`bookUrl`、`book`、`sourceName`、`vars`、`http`（URL → 响应文本；供 `java.ajax` 占位重放）。
- 错误类型归一化规则（两端一致）：`UnsupportedRuleError`／消息含「暂不支持」→ `unsupported`；`JsonPathError`／`CssSyntaxError` → `syntax`；其它脚本异常 → `js`。
- 改规则引擎必须同步维护夹具；TS 与之后 Kotlin 端都以本目录同一批文件通过为准。

## TXT 夹具格式（`txt-conformance/*.json`）

```jsonc
// kind = encoding：比较前两端都去掉 U+FEFF，BOM 是否保留不作为契约
{ "kind": "encoding", "id": "encoding-gb18030-fallback", "bytesBase64": "1tDOxLLiytQ=",
  "expect": { "encoding": "gb18030", "text": "中文测试" } }

// kind = parser：只比较期望里出现的字段（title=bookTitle、author、totalWords、chapters[]）
{ "kind": "parser", "id": "parser-cn-basic-and-meta", "fileName": "《星海旧梦》作者：林间客.txt",
  "encoding": "utf8", "text": "第一章 …\n　　…",
  "expect": { "title": "星海旧梦", "author": "林间客", "totalWords": 33,
              "chapters": [{ "title": "第一章 …", "wordCount": 18, "content": "…" }] } }
```

## android-samples/ 清单

- `sources.sample.json`：5 个合成 legado 书源（CSS / JSON / `@js` / GBK+http / 故意 XPath 不支持）。
- `texts/《雾港来信》作者：示例作者.txt`：4 章合成短篇（UTF-8 无 BOM）；同目录另有三份编码变体（文件名前缀区分）。
- `sample-bundle-v1.json`：符合桌面端 v1 结构 + App 扩展（`novelReader.appSettings`、`data.appBooks`）的合成数据包：设置、书架 3 条（含 1 条在线书、1 条待导入占位书）、笔记 2 条、历史 3 条、书源 5 个；`appBooks` 带 `雾港来信` 的真实 fingerprint 与 bookId（`d590ed3307fbd2466b0b86e81d055bafb5a0a31f`）。
- `gen-large-text.js`：生成 5MB 性能测试文本（默认输出到 `texts/_generated-5mb.txt`，不提交）。
