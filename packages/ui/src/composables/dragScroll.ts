/**
 * dragScroll.ts — 按住拖动滚动(鼠标 / 触屏)
 *
 * 两种阅读方式(上下滚动 / 卷轴)共用: 项目是 window 级滚动, 所以只需改 window.scrollTo。
 *
 * 与「拖选文字」共存的规则:
 *   - 按下后**短暂停留**(holdMs)才进入拖动 —— 直接按住拖动仍然是原生的文字选择;
 *   - 等待期内: 横向或纵向移动超过容差 → 说明用户在拖选文字, 立刻取消接管
 *     (只判纵向会漏掉「横着拉选一段字」: 纵向没动, hold 到点仍会变手并清选区);
 *   - 一旦进入拖动: 清掉已有选区 + 临时给内容加 user-select:none, 这样继续拖也不会拉出选区;
 *   - 松手: 还原 user-select; 并吞掉这次 pointerup 之后的 click(用 consumeClick 查询),
 *     免得松手时误触段落笔记卡片。
 * 只拦左键(button 0); 指针在浮层/侧栏/按钮/输入框上时不接管(见 shouldStart)。
 *
 * 惯性:
 *   松手时按「松手前 100ms 内的指针速度」给滚动初速度, 之后每帧指数衰减(见 INERTIA_* 常量)。
 *   速度取的是指针位移的反号: 往上拖 = 向下滚, 惯性自然也往下滑。
 *   再次按下 / 滚轮 / 拖到顶部或底部边界时立即停止。
 */

/** 按住多久才进入拖动(ms) */
export const DRAG_HOLD_MS = 260;
/** 移动超过多少 px 就取消"等待进入拖动"(用户是在拖选, 不是在按住) */
export const DRAG_MOVE_TOLERANCE = 6;

/** 惯性: 每 16.67ms(一帧) 的速度衰减系数 */
export const INERTIA_FRICTION = 0.92;
/** 惯性: 低于此速度(px/ms)不启动 */
export const INERTIA_MIN_VELOCITY = 0.15;
/** 惯性: 初速度上限(px/ms), 防止一甩就滑出好几屏 */
export const INERTIA_MAX_VELOCITY = 2.5;
/** 惯性: 低于此速度(px/ms)停止 */
export const INERTIA_STOP_VELOCITY = 0.02;
/** 惯性: 只用松手前这段时间(ms)的指针位移算速度 */
export const INERTIA_SAMPLE_WINDOW_MS = 100;
/** 惯性: 单帧 dt 上限(ms), 防止切后台回来后一步跳太远 */
const INERTIA_MAX_FRAME_MS = 50;

export interface DragScrollOptions {
  /** 按下时判断该不该接管(返回 false 就不接管, 交回浏览器原生行为) */
  shouldStart?: (target: EventTarget | null) => boolean;
  /** 进入拖动时调用(用于加 user-select:none 之类的类名) */
  onDragStart?: () => void;
  /** 结束拖动时调用(还原类名) */
  onDragEnd?: () => void;
  /** 拖动进度回调(仅在拖动中) */
  onDragMove?: () => void;
}

export interface DragScrollHandle {
  /** 刚结束的这次 pointerup 是否来自拖动 -> 调用方据此吞掉紧随的 click */
  consumeClick(): boolean;
  /** 是否正在拖动(测试/调试用) */
  isDragging(): boolean;
  /** 是否正在惯性滑动(测试/调试用) */
  isInertia(): boolean;
  /** 卸载监听 */
  dispose(): void;
}

const OVERLAY_SELECTOR = '.popup, #catalogPanel, #settingsPanel, .note-preview, .note-composer, .menu, .statusbar, .reel, .side-nav, .width-handle, .preview-add, .ch-nav, button, a, input, textarea, select, label';

/** 默认的接管范围: 只在正文纸面区域接管 */
export function defaultShouldStart(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.closest) { return false; }
  if (!el.closest('#reader')) { return false; }
  if (el.closest(OVERLAY_SELECTOR)) { return false; }
  // 文本选区拖拽手柄/滚动条等不属于正文
  return true;
}

/**
 * 安装拖动滚动。返回句柄；dispose 后所有监听摘除。
 * 注意: 进入拖动时会清空当前选区 —— 这是「按住后拖=滚动、直接拖=选字」的关键。
 */
