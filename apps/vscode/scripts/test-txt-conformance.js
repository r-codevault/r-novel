/**
 * test-txt-conformance.js — 跨端 TXT 编码/分章一致性夹具（TS 端执行器）
 *
 * 读取 fixtures/txt-conformance/*.json，逐条断言 encoding.ts / novelParser.ts 行为。
 * Kotlin 端 :novel-core 单测读取同一批文件（见 docs/app-development-guide.md §5.8）。
 *
 * 用例结构:
 *   { kind: 'encoding', id, bytesBase64, expect: { encoding, text } }
 *   { kind: 'parser', id, fileName, encoding, text,
 *     expect: { title, author, totalWords, chapters: [{ title, wordCount, content }] } }
 *
 * encoding 用例比较前会去掉结果中的 U+FEFF（BOM 是否保留不作为跨端契约）。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { decodeBuffer } = require('@r-novel/core/encoding');
const { parseNovel } = require('@r-novel/core/novelParser');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DIR = path.join(ROOT, 'fixtures', 'txt-conformance');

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

function stripBom(text) {
    return String(text || '').replace(/\uFEFF/g, '');
}

function runCase(c) {
    const expect = c.expect || {};

    if (c.kind === 'encoding') {
        const buf = Buffer.from(c.bytesBase64, 'base64');
        const r = decodeBuffer(buf);
        assert.strictEqual(r.encoding, expect.encoding, '[' + c.id + '] 编码识别不符');
        assert.strictEqual(stripBom(r.text), expect.text, '[' + c.id + '] 解码文本不符');
        return;
    }

    if (c.kind === 'parser') {
        const novel = parseNovel(c.text, c.fileName, c.encoding || 'utf8');
        if (Object.prototype.hasOwnProperty.call(expect, 'title')) {
            assert.strictEqual(novel.bookTitle, expect.title, '[' + c.id + '] bookTitle 不符');
        }
        if (Object.prototype.hasOwnProperty.call(expect, 'author')) {
            assert.strictEqual(novel.author, expect.author, '[' + c.id + '] author 不符');
        }
        if (Object.prototype.hasOwnProperty.call(expect, 'totalWords')) {
            assert.strictEqual(novel.totalWords, expect.totalWords, '[' + c.id + '] totalWords 不符');
        }
        if (expect.chapters) {
            assert.strictEqual(novel.chapters.length, expect.chapters.length, '[' + c.id + '] 章节数不符');
            for (let i = 0; i < expect.chapters.length; i++) {
                const want = expect.chapters[i];
                const got = novel.chapters[i];
                if (want.title !== undefined) {
                    assert.strictEqual(got.title, want.title, '[' + c.id + '] 第 ' + (i + 1) + ' 章标题不符');
                }
                if (want.content !== undefined) {
                    assert.strictEqual(got.content, want.content, '[' + c.id + '] 第 ' + (i + 1) + ' 章正文不符');
                }
                if (want.wordCount !== undefined) {
                    assert.strictEqual(got.wordCount, want.wordCount, '[' + c.id + '] 第 ' + (i + 1) + ' 章字数不符');
                }
            }
        }
        return;
    }

    throw new Error('[' + c.id + '] 未知用例 kind: ' + c.kind);
}

const cases = loadCases();
for (const c of cases) {
    try {
        runCase(c);
    } catch (err) {
        console.error('失败用例: ' + c.id + ' (' + c._file + ')');
        throw err;
    }
}
console.log('TXT 编码/分章夹具(TS 端)通过: ' + cases.length + ' 条');
