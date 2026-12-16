/**
 * util/hash.ts — 纯 JS 摘要/编码实现（sha1 / md5 / sha256 / hmac / base64）
 *
 * 为什么不用 node:crypto：core 要能被浏览器/小程序等无 Node 运行时复用。
 * 输出与 Node crypto 完全一致（hex 小写），由单测锁定。
 */

function utf8Bytes(str: string): number[] {
    const out: number[] = [];
    for (let i = 0; i < str.length; i++) {
        let c = str.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
            const d = str.charCodeAt(i + 1);
            if (d >= 0xdc00 && d <= 0xdfff) {
                c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
                i++;
            }
        }
        if (c < 0x80) {
            out.push(c);
        } else if (c < 0x800) {
            out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
        } else if (c < 0x10000) {
            out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
        } else {
            out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
        }
    }
    return out;
}

function bytesToHex(bytes: number[]): string {
    let s = '';
    for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i] & 0xff;
        s += (b < 16 ? '0' : '') + b.toString(16);
    }
    return s;
}

function padMessage(data: number[], littleEndian: boolean): number[] {
    const ml = data.length * 8;
    const out = data.slice();
    out.push(0x80);
    while (out.length % 64 !== 56) { out.push(0); }
    const hi = Math.floor(ml / 0x100000000) >>> 0;
    const lo = ml >>> 0;
    if (littleEndian) {
        out.push(lo & 255, (lo >>> 8) & 255, (lo >>> 16) & 255, (lo >>> 24) & 255);
        out.push(hi & 255, (hi >>> 8) & 255, (hi >>> 16) & 255, (hi >>> 24) & 255);
    } else {
        out.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255);
        out.push((lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
    }
    return out;
}

// ---------------------------------------------------------------- SHA-1

function sha1Bytes(data: number[]): number[] {
    const msg = padMessage(data, false);
    let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
    const w = new Array<number>(80);
    for (let i = 0; i < msg.length; i += 64) {
        for (let j = 0; j < 16; j++) {
            w[j] = (msg[i + j * 4] << 24) | (msg[i + j * 4 + 1] << 16) | (msg[i + j * 4 + 2] << 8) | msg[i + j * 4 + 3];
        }
        for (let j = 16; j < 80; j++) {
            const t = w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16];
            w[j] = (t << 1) | (t >>> 31);
        }
        let a = h0, b = h1, c = h2, d = h3, e = h4;
        for (let j = 0; j < 80; j++) {
            let f: number;
            let k: number;
            if (j < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
            else if (j < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
            else if (j < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
            else { f = b ^ c ^ d; k = 0xca62c1d6; }
            const temp = ((((a << 5) | (a >>> 27)) + f + e + k + w[j]) | 0);
            e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = temp;
        }
        h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
    }
    const out: number[] = [];
    for (const h of [h0, h1, h2, h3, h4]) {
        out.push((h >>> 24) & 255, (h >>> 16) & 255, (h >>> 8) & 255, h & 255);
    }
    return out;
}

// ---------------------------------------------------------------- MD5

const MD5_S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K: number[] = [];
for (let i = 0; i < 64; i++) {
    MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
}

function md5Bytes(data: number[]): number[] {
    const msg = padMessage(data, true);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    const m = new Array<number>(16);
    for (let i = 0; i < msg.length; i += 64) {
        for (let j = 0; j < 16; j++) {
            m[j] = msg[i + j * 4] | (msg[i + j * 4 + 1] << 8) | (msg[i + j * 4 + 2] << 16) | (msg[i + j * 4 + 3] << 24);
        }
        let a = a0, b = b0, c = c0, d = d0;
        for (let j = 0; j < 64; j++) {
            let f: number;
            let g: number;
            if (j < 16) { f = (b & c) | (~b & d); g = j; }
            else if (j < 32) { f = (d & b) | (~d & c); g = (5 * j + 1) % 16; }
            else if (j < 48) { f = b ^ c ^ d; g = (3 * j + 5) % 16; }
            else { f = c ^ (b | ~d); g = (7 * j) % 16; }
            const sum = (a + f + MD5_K[j] + m[g]) | 0;
            const rot = (sum << MD5_S[j]) | (sum >>> (32 - MD5_S[j]));
            const tmp = d;
            d = c; c = b;
            b = (b + rot) | 0;
            a = tmp;
        }
        a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
    }
    const out: number[] = [];
    for (const h of [a0, b0, c0, d0]) {
        out.push(h & 255, (h >>> 8) & 255, (h >>> 16) & 255, (h >>> 24) & 255);
    }
    return out;
}

// ---------------------------------------------------------------- SHA-256

const SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function sha256Bytes(data: number[]): number[] {
    const msg = padMessage(data, false);
    const h = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    const w = new Array<number>(64);
    const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
    for (let i = 0; i < msg.length; i += 64) {
        for (let j = 0; j < 16; j++) {
            w[j] = ((msg[i + j * 4] << 24) | (msg[i + j * 4 + 1] << 16) | (msg[i + j * 4 + 2] << 8) | msg[i + j * 4 + 3]) | 0;
        }
        for (let j = 16; j < 64; j++) {
            const s0 = rotr(w[j - 15], 7) ^ rotr(w[j - 15], 18) ^ (w[j - 15] >>> 3);
            const s1 = rotr(w[j - 2], 17) ^ rotr(w[j - 2], 19) ^ (w[j - 2] >>> 10);
            w[j] = (w[j - 16] + s0 + w[j - 7] + s1) | 0;
        }
        let [a, b, c, d, e, f, g, hh] = h;
        for (let j = 0; j < 64; j++) {
            const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            const ch = (e & f) ^ (~e & g);
            const t1 = (hh + S1 + ch + SHA256_K[j] + w[j]) | 0;
            const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const t2 = (S0 + maj) | 0;
            hh = g; g = f; f = e; e = (d + t1) | 0;
            d = c; c = b; b = a; a = (t1 + t2) | 0;
        }
        h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
        h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    const out: number[] = [];
    for (const v of h) {
        out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
    }
    return out;
}

// ---------------------------------------------------------------- 对外 API

export function sha1Hex(input: string): string {
    return bytesToHex(sha1Bytes(utf8Bytes(String(input))));
}

export function md5Hex(input: string): string {
    return bytesToHex(md5Bytes(utf8Bytes(String(input))));
}

export function sha256Hex(input: string): string {
    return bytesToHex(sha256Bytes(utf8Bytes(String(input))));
}

export type HmacAlgo = 'sha1' | 'sha256' | 'md5';

function digestBytes(algo: HmacAlgo, data: number[]): number[] {
    if (algo === 'md5') { return md5Bytes(data); }
    if (algo === 'sha256') { return sha256Bytes(data); }
    return sha1Bytes(data);
}

export function hmacHex(algo: HmacAlgo, data: string, key: string): string {
    let keyBytes = utf8Bytes(String(key));
    if (keyBytes.length > 64) { keyBytes = digestBytes(algo, keyBytes); }
    while (keyBytes.length < 64) { keyBytes.push(0); }
    const ipad = keyBytes.map((b) => b ^ 0x36);
    const opad = keyBytes.map((b) => b ^ 0x5c);
    const inner = digestBytes(algo, ipad.concat(utf8Bytes(String(data))));
    return bytesToHex(digestBytes(algo, opad.concat(inner)));
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function base64Encode(input: string): string {
    const bytes = utf8Bytes(String(input));
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const b0 = bytes[i];
        const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
        const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
        out += B64_CHARS[b0 >> 2];
        out += B64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
        out += i + 1 < bytes.length ? B64_CHARS[((b1 & 15) << 2) | (b2 >> 6)] : '=';
        out += i + 2 < bytes.length ? B64_CHARS[b2 & 63] : '=';
    }
    return out;
}

export function base64Decode(input: string): string {
    const clean = String(input || '').replace(/[^A-Za-z0-9+/]/g, '');
    const bytes: number[] = [];
    for (let i = 0; i < clean.length; i += 4) {
        const c0 = B64_CHARS.indexOf(clean[i]);
        const c1 = B64_CHARS.indexOf(clean[i + 1]);
        const c2 = i + 2 < clean.length ? B64_CHARS.indexOf(clean[i + 2]) : -1;
        const c3 = i + 3 < clean.length ? B64_CHARS.indexOf(clean[i + 3]) : -1;
        if (c0 < 0 || c1 < 0) { break; }
        bytes.push((c0 << 2) | (c1 >> 4));
        if (c2 >= 0) { bytes.push(((c1 & 15) << 4) | (c2 >> 2)); }
        if (c2 >= 0 && c3 >= 0) { bytes.push(((c2 & 3) << 6) | c3); }
    }
    // 手工 UTF-8 解码(坏字节替换为 U+FFFD)
    let out = '';
    for (let i = 0; i < bytes.length;) {
        const b0 = bytes[i];
        if (b0 < 0x80) { out += String.fromCharCode(b0); i += 1; continue; }
        let need = 0;
        let cp = 0;
        if ((b0 & 0xe0) === 0xc0) { need = 1; cp = b0 & 0x1f; }
        else if ((b0 & 0xf0) === 0xe0) { need = 2; cp = b0 & 0x0f; }
        else if ((b0 & 0xf8) === 0xf0) { need = 3; cp = b0 & 0x07; }
        else { out += '\uFFFD'; i += 1; continue; }
        if (i + need >= bytes.length) {
            // 字节不足, 按替换字符处理
            out += '\uFFFD'; i += 1; continue;
        }
        let ok = true;
        for (let k = 1; k <= need; k++) {
            const bk = bytes[i + k];
            if ((bk & 0xc0) !== 0x80) { ok = false; break; }
            cp = (cp << 6) | (bk & 0x3f);
        }
        if (!ok) { out += '\uFFFD'; i += 1; continue; }
        out += String.fromCodePoint(cp);
        i += need + 1;
    }
    return out;
}