export function installDragScroll(opts: DragScrollOptions = {}): DragScrollHandle {
  const shouldStart = opts.shouldStart || defaultShouldStart;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let dragging = false;
  let armed = false;
  let startY = 0;
  let startX = 0;
  let startScroll = 0;
  let lastClickSwallow = 0;
  let suppressNextClick = false;

  // ---- 惯性状态 ----
  /** 松手前一段时间内的指针采样: { t: 时间戳, y: clientY } */
  let samples: { t: number; y: number }[] = [];
  let rafId: number | null = null;
  /** 当前惯性速度(px/ms): 正数 = 向下滚 */
  let inertiaV = 0;
  let inertiaLastT = 0;

  function clearTimer(): void {
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
  }

  function cancelInertia(): void {
    if (rafId != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
    inertiaV = 0;
  }

  /** 惯性的一帧: 先按当前速度滚 dt 对应的距离, 再按摩擦系数衰减 */
  function inertiaStep(): void {
    rafId = null;
    if (inertiaV === 0) { return; }
    const now = Date.now();
    const dt = Math.max(1, Math.min(INERTIA_MAX_FRAME_MS, now - inertiaLastT));
    inertiaLastT = now;

    const before = window.scrollY;
    window.scrollTo(0, Math.max(0, before + inertiaV * dt));
    const after = window.scrollY;

    // 滚到顶部/底部边界(位置没变)就停
    if (Math.abs(after - before) < 0.01) {
      inertiaV = 0;
      return;
    }
    // 触到顶部边界(小于 0.01)也停
    if (after <= 0.01 && inertiaV < 0) {
      inertiaV = 0;
      return;
    }
    // 指数衰减: 每 16.67ms 乘一次 INERTIA_FRICTION
    inertiaV *= Math.pow(INERTIA_FRICTION, dt / 16.6667);
    if (Math.abs(inertiaV) < INERTIA_STOP_VELOCITY) {
      inertiaV = 0;
      return;
    }
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(inertiaStep);
    }
  }

  /** 松手: 用最近 100ms 的指针速度作为惯性初速度 */
  function startInertia(): void {
    if (typeof requestAnimationFrame !== 'function') { return; }
    const now = Date.now();
    const recent = samples.filter(function (s) { return now - s.t <= INERTIA_SAMPLE_WINDOW_MS; });
    if (recent.length < 2) { return; }
    const first = recent[0];
    const last = recent[recent.length - 1];
    const dt = last.t - first.t;
    if (dt <= 0) { return; }
    // 指针往上移(clientY 减小) = 页面往下滚, 所以滚动速度取反号
    let v = -(last.y - first.y) / dt;
    if (Math.abs(v) < INERTIA_MIN_VELOCITY) { return; }
    if (Math.abs(v) > INERTIA_MAX_VELOCITY) {
      v = v > 0 ? INERTIA_MAX_VELOCITY : -INERTIA_MAX_VELOCITY;
    }
    inertiaV = v;
    inertiaLastT = now;
    rafId = requestAnimationFrame(inertiaStep);
  }

  function onPointerDown(e: PointerEvent): void {
    // 再次按下立即停掉惯性(用户要自己控制位置了)
    cancelInertia();
    if (e.button !== 0) { return; }
    // 触屏(手指)本来就带原生滑动滚动, 不接管 —— 否则和浏览器手势打架(双重滚动/误触)
    if (e.pointerType === 'touch') { return; }
    if (!shouldStart(e.target)) { return; }
    armed = true;
    startY = e.clientY;
    startX = typeof e.clientX === 'number' ? e.clientX : 0;
    startScroll = window.scrollY;
    samples = [];
    clearTimer();
    holdTimer = setTimeout(function () {
      holdTimer = null;
      if (!armed) { return; }
      dragging = true;
      samples = [];
      // 关键: 进入拖动才清选区 + 禁选区, 直接拖选时走不到这里
      const sel = window.getSelection ? window.getSelection() : null;
      if (sel) { try { sel.removeAllRanges(); } catch { /* 忽略 */ } }
      if (opts.onDragStart) { opts.onDragStart(); }
    }, DRAG_HOLD_MS);
  }

  function onPointerMove(e: PointerEvent): void {
    if (!armed && !dragging) { return; }
    if (dragging) {
      // 记录采样用于松手时算速度(只保留窗口内的)
      const now = Date.now();
      samples.push({ t: now, y: e.clientY });
      while (samples.length > 2 && now - samples[0].t > INERTIA_SAMPLE_WINDOW_MS) {
        samples.shift();
      }
      // 鼠标在窗口外也继续跟手: 用 clientY, 超出视口时 clamp 由 scrollTo 自己处理
      const next = startScroll - (e.clientY - startY);
      window.scrollTo(0, Math.max(0, next));
      if (opts.onDragMove) { opts.onDragMove(); }
      return;
    }
    // 还在等待期: 一旦明显移动(横向或纵向), 说明用户在拖选文字, 立刻取消接管 ——
    // 只判纵向会漏掉"横着拉选一段字": 纵向没动, 260ms 后 hold 照样触发, 选区被清、光标变手
    const movedY = Math.abs(e.clientY - startY) > DRAG_MOVE_TOLERANCE;
    const movedX = typeof e.clientX === 'number' && Math.abs(e.clientX - startX) > DRAG_MOVE_TOLERANCE;
    if (movedY || movedX) {
      armed = false;
      clearTimer();
    }
  }

  function finish(): void {
    const wasDragging = dragging;
    armed = false;
    dragging = false;
    clearTimer();
    if (wasDragging) {
      // 松手后的 click 只可能来自这次拖动: 标记吞掉, 并兜底 400ms 后失效
      suppressNextClick = true;
      lastClickSwallow = Date.now();
      if (opts.onDragEnd) { opts.onDragEnd(); }
      startInertia();
    }
  }

  document.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('pointerup', finish, true);
  window.addEventListener('pointercancel', finish, true);
  // 滚轮也能接管: 用户一滚轮就立即停掉惯性, 免得和滚动打架
  window.addEventListener('wheel', cancelInertia, { passive: true });

  return {
    consumeClick(): boolean {
      const hit = suppressNextClick && Date.now() - lastClickSwallow < 400;
      suppressNextClick = false;
      return hit;
    },
    isDragging(): boolean { return dragging; },
    isInertia(): boolean { return rafId != null || inertiaV !== 0; },
    dispose(): void {
      clearTimer();
      cancelInertia();
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      window.removeEventListener('wheel', cancelInertia);
    },
  };
}
