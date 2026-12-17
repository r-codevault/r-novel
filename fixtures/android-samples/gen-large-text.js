/**
 * gen-large-text.js — 生成 5MB 性能测试 TXT（重复拼接样例正文的章节）
 *
 * 用法: node fixtures/android-samples/gen-large-text.js [目标路径] [目标大小MB]
 * 默认输出 fixtures/android-samples/texts/_generated-5mb.txt（已被 .gitignore 忽略，不提交）。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const out = path.resolve(process.argv[2] || path.join(__dirname, 'texts', '_generated-5mb.txt'));
const targetMB = Number(process.argv[3] || 5);
const src = path.join(__dirname, 'texts', '《雾港来信》作者：示例作者.txt');
const sample = fs.readFileSync(src, 'utf8');

const marker = '第一章 潮声';
const body = sample.slice(sample.indexOf(marker));
const targetBytes = targetMB * 1024 * 1024;

const parts = [sample.slice(0, sample.indexOf(marker))];
let size = Buffer.byteLength(parts[0], 'utf8');
let i = 0;
while (size < targetBytes) {
    i++;
    const chapterNo = i * 4 + 1;
    const chunk = body
        .replace(/第一章 潮声/g, '第' + chapterNo + '章 潮声')
        .replace(/第二章 灯塔/g, '第' + (chapterNo + 1) + '章 灯塔')
        .replace(/第三章 回信/g, '第' + (chapterNo + 2) + '章 回信')
        .replace(/第四章 天亮/g, '第' + (chapterNo + 3) + '章 天亮');
    parts.push(chunk);
    size += Buffer.byteLength(chunk, 'utf8');
}
fs.writeFileSync(out, parts.join('\n'));
console.log('已生成: ' + out + ' (' + (fs.statSync(out).size / 1024 / 1024).toFixed(2) + ' MB)');
