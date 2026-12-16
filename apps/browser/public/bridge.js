/**
 * bridge.js — 浏览器版「VS Code webview 桥」
 *
 * 1) 提供 window.acquireVsCodeApi(): 与 VS Code webview 同形(postMessage / getState / setState)
 *      - postMessage  → POST /api/msg(消息协议原样)
 *      - 下行消息      ← EventSource /api/events → window.dispatchEvent(new MessageEvent('message'))
 * 2) 宿主交互协议(__dialog): 网页模态框(确认 / 输入 / 列表 / 选文件上传 / 另存文件名 / 剪贴板)
 * 3) 宿主事件: __toast / __download / __title / __focus
 * 4) 右下角「退出服务」小按钮: 停掉隐藏运行的本地 Node 进程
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

  // ---------------------------------------------------------------- acquireVsCodeApi

  // SSE 连接建立前的上行消息先排队: 页面 onMounted 会立刻发 ready, 若此时 /api/events
  // 还没握手完成, 宿主没有连接可回包, init 会直接丢失(表现为页面停在空态/旧主题)。
  var pendingPosts = [];
  var sse = null;

  function postToHost(msg) {
    api('/api/msg', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(msg),
    }).catch(function (err) { console.error('[r-novel] postMessage 失败', err); });
  }

  window.acquireVsCodeApi = function () {
    return {
      postMessage: function (msg) {
        if (!sse || sse.readyState !== 1) { pendingPosts.push(msg); return; }
        postToHost(msg);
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

  function handleHostEvent(msg) {
    switch (msg.type) {
      case '__toast':
        toast(msg.level || 'info', msg.message);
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

  var es = new EventSource('/api/events?token=' + encodeURIComponent(TOKEN));
  sse = es;
  es.onopen = function () {
    // 连接就绪后按序补发挂起的上行消息(如 ready)
    var queued = pendingPosts;
    pendingPosts = [];
    for (var qi = 0; qi < queued.length; qi++) { postToHost(queued[qi]); }
  };
  es.onmessage = function (ev) {
    var msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (msg && typeof msg.type === 'string' && msg.type.indexOf('__') === 0) {
      handleHostEvent(msg);
      return;
    }
    window.dispatchEvent(new MessageEvent('message', { data: msg }));
  };

  // ---------------------------------------------------------------- 退出服务按钮

  function mountExitButton() {
    var btn = document.createElement('button');
    btn.id = 'rn-exit-btn';
    btn.type = 'button';
    btn.title = '退出本地服务（关闭后台进程）';
    btn.textContent = '退出服务';
    btn.addEventListener('click', function () {
      if (!window.confirm('退出小说阅读器本地服务？关闭后本页面将无法继续使用，重新从桌面图标启动即可。')) { return; }
      api('/api/exit', { method: 'POST' }).then(function () {
        btn.textContent = '已退出';
        btn.disabled = true;
        document.title = '小说阅读器（已退出）';
      }, function () { /* ignore */ });
    });
    document.body.appendChild(btn);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountExitButton);
  } else {
    mountExitButton();
  }
})();
