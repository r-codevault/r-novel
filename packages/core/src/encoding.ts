/**
 * encoding.ts — 小说文本编码识别
 *
 * 站点下载的 txt 常见为 GB18030, 直接按 UTF-8 读会乱码;
 * 这里按 BOM -> 严格 UTF-8 校验 -> 回退 GB18030 的顺序识别。
 * 平台无关实现: 入参为 Uint8Array(Node Buffer 也是其子类), 仅用 TextDecoder。
 */

export interface DecodedText {
    text: string;
    /** 识别结果标识, 仅用于日志与解析器的容错判断 */
    encoding: string;
}

/** 读取文件字节并识别编码 */
export function decodeBuffer(buf: Uint8Array): DecodedText {
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
        // 保留 BOM 字符(与 Node Buffer.toString('utf8') 行为一致)
        return { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(buf), encoding: 'utf8-bom' };
    }
    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
        return { text: new TextDecoder('utf-16le', { ignoreBOM: true }).decode(buf), encoding: 'utf16le' };
    }
    if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
        const swapped = new Uint8Array(buf.length);
        swapped.set(buf);
        for (let i = 0; i + 1 < swapped.length; i += 2) {
            const t = swapped[i];
            swapped[i] = swapped[i + 1];
            swapped[i + 1] = t;
        }
        return { text: new TextDecoder('utf-16le', { ignoreBOM: true }).decode(swapped), encoding: 'utf16be' };
    }
    const utf8 = new TextDecoder('utf-8').decode(buf);
    if (!utf8.includes('\uFFFD')) {
        return { text: utf8, encoding: 'utf8' };
    }
    return { text: new TextDecoder('gb18030').decode(buf), encoding: 'gb18030' };
}
