/**
 * test-rules-conformance.js — 跨端规则一致性夹具（TS 端执行器）
 *
 * 读取 fixtures/rule-conformance/ 下全部 *.json（单条对象或数组），
 * 逐条断言 TS 规则引擎输出。Android 端 `:novel-core` 的 Kotlin 单测
 * 读取同一批文件并断言相同期望（见 docs/app-development-guide.md §5.8）。
 *
 * 用例结构:
 *   { kind: 'eval' | 'evalList' | 'sandbox' | 'interpolate', id, input, rule|ruleList|script|template, expect }
 *   expect: { values } | { value } | { error: 'unsupported'|'syntax'|'js' } | { kind, values|count }
 *           sandbox 可附带 httpRequests（按调用顺序断言的 ajax URL 列表）
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

// 先加载宿主 vm 沙箱：其内部 setJsScriptRunner() 会把 Node 执行器注册进 core
const { runJsScript, JsSandboxError } = require('@r-novel/host/rules/jsSandbox');
const { evalRule, evalRuleList, interpolate } = require('@r-novel/core/rules/evalRule');
const { nodeText } = require('@r-novel/core/rules/html');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DIR = path.join(ROOT, 'fixtures', 'rule-conformance');

function normalizeError(err) {
    if (err && err.kind) { return err.kind; }
    const name = err && err.name;
    if (name === 'UnsupportedRuleError') { return 'unsupported'; }
    if (name === 'JsonPathError' || name === 'CssSyntaxError') { return 'syntax'; }
    if (/暂不支持/.test(String(err && err.message))) { return 'unsupported'; }
    return 'js';
}

function makeHttp(map, requests) {
    const table = map || {};
    return {
        ajax: async (url) => {
            if (requests) { requests.push(url); }
            return Object.prototype.hasOwnProperty.call(table, url) ? table[url] : '';
        },
    };
}

function makeCtx(input, requests) {
    const src = input || {};
    const ctx = { baseUrl: src.baseUrl || '' };
    for (const k of ['html', 'json', 'bookUrl', 'key', 'page', 'book', 'sourceName', 'vars']) {
        if (src[k] !== undefined) { ctx[k] = src[k]; }
    }
    if (src.http) { ctx.http = makeHttp(src.http, requests); }
    return ctx;
}

function loadCases() {
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).sort();
    const cases = [];
    for (const file of files) {
        const parsed = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const c of list) {
            cases.push({ ...c, _file: file });
        }
    }
    const ids = new Set();
    for (const c of cases) {
        assert.ok(c.id && typeof c.id === 'string', '用例缺少 id: ' + c._file);
        assert.ok(!ids.has(c.id), '用例 id 重复: ' + c.id);
        ids.add(c.id);
    }
    return cases;
}

async function runCase(c) {
    const expect = c.expect || {};
    if (c.kind === 'eval') {
        const ctx = makeCtx(c.input);
        if (expect.error) {
            let actual = null;
            try {
                await evalRule(c.rule, ctx);
            } catch (err) {
                actual = normalizeError(err);
            }
            assert.ok(actual, '[' + c.id + '] 期望抛错 ' + expect.error + '，但成功返回');
            assert.strictEqual(actual, expect.error, '[' + c.id + '] 错误类型不符');
            return;
        }
        const values = await evalRule(c.rule, ctx);
        assert.deepStrictEqual(values, expect.values || [], '[' + c.id + '] values 不符');
        return;
    }

    if (c.kind === 'interpolate') {
        const ctx = makeCtx(c.input);
        ctx.json = (c.input && c.input.json) || ctx.json;
        const value = interpolate(c.template, ctx);
        assert.strictEqual(value, expect.value, '[' + c.id + '] interpolate 不符');
        return;
    }

    if (c.kind === 'evalList') {
        const parsed = await evalRuleList(c.ruleList, makeCtx(c.input));
        assert.strictEqual(parsed.kind, expect.kind, '[' + c.id + '] 列表结果类型不符');
        if (expect.kind === 'html') {
            const values = parsed.nodes.map((n) => nodeText(n).trim());
            if (Object.prototype.hasOwnProperty.call(expect, 'values')) {
                assert.deepStrictEqual(values, expect.values, '[' + c.id + '] 节点文本不符');
            }
            if (Object.prototype.hasOwnProperty.call(expect, 'count')) {
                assert.strictEqual(parsed.nodes.length, expect.count, '[' + c.id + '] 节点数不符');
            }
        } else {
            if (Object.prototype.hasOwnProperty.call(expect, 'count')) {
                assert.strictEqual(parsed.items.length, expect.count, '[' + c.id + '] 条目数不符');
            }
            if (Object.prototype.hasOwnProperty.call(expect, 'values')) {
                assert.deepStrictEqual(parsed.items, expect.values, '[' + c.id + '] JSON 条目不符');
            }
        }
        return;
    }

    if (c.kind === 'sandbox') {
        const src = c.input || {};
        const requests = [];
        const opts = {
            baseUrl: src.baseUrl || '',
            key: src.key,
            page: src.page,
            book: src.book,
            sourceName: src.sourceName,
            vars: src.vars,
            globals: src.globals,
            timeoutMs: src.timeoutMs,
        };
        if (src.http) { opts.http = makeHttp(src.http, requests); }
        if (expect.error) {
            let actual = null;
            try {
                await runJsScript(c.script, opts);
            } catch (err) {
                assert.ok(err instanceof JsSandboxError, '[' + c.id + '] 应为 JsSandboxError: ' + err);
                actual = /暂不支持/.test(err.message) ? 'unsupported' : 'js';
            }
            assert.ok(actual, '[' + c.id + '] 期望抛错 ' + expect.error + '，但成功返回');
            assert.strictEqual(actual, expect.error, '[' + c.id + '] 沙箱错误类型不符');
            return;
        }
        const value = await runJsScript(c.script, opts);
        assert.strictEqual(value, expect.value, '[' + c.id + '] 沙箱返回值不符');
        if (expect.httpRequests) {
            assert.deepStrictEqual(requests, expect.httpRequests, '[' + c.id + '] ajax 请求序列不符');
        }
        return;
    }

    throw new Error('[' + c.id + '] 未知用例 kind: ' + c.kind);
}

(async () => {
    const cases = loadCases();
    let passed = 0;
    for (const c of cases) {
        try {
            await runCase(c);
            passed++;
        } catch (err) {
            console.error('失败用例: ' + c.id + ' (' + c._file + ')');
            throw err;
        }
    }
    console.log('规则一致性夹具(TS 端)通过: ' + passed + ' 条');
})().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
});
