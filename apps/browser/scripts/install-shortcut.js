/**
 * scripts/install-shortcut.js — 在桌面创建「小说阅读器」快捷方式(Windows)
 *
 * 做的事:
 *  1. 把当前 node 的绝对路径写进 bin/node-path.txt(启动器不依赖 PATH)
 *  2. 确保 public/icon.ico 存在(没有就用 make-ico.js 生成)
 *  3. 用 PowerShell 在桌面创建 .lnk: 目标 wscript.exe → bin/launch.vbs, 图标用 icon.ico
 *
 * 用法: node scripts/install-shortcut.js [--name 名称]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const APP = path.join(__dirname, '..');
const args = process.argv.slice(2);
const nameIdx = args.indexOf('--name');
const NAME = nameIdx >= 0 && args[nameIdx + 1] ? args[nameIdx + 1] : '小说阅读器';

if (process.platform !== 'win32') {
    console.log('[install-shortcut] 非 Windows 平台: 请手动把 `node dist/cli.js` 做成启动项(或写一个 .desktop 文件)。');
    process.exit(0);
}

// 1) node 绝对路径
fs.writeFileSync(path.join(APP, 'bin', 'node-path.txt'), process.execPath, 'utf8');

// 2) 图标
const ico = path.join(APP, 'public', 'icon.ico');
if (!fs.existsSync(ico)) {
    execFileSync(process.execPath, [path.join(APP, 'scripts', 'make-ico.js')], { stdio: 'inherit' });
}

// 3) 桌面路径 + 创建快捷方式
const vbs = path.join(APP, 'bin', 'launch.vbs');
const ps = [
    "$ErrorActionPreference = 'Stop'",
    "$desktop = [Environment]::GetFolderPath('Desktop')",
    `$lnkPath = Join-Path $desktop '${NAME}.lnk'`,
    '$ws = New-Object -ComObject WScript.Shell',
    '$lnk = $ws.CreateShortcut($lnkPath)',
    "$lnk.TargetPath = Join-Path $env:WINDIR 'System32\\wscript.exe'",
    `$lnk.Arguments = '"' + '${vbs.replace(/'/g, "''")}' + '"'`,
    `$lnk.WorkingDirectory = '${APP.replace(/'/g, "''")}'`,
    `$lnk.IconLocation = '${ico.replace(/'/g, "''")},0'`,
    "$lnk.Description = '小说阅读器（浏览器版）'",
    '$lnk.Save()',
    'Write-Output $lnkPath',
].join('; ');

const out = execFileSync('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { encoding: 'utf8' });
const lnkPath = out.trim().split(/\r?\n/).pop();
console.log('[install-shortcut] 桌面快捷方式已创建:', lnkPath);
console.log('[install-shortcut] 双击图标 → 启动本地服务并打开默认浏览器; 服务已在运行时直接打开浏览器。');

// 4) 注册 rnovel:// 协议: 网页端服务断开后点「重连」可直接唤起本地服务, 不用再回桌面
try {
    const proto = require(path.join(APP, 'dist', 'serviceProtocol.js'));
    if (proto && typeof proto.registerServiceProtocol === 'function') {
        proto.registerServiceProtocol(APP).then(function (ok) {
            console.log(ok
                ? '[install-shortcut] 已注册 rnovel:// 协议(网页「重连」可自动启动本地服务)'
                : '[install-shortcut] 提示: rnovel:// 协议注册失败，网页重连将退化为提示从桌面图标启动');
        });
    }
} catch (e) {
    console.log('[install-shortcut] 提示: 跳过 rnovel:// 协议注册(请先 npm run build -w r-novel-browser)');
}
