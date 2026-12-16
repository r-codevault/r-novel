/**
 * scripts/make-ico.js — 把 256x256 PNG 包成 ICO(Windows 桌面快捷方式图标用)
 * ICO 规范支持直接内嵌 PNG(Vista+), 结构: ICONDIR(6) + ICONDIRENTRY(16) + PNG 数据
 */
const fs = require('fs');
const path = require('path');

const src = path.join(__dirname, '..', 'public', 'icon.png');
const dst = path.join(__dirname, '..', 'public', 'icon.ico');
const png = fs.readFileSync(src);
const w = png.readUInt32BE(16);
const h = png.readUInt32BE(20);
const sizeByte = w >= 256 ? 0 : w;

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);   // reserved
header.writeUInt16LE(1, 2);   // type = icon
header.writeUInt16LE(1, 4);   // count

const entry = Buffer.alloc(16);
entry.writeUInt8(sizeByte, 0);      // width
entry.writeUInt8(sizeByte, 1);      // height
entry.writeUInt8(0, 2);             // color count
entry.writeUInt8(0, 3);             // reserved
entry.writeUInt16LE(1, 4);          // planes
entry.writeUInt16LE(32, 6);         // bit count
entry.writeUInt32LE(png.length, 8); // bytes in resource
entry.writeUInt32LE(22, 12);        // offset

fs.writeFileSync(dst, Buffer.concat([header, entry, png]));
console.log(`[make-ico] ${w}x${h} → ${path.basename(dst)} (${fs.statSync(dst).size} bytes)`);
