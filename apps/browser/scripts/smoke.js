/**
 * scripts/smoke.js — 浏览器版本地服务冒烟测试(不需要真实浏览器)
 *
 * 用 HTTP 模拟页面侧: SSE 收下行消息, POST /api/msg 发上行消息, 走完
 * 「ready → init → 上传小说 → 打开文件 → 书架 → 阅读 → 章节切换 → 设置」主链路。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const APP = path.join(__dirname, '..');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'r-novel-smoke-'));
const PORT = 18000 + Math.floor(Math.random() * 1000);

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function req(method, urlPath, { headers = {}, body = null } = {}) {
    return new Promise((resolve, reject) => {
        const req2 = http.request({ host: '127.0.0.1', port: PORT, path: urlPath, method, headers }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        });
        req2.on('error', reject);
        if (body) { req2.write(body); }
        req2.end();
    });
}

(async () => {
    const child = spawn(process.execPath, [path.join(APP, 'dist', 'cli.js'), '--no-open', '--port', String(PORT)], {
        env: { ...process.env, R_NOVEL_DATA_DIR: DATA_DIR, R_NOVEL_NO_OPEN: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let logs = '';
    child.stdout.on('data', (d) => { logs += d.toString(); });
    child.stderr.on('data', (d) => { logs += d.toString(); });

    try {
        // 0) 原生目录选择框约束: windowsHide 会让 FolderBrowserDialog 起在后台,
        //    用户看不到也点不到(表现为"点修改缓存路径没反应")。确定性检查防止回归。
        const shimSrc = fs.readFileSync(path.join(APP, 'src', 'vscodeShim.ts'), 'utf8');
        assert(!/windowsHide\s*:\s*true/.test(shimSrc),
            'pickFolderNative 不得用 windowsHide: true, 否则原生目录框起在后台用户看不到');

        // 1) 等 server.json 出现
        const infoFile = path.join(DATA_DIR, 'server.json');
        let info = null;
        for (let i = 0; i < 100 && !info; i++) {
            await sleep(100);
            try { info = JSON.parse(fs.readFileSync(infoFile, 'utf8')); } catch { info = null; }
        }
        assert(info, '服务未启动:\n' + logs);
        const token = info.token;
        assert(info.url.includes('token=' + token), '启动 URL 应带 token');

        const ping = JSON.parse((await req('GET', '/api/ping')).body.toString());
        assert.strictEqual(ping.app, 'r-novel');

        // 2) 页面资源
        const index = await req('GET', '/');
        assert.strictEqual(index.status, 200);
        assert(index.body.toString().includes('/assets/reader.js'), 'index.html 应引用 reader.js');
        const js = await req('GET', '/assets/reader.js');
        assert.strictEqual(js.status, 200);
        assert(js.body.length > 10000, 'reader.js 应有内容');
        const css = await req('GET', '/assets/reader.css');
        assert.strictEqual(css.status, 200);
        const bridge = await req('GET', '/assets/bridge.js');
        assert.strictEqual(bridge.status, 200);
        assert(bridge.body.toString().includes('__rNovelService'), 'bridge 应暴露侧栏本地服务接口');
        assert(bridge.body.toString().includes('rnovel://reconnect'), 'bridge 重连应尝试唤起本地服务协议');
        assert(bridge.body.toString().includes('__copy'), 'bridge 应支持宿主复制剪贴板事件');

        // 2.2) vscodeShim: 打开外部链接必须保留完整 URL(域名+查询参数); 写剪贴板通知页面
        {
            const { createVscodeShim } = require(path.join(APP, 'dist', 'vscodeShim.js'));
            const calls = { openExternal: [], folder: [], sent: [] };
            const fakeBridge = {
                send: (m) => calls.sent.push(m),
                hasClient: () => true,
                dialog: async () => undefined,
                openExternal: (t) => calls.openExternal.push(t),
                openFolder: (d) => calls.folder.push(d),
                onWebviewMessage: () => undefined,
                offWebviewMessage: () => undefined,
            };
            const shim = createVscodeShim(fakeBridge, { dataDir: DATA_DIR, exportsDir: DATA_DIR });
            const repo = 'https://shuyuan.yiove.com/book-source-collections';
            await shim.env.openExternal(shim.Uri.parse(repo));
            assert.strictEqual(calls.openExternal[0], repo, 'openExternal 必须收到完整链接(含域名), 实际 ' + calls.openExternal[0]);
            assert.strictEqual(shim.Uri.parse(repo).authority, 'shuyuan.yiove.com', 'Uri.parse 应保留 authority');
            assert.strictEqual(shim.Uri.parse(repo).path, '/book-source-collections', 'Uri.parse 应保留 path');
            await shim.env.clipboard.writeText(repo);
            assert.deepStrictEqual(calls.sent.find((m) => m && m.type === '__copy'), { type: '__copy', text: repo },
                '浏览器版复制应发 __copy 给页面写剪贴板');
        }

        // 2.5) 重连协议: rnovel:// 处理器命令指向启动器并带 --no-open(只起服务, 不开新页面)
        {
            const proto = require(path.join(APP, 'dist', 'serviceProtocol.js'));
            assert.strictEqual(proto.SERVICE_PROTOCOL, 'rnovel');
            assert.strictEqual(proto.SERVICE_PROTOCOL_URL, 'rnovel://reconnect');
            assert.strictEqual(proto.SERVICE_APP_NAME, '小说阅读器', '协议弹窗应用名应为中文产品名');
            const cmd = proto.protocolLaunchCommand(path.join(APP));
            assert(/launch\.vbs"?\s+--no-open/.test(cmd), '协议命令应运行 launch.vbs --no-open: ' + cmd);
            assert(cmd.includes('System32'), '协议命令应使用系统脚本宿主绝对路径: ' + cmd);
        }

        // 3) 无 token 访问 API 被拒
        const denied = await req('POST', '/api/msg', { body: '{}' });
        assert.strictEqual(denied.status, 403, '无 token 的 API 请求应被拒绝');

        // 3.5) 会话接口: 同源页面可读当前 token, 跨站请求被拒
        {
            const same = await req('GET', '/api/session', { headers: { 'sec-fetch-site': 'same-origin' } });
            assert.strictEqual(same.status, 200, '同源读取 /api/session 应成功');
            assert.strictEqual(JSON.parse(same.body.toString()).token, token, '/api/session 应返回当前 token');
            const cross = await req('GET', '/api/session', { headers: { 'sec-fetch-site': 'cross-site' } });
            assert.strictEqual(cross.status, 403, '跨站读取 /api/session 应被拒绝');
        }

        // 4) 连 SSE
        const messages = [];
        const dialogs = [];
        const sseReq = http.get({ host: '127.0.0.1', port: PORT, path: '/api/events?token=' + token }, (res) => {
            assert.strictEqual(res.statusCode, 200);
            let buf = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
                buf += chunk;
                let idx;
                while ((idx = buf.indexOf('\n\n')) >= 0) {
                    const frame = buf.slice(0, idx);
                    buf = buf.slice(idx + 2);
                    for (const line of frame.split('\n')) {
                        if (!line.startsWith('data: ')) { continue; }
                        const msg = JSON.parse(line.slice(6));
                        if (msg.type === '__dialog') { dialogs.push(msg); } else { messages.push(msg); }
                    }
                }
            });
        });
        sseReq.on('error', () => {});
        await sleep(150);

        const post = (msg) => req('POST', '/api/msg', {
            headers: { 'content-type': 'application/json', 'x-r-novel-token': token },
            body: JSON.stringify(msg),
        });
        const answerDialog = (id, value) => req('POST', '/api/dialog', {
            headers: { 'content-type': 'application/json', 'x-r-novel-token': token },
            body: JSON.stringify({ id, value }),
        });
        const waitFor = async (pred, tag, timeout = 6000) => {
            const start = Date.now();
            while (Date.now() - start < timeout) {
                const hit = messages.find(pred);
                if (hit) { return hit; }
                await sleep(40);
            }
            throw new Error('等待超时: ' + tag + '\n已收: ' + messages.map((m) => m.type).join(',') + '\n日志: ' + logs.slice(-800));
        };

        // 5) ready → init
        await post({ type: 'ready' });
        const init = await waitFor((m) => m.type === 'init', 'init');
        assert(init.payload && init.payload.protocolVersion >= 2, 'init 应带协议版本');
        assert.strictEqual(init.payload.filePath, '', '空书架 init 应为空态占位书');
        assert(Array.isArray(init.payload.sources), 'init 应带书源列表');

        // 6) 上传小说文件
        const bookText = ['第一章 初入江湖', '这是第一章的正文内容。', '第二段内容。', '第二章 风起云涌', '这是第二章的正文内容。', '第三章 大结局', '这是第三章的正文内容。'].join('\n');
        const up = await req('POST', '/api/upload?name=' + encodeURIComponent('测试小说.txt'), {
            headers: { 'x-r-novel-token': token, 'content-type': 'application/octet-stream' },
            body: Buffer.from(bookText, 'utf8'),
        });
        assert.strictEqual(up.status, 200);
        const uploaded = JSON.parse(up.body.toString());
        assert(uploaded.path && fs.existsSync(uploaded.path), '上传文件应落盘到书库目录');

        // 7) 打开文件(走 openFile → __dialog open → 回传路径)
        await post({ type: 'openFile' });
        const dlg = await (async () => {
            const start = Date.now();
            while (Date.now() - start < 4000) {
                const d = dialogs.find((x) => x.kind === 'open');
                if (d) { return d; }
                await sleep(40);
            }
            throw new Error('未收到 open 弹窗');
        })();
        await answerDialog(dlg.id, [uploaded.path]);
        const shelf = await waitFor((m) => m.type === 'shelf' && Array.isArray(m.items) && m.items.some((b) => b.title === '测试小说'), 'shelf');
        const book = shelf.items.find((b) => b.title === '测试小说');
        assert.strictEqual(book.totalChapters, 3, '应解析出 3 章');

        // 8) 打开这本书 → init 带章节与正文
        messages.length = 0;
        await post({ type: 'openBook', filePath: book.filePath });
        const init2 = await waitFor((m) => m.type === 'init' && m.payload && m.payload.filePath === book.filePath, 'init2');
        assert.strictEqual(init2.payload.chapters.length, 3);
        assert(init2.payload.paragraphs.length > 0, '应带第一章正文');
        // 本地书也要推已读标记(目录据此区分已读/未读; 以前按 !online 跳过导致本地书全灰)
        const marks1 = await waitFor(
            (m) => m.type === 'chapterMarks' && m.payload && Array.isArray(m.payload.read) && m.payload.read.includes(0),
            'chapterMarks(本地书)',
        );
        assert(Array.isArray(marks1.payload.cached), '本地书 chapterMarks 也应带 cached 数组(可为空)');

        // 9) 切到第二章 → 已读标记实时更新
        messages.length = 0;
        await post({ type: 'getChapter', index: 1, dir: 'next' });
        const chapter = await waitFor((m) => m.type === 'chapter' && m.payload && m.payload.index === 1, 'chapter');
        assert(chapter.payload.paragraphs.join('').includes('第二章'), '第二章正文应送达');
        const marks2 = await waitFor(
            (m) => m.type === 'chapterMarks' && m.payload && Array.isArray(m.payload.read)
                && m.payload.read.includes(0) && m.payload.read.includes(1),
            'chapterMarks(切章实时更新)',
        );
        assert(marks2, '切章后目录已读标记应实时补推');

        // 10) 改设置 → settings 回包 + state.json 落盘
        messages.length = 0;
        await post({ type: 'updateSettings', patch: { fontSize: 20, theme: 'green' } });
        const settings = await waitFor((m) => m.type === 'settings', 'settings');
        assert.strictEqual(settings.payload.fontSize, 20);
        assert.strictEqual(settings.payload.theme, 'green');
        const state = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'state.json'), 'utf8'));
        assert.strictEqual(state['novelReader.settings'].fontSize, 20, '设置应写入 state.json');
        assert(Array.isArray(state['novelReader.shelf']) && state['novelReader.shelf'].length === 1, '书架应落盘');

        // 10.5) 跨端实时同步: 模拟另一端(VS Code 插件)写共享目录 → 文件监听自动刷新并推给页面
        {
            const { FileMemento: SharedMemento } = require('@r-novel/host/sharedStore');
            const { toBookRef } = require('@r-novel/core/bookRef');
            const external = new SharedMemento(path.join(DATA_DIR, 'state.json'), { watch: false });
            // 磁盘上存的是相对标识(local:)，UI 消息里是绝对路径，按落盘格式比对
            const persistedPath = toBookRef(book.filePath, DATA_DIR);
            try {
                // 书架/进度
                const extShelf = external.get('novelReader.shelf', []).map((b) => ({ ...b }));
                const extBook = extShelf.find((b) => b.filePath === persistedPath);
                assert(extBook, '共享状态应有测试小说');
                extBook.chapterIndex = 2;
                extBook.updatedAt = Date.now() + 1000;
                messages.length = 0;
                await external.update('novelReader.shelf', extShelf);
                const shelfMsg = await waitFor(
                    (m) => m.type === 'shelf' && Array.isArray(m.items)
                        && m.items.some((b) => b.filePath === book.filePath && b.chapterIndex === 2),
                    'shelf(另一端写入)',
                    8000,
                );
                assert(shelfMsg, '另一端写书架进度后应自动推送 shelf');

                // 设置
                const extSettings = { ...external.get('novelReader.settings', {}) };
                extSettings.fontSize = 26;
                messages.length = 0;
                await external.update('novelReader.settings', extSettings);
                const settingsMsg = await waitFor(
                    (m) => m.type === 'settings' && m.payload && m.payload.fontSize === 26,
                    'settings(另一端写入)',
                    8000,
                );
                assert(settingsMsg, '另一端改设置后应自动推送 settings');
            } finally {
                external.close();
            }
        }

        // 10.6) 缓存路径跟随: 另一端改 cachePath → 浏览器端自动切换缓存目录, 上传落到新 <cachePath>/novel-books
        {
            const { FileMemento: SharedMemento } = require('@r-novel/host/sharedStore');
            const customCache = path.join(DATA_DIR, 'custom-cache');
            const external = new SharedMemento(path.join(DATA_DIR, 'state.json'), { watch: false });
            try {
                await external.update('novelReader.cachePath', customCache);
                const targetDir = path.join(customCache, 'novel-books');
                let ready = false;
                for (let i = 0; i < 40; i++) {
                    if (fs.existsSync(targetDir)) { ready = true; break; }
                    await sleep(150);
                }
                assert(ready, '另一端改缓存路径后应自动创建新的自动书库目录: ' + targetDir);
                const probe = await req('POST', '/api/upload?name=' + encodeURIComponent('缓存路径测试.txt'), {
                    headers: { 'x-r-novel-token': token, 'content-type': 'application/octet-stream' },
                    body: Buffer.from('第1章 测试\n正文内容', 'utf8'),
                });
                const probeJson = JSON.parse(probe.body.toString());
                assert(probeJson.ok && probeJson.path, '上传应成功: ' + probe.body.toString());
                assert.strictEqual(
                    path.resolve(probeJson.path).toLowerCase(),
                    path.resolve(targetDir, '缓存路径测试.txt').toLowerCase(),
                    '上传应落到新缓存路径的 novel-books: ' + probeJson.path,
                );
                try { fs.unlinkSync(probeJson.path); } catch { /* ignore */ }
                await external.update('novelReader.cachePath', '');
            } finally {
                external.close();
            }
        }

        // 11) 单实例: 再启动一次 --no-open 应识别到已有实例并直接退出(不会占新端口)
        const second = spawn(process.execPath, [path.join(APP, 'dist', 'cli.js'), '--no-open', '--port', String(PORT)], {
            env: { ...process.env, R_NOVEL_DATA_DIR: DATA_DIR, R_NOVEL_NO_OPEN: '1' },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let secondOut = '';
        second.stdout.on('data', (d) => { secondOut += d.toString(); });
        const secondExit = await new Promise((resolve) => second.on('close', resolve));
        assert.strictEqual(secondExit, 0, '第二个实例应正常退出');
        assert(secondOut.includes('已在运行'), '第二个实例应识别到已有服务: ' + secondOut);

        // 12) 退出
        const bye = await req('POST', '/api/exit', { headers: { 'x-r-novel-token': token } });
        assert.strictEqual(bye.status, 200);
        const exitCode = await new Promise((resolve) => {
            const t = setTimeout(() => resolve('timeout'), 4000);
            child.on('close', (code) => { clearTimeout(t); resolve(code); });
        });
        assert(exitCode === 0, '服务应正常退出, 实际: ' + exitCode);
        assert(!fs.existsSync(infoFile), '退出后应清理 server.json');
        // 回归: 退出时面板 dispose 会触发 onDidDispose → 再进 dispose();
        // 曾经因 panel.dispose() 非幂等无限递归, 报 RangeError(Maximum call stack size exceeded)
        await sleep(80);
        assert(!/RangeError|Maximum call stack|Exception in PromiseReject/.test(logs), '退出时不应有未捕获异常: ' + logs.slice(-600));
        sseReq.destroy();

        // 13) 重连: 服务重启后 token 会变, 旧页面通过 /api/session 取新 token 重建 SSE 并补发 ready 重下 init
        const child2 = spawn(process.execPath, [path.join(APP, 'dist', 'cli.js'), '--no-open', '--port', String(PORT)], {
            env: { ...process.env, R_NOVEL_DATA_DIR: DATA_DIR, R_NOVEL_NO_OPEN: '1' },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let logs2 = '';
        child2.stdout.on('data', (d) => { logs2 += d.toString(); });
        child2.stderr.on('data', (d) => { logs2 += d.toString(); });
        try {
            let info2 = null;
            for (let i = 0; i < 100 && !info2; i++) {
                await sleep(100);
                try { info2 = JSON.parse(fs.readFileSync(infoFile, 'utf8')); } catch { info2 = null; }
            }
            assert(info2, '重启后的服务未启动:\n' + logs2);
            assert.notStrictEqual(info2.token, token, '重启后 token 应更新');
            const sess = await req('GET', '/api/session', { headers: { 'sec-fetch-site': 'same-origin' } });
            assert.strictEqual(sess.status, 200);
            const newToken = JSON.parse(sess.body.toString()).token;
            assert.strictEqual(newToken, info2.token, '重连应从 /api/session 拿到当前 token');
            const oldDenied = await req('POST', '/api/msg', { headers: { 'x-r-novel-token': token }, body: '{}' });
            assert.strictEqual(oldDenied.status, 403, '旧 token 在服务重启后应失效');
            // 用新 token 重建 SSE(等价于页面侧重连) → ready → 重新收到 init
            const reMsgs = [];
            const reSse = http.get({ host: '127.0.0.1', port: PORT, path: '/api/events?token=' + newToken }, (res) => {
                assert.strictEqual(res.statusCode, 200);
                let buf = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => {
                    buf += chunk;
                    let idx;
                    while ((idx = buf.indexOf('\n\n')) >= 0) {
                        const frame = buf.slice(0, idx);
                        buf = buf.slice(idx + 2);
                        for (const line of frame.split('\n')) {
                            if (line.startsWith('data: ')) { reMsgs.push(JSON.parse(line.slice(6))); }
                        }
                    }
                });
            });
            reSse.on('error', () => {});
            await sleep(150);
            await req('POST', '/api/msg', {
                headers: { 'content-type': 'application/json', 'x-r-novel-token': newToken },
                body: JSON.stringify({ type: 'ready' }),
            });
            let reInit = null;
            for (let i = 0; i < 100 && !reInit; i++) {
                reInit = reMsgs.find((m) => m.type === 'init') || null;
                if (!reInit) { await sleep(40); }
            }
            assert(reInit && reInit.payload, '重连后 ready 应重新收到 init');
            reSse.destroy();
            await req('POST', '/api/exit', { headers: { 'x-r-novel-token': newToken } });
            const code2 = await new Promise((resolve) => {
                const t = setTimeout(() => resolve('timeout'), 4000);
                child2.on('close', (code) => { clearTimeout(t); resolve(code); });
            });
            assert(code2 === 0, '重启后的服务应正常退出, 实际: ' + code2);
        } catch (err) {
            try { child2.kill(); } catch { /* ignore */ }
            throw err;
        }

        console.log('浏览器版本地服务冒烟测试通过 ✔ (静态页/SSE/会话/消息/上传/书架/阅读/设置/单实例/退出/重启重连)');
    } catch (err) {
        console.error('SMOKE FAILED:', err && err.message);
        console.error('--- 服务日志 ---\n' + logs);
        try { child.kill(); } catch { /* ignore */ }
        process.exit(1);
    }
})();
