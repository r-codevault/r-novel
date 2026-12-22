/**
 * bookRefCodec.ts — 书籍路径持久化编解码接口
 *
 * Store 层用它把「运行时绝对路径」与「落盘标识」互相转换：
 *  - 宿主注入相对路径编解码器 → 落盘为 local: 标识，缓存目录改名后可续读
 *  - 单测 / 老调用方不注入 → 走恒等编解码，行为完全不变
 */

export interface BookRefCodec {
    /** 运行时路径 → 落盘标识 */
    encode(filePath: string): string;
    /** 落盘标识 → 运行时路径 */
    decode(ref: string): string;
}

/** 恒等编解码（兼容不带 codec 的调用方） */
export const IDENTITY_BOOK_REF_CODEC: BookRefCodec = {
    encode: (p) => p,
    decode: (p) => p,
};

/** 预先编码好路径的 map（仅对本地书做 encode，online:// 原样） */
export function mapBookPaths<T extends { filePath: string }>(items: T[], codec: BookRefCodec): T[] {
    if (codec === IDENTITY_BOOK_REF_CODEC) { return items; }
    return items.map((it) => ({ ...it, filePath: codec.encode(it.filePath) }));
}

export function unmapBookPaths<T extends { filePath: string }>(items: T[], codec: BookRefCodec): T[] {
    if (codec === IDENTITY_BOOK_REF_CODEC) { return items; }
    return items.map((it) => ({ ...it, filePath: codec.decode(it.filePath) }));
}

/**
 * 构造「相对路径」编解码器。
 * @param cacheRootGetter 动态读取当前缓存根（切换缓存路径后会自动变化）
 * @param toRef / fromRef 平台相关的路径转换（由 host 注入，core 保持平台无关）
 */
export function createBookRefCodec(
    cacheRootGetter: () => string,
    toRef: (filePath: string, cacheRoot: string) => string,
    fromRef: (ref: string, cacheRoot: string) => string,
): BookRefCodec {
    return {
        encode: (p) => toRef(p, cacheRootGetter()),
        decode: (p) => fromRef(p, cacheRootGetter()),
    };
}
