/**
 * bridge.js — 浏览器版「VS Code webview 桥」
 *
 * 1) 提供 window.acquireVsCodeApi(): 与 VS Code webview 同形(postMessage / getState / setState)
 *      - postMessage  → POST /api/msg(消息协议原样)
 *      - 下行消息      ← EventSource /api/events → window.dispatchEvent(new MessageEvent('message'))
 * 2) 宿主交互协议(__dialog): 网页模态框(确认 / 输入 / 列表 / 选文件上传 / 另存文件名 / 剪贴板)
 * 3) 宿主事件: __toast / __copy / __download / __title / __focus
 * 4) 本地服务连接状态 + 「重连」「退出服务」: 通过 window.__rNovelService 暴露给左侧侧边栏(SideMenu)渲染
 *      - 服务断开(后台进程退出/重启/休眠失联)时状态点变红并提示, 此时点界面不会再"没反应也没提示"
 *      - 「重连」/ 服务恢复后自动重连: 重新取 /api/session 的 token、重建 SSE、补发 ready 让宿主重下 init
 */
(function () {
  'use strict';

  var TOKEN = '';
  try { TOKEN = new URLSearchParams(location.search).get('token') || ''; } catch (e) { /* ignore */ }
  var savedState = null;
  try { savedState = JSON.parse(sessionStorage.getItem('r-novel.state') || 'null'); } catch (e) { savedState = null; }

  function api(path, opts) {
    opts = opts || {};
    var headers = opts.headers || {};
    headers['x-r-novel-token'] = TOKEN;
    opts.headers = headers;
    return fetch(path, opts);
  }

  // ---------------------------------------------------------------- 连接状态

  // connecting(首次握手) | online | reconnecting(短暂重连中) | offline(服务未运行/会话失效) | exited(用户主动退出)
  var conn = 'connecting';
  var offlineReason = '';
  var sse = null;
  var everOpened = false;
  var lastSeen = 0;
  var lastErrAt = 0;
  var probeTimer = null;
  var pollTimer = null;
  var reconnecting = null;
  var lastHintAt = 0;
  /** 已触发 rnovel:// 协议唤起服务(等待/覆盖 9s) */
  var serviceLaunching = false;
  var autoStartTimer = null;
  var AUTO_START_WAIT_MS = 20000;
  /** 侧边栏(SideMenu)订阅连接状态: cb(conn) */
  var serviceListeners = [];

  // SSE 连接建立前的上行消息先排队: 页面 onMounted 会立刻发 ready, 若此时 /api/events
  // 还没握手完成, 宿主没有连接可回包, init 会直接丢失(表现为页面停在空态/旧主题)。
  var pendingPosts = [];

  // ---------------------------------------------------------------- acquireVsCodeApi

  function postToHost(msg) {
    api('/api/msg', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(msg),
    }).catch(function (err) {
      console.error('[r-novel] postMessage 失败', err);
      // 明明是 online 却发不出去: 连接多半已经断了, 立刻进入探测
      if (conn === 'online') {
        lastErrAt = Date.now();
        setConn('reconnecting');
        scheduleProbe(150);
      }
    });
  }

  window.acquireVsCodeApi = function () {
    return {
      postMessage: function (msg) {
        if (conn === 'online' && sse && sse.readyState === 1) { postToHost(msg); return; }
        // ready 是"页面已挂载"的一次性握手: 先留着, 连上后补发; 重连时 onSseOpen 会再补一次
        if (msg && msg.type === 'ready') { pendingPosts.push(msg); return; }
        if (!everOpened || conn === 'connecting' || conn === 'reconnecting') {
          // 首次握手 / 短暂重连窗口: 少量排队, 连上后按序补发
          pendingPosts.push(msg);
          if (pendingPosts.length > 80) { pendingPosts.shift(); }
          return;
        }
        // 已确认断开: 不再默默吞掉点击, 给出可见提示
        notifyOfflineHint();
      },
      getState: function () { return savedState; },
      setState: function (s) {
        savedState = s;
        try { sessionStorage.setItem('r-novel.state', JSON.stringify(s)); } catch (e) { /* ignore */ }
        return s;
      },
    };
  };

  // ---------------------------------------------------------------- 小工具

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function el(tag, cls, html) {
    var node = document.createElement(tag);
    if (cls) { node.className = cls; }
    if (html != null) { node.innerHTML = html; }
    return node;
  }

  // ---------------------------------------------------------------- toast

  var toastWrap = null;
  function toast(level, message) {
    if (!toastWrap) {
      toastWrap = el('div');
      toastWrap.id = 'rn-toast-wrap';
      document.body.appendChild(toastWrap);
    }
    var item = el('div', 'rn-toast' + (level === 'error' ? ' rn-toast-error' : level === 'warn' ? ' rn-toast-warn' : ''));
    item.textContent = String(message == null ? '' : message);
    toastWrap.appendChild(item);
    setTimeout(function () {
      item.classList.add('rn-toast-out');
      setTimeout(function () { if (item.parentNode) { item.parentNode.removeChild(item); } }, 320);
    }, 3400);
  }

  // ---------------------------------------------------------------- 模态框

  var modal = null;          // { overlay, close }
  var dialogQueue = [];

  function closeModal(value, replyFn) {
    if (modal) {
      var m = modal;
      modal = null;
      if (m.overlay && m.overlay.parentNode) { m.overlay.parentNode.removeChild(m.overlay); }
      if (m.onKey) { document.removeEventListener('keydown', m.onKey, true); }
      if (replyFn) { replyFn(value); }
    }
    if (dialogQueue.length > 0) {
      var next = dialogQueue.shift();
      openDialog(next.msg, next.reply);
    }
  }

  function showCard(build) {
    var overlay = el('div', 'rn-overlay');
    var card = el('div', 'rn-card');
    overlay.appendChild(card);
    overlay.addEventListener('mousedown', function (e) {
      if (e.target === overlay) { closeModal(null, modal && modal.reply); }
    });
    document.body.appendChild(overlay);
    var onKey = function (e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeModal(null, modal && modal.reply);
      }
    };
    document.addEventListener('keydown', onKey, true);
    modal = { overlay: overlay, card: card, onKey: onKey, reply: null };
    build(card);
    return modal;
  }

  function actionsRow(buttons) {
    var row = el('div', 'rn-card-actions');
    buttons.forEach(function (b) {
      var btn = el('button', 'rn-btn' + (b.primary ? ' rn-btn-primary' : ''));
      btn.type = 'button';
      btn.textContent = b.label;
      btn.addEventListener('click', b.onClick);
      row.appendChild(btn);
    });
    return row;
  }

  function openDialog(msg, reply) {
    var kind = msg.kind;

    if (kind === 'confirm') {
      showCard(function (card) {
        modal.reply = reply;
        if (msg.message) { card.appendChild(el('div', 'rn-card-msg', esc(msg.message))); }
        if (msg.detail) { card.appendChild(el('div', 'rn-card-detail', esc(msg.detail))); }
        var buttons = (msg.items || []).map(function (label, i) {
          return {
            label: String(label),
            primary: i === 0,
            onClick: function () { closeModal(String(label), reply); },
          };
        });
        buttons.push({ label: '取消', onClick: function () { closeModal(null, reply); } });
        card.appendChild(actionsRow(buttons));
      });
      return;
    }

    if (kind === 'input') {
      showCard(function (card) {
        modal.reply = reply;
        if (msg.title) { card.appendChild(el('div', 'rn-card-title', esc(msg.title))); }
        if (msg.prompt) { card.appendChild(el('div', 'rn-card-msg', esc(msg.prompt))); }
        var body = el('div', 'rn-card-body');
        var input = document.createElement('input');
        input.type = msg.password ? 'password' : 'text';
        input.value = msg.value || '';
        input.placeholder = msg.placeHolder || '';
        body.appendChild(input);
        card.appendChild(body);
        var submit = function () { closeModal(input.value, reply); };
        input.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') { e.preventDefault(); submit(); }
        });
        card.appendChild(actionsRow([
          { label: '确定', primary: true, onClick: submit },
          { label: '取消', onClick: function () { closeModal(null, reply); } },
        ]));
        setTimeout(function () { input.focus(); input.select(); }, 30);
      });
      return;
    }

    if (kind === 'pick') {
      showCard(function (card) {
        modal.reply = reply;
        if (msg.title) { card.appendChild(el('div', 'rn-card-title', esc(msg.title))); }
        if (msg.placeHolder) { card.appendChild(el('div', 'rn-card-detail', esc(msg.placeHolder))); }
        var list = el('div', 'rn-pick-list rn-card-body');
        (msg.items || []).forEach(function (it, i) {
          var btn = el('button', 'rn-pick-item' + (it.picked ? ' is-picked' : ''));
          btn.type = 'button';
          var html = esc(it.label || '');
          if (it.description) { html += '<span class="rn-pick-desc">' + esc(it.description) + '</span>'; }
          if (it.detail) { html += '<span class="rn-pick-detail">' + esc(it.detail) + '</span>'; }
          btn.innerHTML = html;
          btn.addEventListener('click', function () { closeModal(i, reply); });
          list.appendChild(btn);
        });
        card.appendChild(list);
        card.appendChild(actionsRow([{ label: '取消', onClick: function () { closeModal(null, reply); } }]));
      });
      return;
    }

    if (kind === 'save') {
      showCard(function (card) {
        modal.reply = reply;
        card.appendChild(el('div', 'rn-card-title', esc(msg.title || '导出文件')));
        var body = el('div', 'rn-card-body');
        var input = document.createElement('input');
        input.type = 'text';
        input.value = msg.defaultName || '';
        body.appendChild(input);
        card.appendChild(body);
        card.appendChild(el('div', 'rn-hint', '文件会保存到本机数据目录的 exports 文件夹，并自动触发浏览器下载。'));
        var submit = function () {
          var v = input.value.trim();
          closeModal(v || null, reply);
        };
        input.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') { e.preventDefault(); submit(); }
        });
        card.appendChild(actionsRow([
          { label: String(msg.saveLabel || '保存'), primary: true, onClick: submit },
          { label: '取消', onClick: function () { closeModal(null, reply); } },
        ]));
        setTimeout(function () { input.focus(); input.select(); }, 30);
      });
      return;
    }

    if (kind === 'open') {
      showCard(function (card) {
        modal.reply = reply;
        card.appendChild(el('div', 'rn-card-title', esc(msg.title || '选择文件')));
        var body = el('div', 'rn-card-body');
        var input = document.createElement('input');
        input.type = 'file';
        input.style.display = 'none';
        if (msg.canSelectMany) { input.multiple = true; }
        if (msg.exts && msg.exts.length) {
          input.accept = msg.exts.map(function (e) { return '.' + e; }).join(',');
        }
        body.appendChild(input);
        var hint = el('div', 'rn-hint', msg.dir === 'imports' ? '选中的文件仅用于本次导入，不会进入书库。' : (msg.canSelectMany ? '可一次选择多个文件，选中的文件会保存到本机书库目录。' : '选中的文件会保存到本机书库目录。'));
        body.appendChild(hint);
        card.appendChild(body);
        var busy = false;
        var pick = function () { if (!busy) { input.value = ''; input.click(); } };
        input.addEventListener('change', function () {
          var files = Array.prototype.slice.call(input.files || []);
          if (!files.length) { return; }
          busy = true;
          hint.textContent = '正在保存 ' + files.length + ' 个文件…';
          var paths = [];
          var chain = Promise.resolve();
          files.forEach(function (file) {
            chain = chain.then(function () {
              return fetch('/api/upload?name=' + encodeURIComponent(file.name) + (msg.dir ? '&dir=' + encodeURIComponent(msg.dir) : ''), {
                method: 'POST',
                headers: { 'x-r-novel-token': TOKEN, 'content-type': 'application/octet-stream' },
                body: file,
              }).then(function (r) { return r.json(); }).then(function (data) {
                if (data && data.path) { paths.push(data.path); }
              });
            });
          });
          chain.then(function () {
            busy = false;
            closeModal(paths.length ? paths : null, reply);
          }, function () {
            busy = false;
            hint.textContent = '上传失败，请重试。';
          });
        });
        card.appendChild(actionsRow([
          { label: '选择文件…', primary: true, onClick: pick },
          { label: '取消', onClick: function () { closeModal(null, reply); } },
        ]));
      });
      return;
    }

    // 未知类型: 直接回 null, 避免宿主一直等
    reply(null);
  }

  // ---------------------------------------------------------------- 宿主事件

  /** 写系统剪贴板(宿主 clipboard.writeText → __copy): 优先异步 Clipboard API, 失败回退 execCommand */
  function copyText(text) {
    var value = String(text == null ? '' : text);
    var fallback = function () {
      try {
        var ta = document.createElement('textarea');
        ta.value = value;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        if (ta.parentNode) { ta.parentNode.removeChild(ta); }
      } catch (e) { /* ignore */ }
    };
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(value).catch(fallback);
        return;
      }
    } catch (e) { /* ignore */ }
    fallback();
  }

  function handleHostEvent(msg) {
    switch (msg.type) {
      case '__toast':
        toast(msg.level || 'info', msg.message);
        break;
      case '__copy':
        copyText(msg.text);
        break;
      case '__dialog':
        if (modal) {
          dialogQueue.push({ msg: msg, reply: makeReply(msg.id) });
        } else {
          openDialog(msg, makeReply(msg.id));
        }
        break;
      case '__download': {
        var a = document.createElement('a');
        a.href = '/api/download?name=' + encodeURIComponent(msg.name) + '&token=' + encodeURIComponent(TOKEN);
        a.download = msg.name || '';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { if (a.parentNode) { a.parentNode.removeChild(a); } }, 800);
        break;
      }
      case '__title':
        if (msg.title) { document.title = String(msg.title); }
        break;
      case '__focus':
        try { window.focus(); } catch (e) { /* ignore */ }
        break;
      case '__hb':
        break;
      default:
        break;
    }
  }

  function makeReply(id) {
    return function (value) {
      api('/api/dialog', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: id, value: value === undefined ? null : value }),
      }).catch(function () { /* ignore */ });
    };
  }

  // ---------------------------------------------------------------- SSE

  function onSseOpen() {
    lastSeen = Date.now();
    if (probeTimer) { clearTimeout(probeTimer); probeTimer = null; }
    if (autoStartTimer) { clearTimeout(autoStartTimer); autoStartTimer = null; }
    serviceLaunching = false;
    stopPolling();
    var wasOpened = everOpened;
    everOpened = true;
    offlineReason = '';
    setConn('online');
    // 连接就绪后按序补发挂起的上行消息(如 ready)
    var queued = pendingPosts;
    pendingPosts = [];
    var sentReady = false;
    for (var i = 0; i < queued.length; i++) {
      if (queued[i] && queued[i].type === 'ready') { sentReady = true; }
      postToHost(queued[i]);
    }
    // 重连成功: 让宿主重发 init, 把断线期间/服务重启后的最新数据拉回来
    if (wasOpened) {
      if (!sentReady) { postToHost({ type: 'ready' }); }
      toast('info', '已重新连接本地服务');
    }
  }

  function onSseError() {
    lastErrAt = Date.now();
    if (conn === 'online') { setConn('reconnecting'); }
    scheduleProbe(350);
  }

  function openSSE() {
    return new Promise(function (resolve) {
      if (sse) { try { sse.close(); } catch (e) { /* ignore */ } sse = null; }
      var es;
      try {
        es = new EventSource('/api/events?token=' + encodeURIComponent(TOKEN));
      } catch (e) {
        resolve(false);
        return;
      }
      sse = es;
      var settled = false;
      var timer = setTimeout(function () {
        if (!settled) { settled = true; resolve(false); }
      }, 3500);
      es.onopen = function () {
        if (sse !== es) { return; }
        if (!settled) { settled = true; clearTimeout(timer); resolve(true); }
        onSseOpen();
      };
      es.onmessage = function (ev) {
        if (sse !== es) { return; }
        lastSeen = Date.now();
        var msg;
        try { msg = JSON.parse(ev.data); } catch (e) { return; }
        if (msg && typeof msg.type === 'string' && msg.type.indexOf('__') === 0) {
          handleHostEvent(msg);
          return;
        }
        window.dispatchEvent(new MessageEvent('message', { data: msg }));
      };
      es.onerror = function () {
        if (sse !== es) { return; }
        if (!settled && es.readyState === 2) {
          // token 失效/路径被拒: 不再自动重试, 立即交给探测/会话刷新流程
          settled = true;
          clearTimeout(timer);
          resolve(false);
        }
        if (settled) { onSseError(); }
        else {
          lastErrAt = Date.now();
          scheduleProbe(800);
        }
      };
    });
  }

  function pingServer() {
    return new Promise(function (resolve) {
      var ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = setTimeout(function () { if (ac) { try { ac.abort(); } catch (e) { /* ignore */ } } }, 1500);
      fetch('/api/ping', { cache: 'no-store', signal: ac ? ac.signal : undefined })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          clearTimeout(timer);
          resolve(!!(j && j.app === 'r-novel'));
        }, function () {
          clearTimeout(timer);
          resolve(false);
        });
    });
  }

  function scheduleProbe(delay) {
    if (conn === 'exited' || conn === 'offline') { return; }
    if (probeTimer) { return; }
    probeTimer = setTimeout(function () {
      probeTimer = null;
      void runProbe();
    }, typeof delay === 'number' ? delay : 400);
  }

  function runProbe() {
    if (conn === 'exited' || conn === 'offline') { return; }
    if (sse && sse.readyState === 1) {
      if (conn !== 'online') { onSseOpen(); }
      return;
    }
    pingServer().then(function (alive) {
      if (sse && sse.readyState === 1) { return; }
      if (!alive) { enterOffline('down'); return; }
      // 服务还在: EventSource 若在自动重试, 先给它一点时间; 超过窗口仍连不上 → 刷新会话重开
      var stillConnecting = sse && sse.readyState === 0;
      if (stillConnecting && Date.now() - lastErrAt < 2500) {
        scheduleProbe(700);
        return;
      }
      void reconnectNow(false);
    });
  }

  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  function startPolling() {
    if (pollTimer) { return; }
    pollTimer = setInterval(function () {
      if ((conn !== 'offline' && conn !== 'exited') || reconnecting) { return; }
      pingServer().then(function (alive) {
        if (!alive || (conn !== 'offline' && conn !== 'exited') || reconnecting) { return; }
        stopPolling();
        void reconnectNow(false);
      });
    }, 2000);
  }

  function enterOffline(reason, silent) {
    var prev = conn;
    var prevReason = offlineReason;
    offlineReason = reason;
    if (sse) { try { sse.close(); } catch (e) { /* ignore */ } sse = null; }
    if (probeTimer) { clearTimeout(probeTimer); probeTimer = null; }
    // 只保留 ready 握手; 丢弃断开期间积压的操作, 避免重连后把过期点击重放给宿主
    pendingPosts = pendingPosts.filter(function (m) { return m && m.type === 'ready'; });
    setConn('offline');
    startPolling();
    if (!silent && (prev !== 'offline' || prevReason !== reason)) {
      if (reason === 'down') {
        toast('error', '本地服务已断开（后台服务未运行），在左侧栏底部点「重连」可自动重新启动');
      } else if (reason === 'auth') {
        toast('error', '本地服务重连失败，请刷新页面或重新从桌面图标打开');
      }
    }
  }

  /** 服务重启后 token 会变: 同源页面可读取当前会话 token 并更新地址栏, 刷新页面也能继续用 */
  function refreshSessionToken() {
    return fetch('/api/session', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (j && typeof j.token === 'string' && j.token && j.token !== TOKEN) {
          TOKEN = j.token;
          try {
            history.replaceState(null, '', location.pathname + '?token=' + encodeURIComponent(TOKEN));
          } catch (e) { /* ignore */ }
        }
        return true;
      }, function () { return false; });
  }

  function reconnectNow(manual, autoStartPending) {
    if (reconnecting) { return reconnecting; }
    if (probeTimer) { clearTimeout(probeTimer); probeTimer = null; }
    stopPolling();
    offlineReason = '';
    if (sse) { try { sse.close(); } catch (e) { /* ignore */ } sse = null; }
    setConn('reconnecting');
    var p = pingServer().then(function (alive) {
      if (!alive) {
        enterOffline('down', true);
        if (manual && !autoStartPending) {
          toast('warn', '本地服务未运行：在左侧栏底部点「重连」可自动启动，或双击桌面图标');
        }
        return false;
      }
      return refreshSessionToken().then(function () { return openSSE(); }).then(function (ok) {
        if (ok) { return true; }
        enterOffline('auth', true);
        if (manual) { toast('error', '仍无法连接本地服务，请刷新页面或重新从桌面图标打开'); }
        return false;
      });
    });
    reconnecting = p;
    p.then(function () { if (reconnecting === p) { reconnecting = null; } },
           function () { if (reconnecting === p) { reconnecting = null; } });
    return p;
  }

  // ---------------------------------------------------------------- 侧边栏: 连接状态 + 重连 / 退出服务

  function notifyService() {
    for (var i = 0; i < serviceListeners.length; i++) {
      try { serviceListeners[i](conn); } catch (e) { /* ignore */ }
    }
  }

  function setConn(state) {
    if (conn === state) { return; }
    conn = state;
    notifyService();
  }

  function notifyOfflineHint() {
    var now = Date.now();
    if (now - lastHintAt < 2200) { return; }
    lastHintAt = now;
    if (serviceLaunching) {
      toast('info', '正在唤起本地服务：请在浏览器弹窗点「打开」（勾选「始终允许」以后不再询问）');
      return;
    }
    if (offlineReason === 'exited') {
      toast('warn', '本地服务已退出：在左侧栏底部点「重连」可自动重新启动');
    } else if (offlineReason === 'down') {
      toast('warn', '本地服务未运行：在左侧栏底部点「重连」可自动重新启动（或双击桌面图标）');
    } else {
      toast('warn', '本地服务已断开，请在左侧栏底部点「重连」恢复');
    }
  }

  /**
   * 用自定义协议 rnovel:// 唤起本地服务。
   * 网页本身不能起进程, 所以借助 Windows 协议处理器(wscript → launch.vbs --no-open);
   * 浏览器会弹出「是否打开 小说阅读器」确认, 用户点「打开」后后台服务启动, 页面轮询自动恢复。
   * 用隐藏 iframe 触发: 协议未注册/被拦截时不会把当前阅读页导航成错误页(顶层跳转有这风险)。
   */
  var launchFrame = null;
  function launchLocalService() {
    try {
      if (launchFrame && launchFrame.parentNode) { launchFrame.parentNode.removeChild(launchFrame); }
      var host = document.createElement('iframe');
      host.style.display = 'none';
      host.style.width = '0';
      host.style.height = '0';
      host.style.border = '0';
      host.setAttribute('aria-hidden', 'true');
      host.tabIndex = -1;
      document.body.appendChild(host);
      launchFrame = host;
      host.src = 'rnovel://reconnect';
      setTimeout(function () {
        if (host.parentNode) { host.parentNode.removeChild(host); }
        if (launchFrame === host) { launchFrame = null; }
      }, 600);
      return true;
    } catch (e) {
      return false;
    }
  }

  /** 点「重连」且服务未运行: 同步触发协议唤起(保留点击用户手势), 超时仍未起来再给出兜底提示 */
  function requestServiceStart() {
    serviceLaunching = true;
    if (!launchLocalService()) {
      serviceLaunching = false;
      toast('warn', '无法自动唤起本地服务：请双击桌面「小说阅读器」图标启动');
      return;
    }
    toast('info', '正在唤起本地服务…请在浏览器弹窗点「打开」（勾选「始终允许」以后不再询问）');
    if (autoStartTimer) { clearTimeout(autoStartTimer); }
    autoStartTimer = setTimeout(function () {
      autoStartTimer = null;
      serviceLaunching = false;
      if (conn === 'online') { return; }
      toast('warn', '未能自动唤起：请在浏览器弹窗点「打开」（第一次可勾选「始终允许」），或双击桌面图标启动后再点「重连」');
    }, AUTO_START_WAIT_MS);
  }

  function onReconnectClick() {
    if (conn === 'reconnecting' || reconnecting) { return; }
    // 服务已停(非 token 失效): 先同步触发协议唤起, 再走一次重连探测; 服务起来后由轮询自动接管
    var needStart = (conn === 'offline' || conn === 'exited') && offlineReason !== 'auth';
    if (needStart) { requestServiceStart(); }
    void reconnectNow(true, needStart);
  }

  function markExited() {
    if (sse) { try { sse.close(); } catch (e) { /* ignore */ } sse = null; }
    if (probeTimer) { clearTimeout(probeTimer); probeTimer = null; }
    pendingPosts = [];
    offlineReason = 'exited';
    setConn('exited');
    document.title = '小说阅读器（已退出）';
    // 用户重新从桌面图标启动服务后, 这个旧页面也能自动恢复
    startPolling();
  }

  function onExitClick() {
    if (conn !== 'online') { notifyOfflineHint(); return; }
    if (!window.confirm('退出小说阅读器本地服务？关闭后本页面将无法继续阅读，可在左侧栏底部点「重连」重新启动。')) { return; }
    api('/api/exit', { method: 'POST' }).then(function () {
      markExited();
    }, function () {
      enterOffline('down');
    });
  }

  // 给 UI(SideMenu.vue) 用: 状态查询 / 订阅 / 触发重连与退出
  try {
    window.__rNovelService = {
      current: function () { return conn; },
      subscribe: function (cb) {
        if (typeof cb !== 'function') { return function () {}; }
        serviceListeners.push(cb);
        try { cb(conn); } catch (e) { /* ignore */ }
        return function () {
          var i = serviceListeners.indexOf(cb);
          if (i >= 0) { serviceListeners.splice(i, 1); }
        };
      },
      reconnect: onReconnectClick,
      exit: onExitClick,
    };
  } catch (e) { /* ignore */ }

  // 半开连接看门狗: 服务端每 25s 推一条 __hb 心跳, 超时(休眠/连接僵死)主动重建
  setInterval(function () {
    if (conn !== 'online' || !sse) { return; }
    if (Date.now() - lastSeen > 65000) {
      lastErrAt = Date.now();
      setConn('reconnecting');
      try { sse.close(); } catch (e) { /* ignore */ }
      sse = null;
      scheduleProbe(0);
    }
  }, 5000);

  // 初始连接: 失败时自动探测/轮询, 服务恢复后自动重连并重下 init
  openSSE().then(function (ok) {
    if (!ok) { scheduleProbe(200); }
  });
})();
