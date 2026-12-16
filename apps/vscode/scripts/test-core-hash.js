/**
 * test-core-hash.js — 纯 JS 摘要/编码 + 默认 @js 执行器 单测
 *
 * 锁定:
 *  1. core/util/hash 的 sha1 / md5 / sha256 / hmac / base64 输出与 Node crypto 完全一致
 *  2. core/rules/sandbox 的默认执行器(不依赖 vm/crypto)能跑通 @js 规则常用 API
 *     (Node 宿主会用 vm 版覆盖; 这里单独验证平台无关兜底实现)
 */
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const { sha1Hex, md5Hex, sha256Hex, hmacHex, base64Encode, base64Decode } = require('@r-novel/core/util/hash');
const { runJsScriptDefault } = require('@r-novel/core/rules/sandbox');

const SAMPLES = ['', 'abc', '遮天', '第一章 初临起源大陆', 'hello world 123 !@#', 'a'.repeat(1000), '表情😀🎉混合'];

for (const s of SAMPLES) {
  assert.strictEqual(sha1Hex(s), crypto.createHash('sha1').update(s, 'utf8').digest('hex'), 'sha1 mismatch: ' + s.slice(0, 20));
  assert.strictEqual(md5Hex(s), crypto.createHash('md5').update(s, 'utf8').digest('hex'), 'md5 mismatch: ' + s.slice(0, 20));
  assert.strictEqual(sha256Hex(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'), 'sha256 mismatch: ' + s.slice(0, 20));
  assert.strictEqual(base64Encode(s), Buffer.from(s, 'utf8').toString('base64'), 'base64 encode mismatch');
  assert.strictEqual(base64Decode(base64Encode(s)), s, 'base64 decode roundtrip mismatch');
}

for (const algo of ['sha1', 'sha256', 'md5']) {
  for (const [data, key] of [['', 'k'], ['data', 'key'], ['遮天', '密钥'], ['x'.repeat(200), 'y'.repeat(100)]]) {
    assert.strictEqual(
      hmacHex(algo, data, key),
      crypto.createHmac(algo, key).update(data, 'utf8').digest('hex'),
      'hmac mismatch: ' + algo
    );
  }
}

(async () => {
  // 默认执行器(无 vm): 变量绑定 / java.* / 多语句 / return / ajax 占位重放
  {
    const v = await runJsScriptDefault('key + "|" + page + "|" + baseUrl', { baseUrl: 'https://a.com', key: '遮天', page: 2 });
    assert.strictEqual(v, '遮天|2|https://a.com');
  }
  {
    const v = await runJsScriptDefault('java.md5Encode("abc")', { baseUrl: '' });
    assert.strictEqual(v, '900150983cd24fb0d6963f7d28e17f72');
    const b = await runJsScriptDefault('java.base64Encode("中文")', { baseUrl: '' });
    assert.strictEqual(b, Buffer.from('中文', 'utf8').toString('base64'));
    const h = await runJsScriptDefault('java.HMacHex("HmacSHA1", "data", "key")', { baseUrl: '' });
    assert.strictEqual(h, crypto.createHmac('sha1', 'key').update('data').digest('hex'));
  }
  {
    const v = await runJsScriptDefault('var a = 1; var b = 2; a + b', { baseUrl: '' });
    assert.strictEqual(v, '3');
  }
  {
    const v = await runJsScriptDefault('return "r" + key', { baseUrl: '', key: 'K' });
    assert.strictEqual(v, 'rK');
  }
  {
    // ajax: 第一遍返回占位空串并记录 URL, 请求完成后重放
    let calls = 0;
    const v = await runJsScriptDefault('java.ajax(baseUrl + "/api") + "!"', {
      baseUrl: 'https://x.com',
      http: { ajax: async (u) => { calls += 1; assert.strictEqual(u, 'https://x.com/api'); return 'TOKEN'; } },
    });
    assert.strictEqual(v, 'TOKEN!');
    assert.strictEqual(calls, 1);
  }
  {
    // globals 暴露为自由变量
    const v = await runJsScriptDefault('book_id + "-" + result', { baseUrl: '', globals: { book_id: '42' } });
    assert.strictEqual(v, '42-');
  }
  console.log('core 纯 JS 摘要/编码 + 默认 @js 执行器: 通过');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
