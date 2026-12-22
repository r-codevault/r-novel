/**
 * bookRef.ts — 书籍的持久标识（相对路径）
 *
 * 背景：书架 / 笔记 / 历史过去把「文件绝对路径」当主键存进 state.json。
 * 缓存目录一旦改名 / 搬到别处（如 d:\r-novel → D:\r-novel-cache），
 * 这些路径全部指向不存在的文件，表现为「进度还在但点开没反应」。
 *
 * 方案：落盘时把「缓存根之内的本地书」转成相对标识 `local:<相对 POSIX 路径>`，
 * 读取时再按当前缓存根还原成绝对路径。core / UI 层始终只看到绝对路径，
 * 不需要改动调用方；数据包导出、跨端三方合并也因为存的是相对标识而天然受益。
 *
 * 约定：
 *  - `online://<sourceId>/<hash>` 在线书伪路径原样保留（本来就不是绝对路径）
 *  - 缓存根之外的本地书（用户指定原路径、未复制进书库）无法相对化，保留绝对路径以兼容
 *  - 已经是 `local:` 标识的输入保持幂等
 *
 * 本模块是平台无关的纯字符串函数，不 import node:path（core 层约束）。
 */

import { ONLINE_SCHEME } from './onlinePath';

export const LOCAL_REF_PREFIX = 'local:';

/** 统一成 POSIX 分隔符，便于比较与存储（与操作系统无关的稳定格式） */
function toPosix(p: string): string {
    return String(p || '').replace(/\\/g, '/');
}

/** 去掉结尾的分隔符（根路径 "/" 保留） */
function trimEnd(p: string): string {
    const s = p.replace(/\/+$/, '');
    return s || '/';
}

/** 绝对路径比较用的键：Windows 大小写不敏感 */
function compareKey(p: string): string {
    return trimEnd(toPosix(p)).toLowerCase();
}

/**
 * 判断 child 是否位于 root 之内（含相等）。
 * 用纯字符串实现，大小写不敏感（对齐 Windows 文件系统语义）。
 */
function isInside(child: string, root: string): boolean {
    const c = compareKey(child);
    const r = compareKey(root);
    if (c === r) { return true; }
    if (r === '/') { return c.startsWith('/'); }
    return c.startsWith(r + '/');
}

/**
 * 运行时绝对路径 → 持久标识。
 * @param filePath 运行时绝对路径（或已经是持久标识）
 * @param cacheRoot 当前缓存根目录绝对路径
 */
export function toBookRef(filePath: string, cacheRoot: string): string {
    const raw = String(filePath || '');
    if (!raw) { return raw; }
    // 在线书伪路径 / 已编码标识：原样
    if (raw.startsWith(ONLINE_SCHEME + '://') || raw.startsWith(LOCAL_REF_PREFIX)) { return raw; }
    const root = String(cacheRoot || '').trim();
    if (!root) { return raw; }
    if (!isInside(raw, root)) { return raw; }
    const rel = trimEnd(toPosix(raw)).slice(compareKey(root).length).replace(/^\//, '');
    return rel ? LOCAL_REF_PREFIX + rel : raw;
}

/**
 * 持久标识 → 运行时绝对路径。
 * @param ref 持久标识（或旧的绝对路径）
 * @param cacheRoot 当前缓存根目录绝对路径
 * @param sep 运行时路径分隔符（host 传 path.sep；缺省用 '/'）
 */
export function fromBookRef(ref: string, cacheRoot: string, sep = '/'): string {
    const raw = String(ref || '');
    if (!raw.startsWith(LOCAL_REF_PREFIX)) { return raw; }
    const rel = raw.slice(LOCAL_REF_PREFIX.length);
    const root = trimEnd(toPosix(String(cacheRoot || '')));
    if (!root) { return rel; }
    const joined = (root === '/' ? '' : root) + '/' + rel;
    return sep === '/' ? joined : joined.replace(/\//g, sep);
}

/**
 * 从旧版绝对路径里抽取「书库相对路径」，用于一次性数据迁移。
 * 缓存目录改名后旧路径可能已失效，所以不依赖目录是否存在，只按路径结构识别：
 *   <任意旧缓存根>/novel-books/<文件名>  →  local:novel-books/<文件名>
 * 其它路径（外部书 / 在线伪路径 / 已是标识）返回原值。
 */
export function migrateLegacyBookPath(filePath: string): string {
    const raw = String(filePath || '');
    if (!raw || raw.startsWith(LOCAL_REF_PREFIX) || raw.startsWith(ONLINE_SCHEME + '://')) { return raw; }
    const posix = toPosix(raw);
    const marker = '/novel-books/';
    const i = posix.indexOf(marker);
    if (i < 0) { return raw; }
    return LOCAL_REF_PREFIX + posix.slice(i + 1);
}

/** 是否为相对标识 */
export function isLocalRef(value: string | undefined | null): boolean {
    return typeof value === 'string' && value.startsWith(LOCAL_REF_PREFIX);
}

/** 取出相对标识里的相对部分（非相对标识返回空串） */
export function relativeOfRef(value: string): string {
    return isLocalRef(value) ? String(value).slice(LOCAL_REF_PREFIX.length) : '';
}
