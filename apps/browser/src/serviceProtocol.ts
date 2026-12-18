/**
 * serviceProtocol.ts — 注册 rnovel:// 本地服务唤醒协议(仅 Windows)
 *
 * 背景: 网页端无法直接启动本地进程。服务退出后页面上的「重连」要能自己把服务拉起来，
 * 需要借助 Windows 自定义协议: 页面点击「重连」时导航到 rnovel://reconnect →
 * 浏览器调起 wscript + bin/launch.vbs --no-open → 后台启动本地服务(不新开标签页) →
 * 旧页面轮询 /api/ping 发现恢复，再用 /api/session 取新 token 重连并重新拉取数据。
 *
 * 注册只写当前用户 HKCU\Software\Classes\rnovel，不需要管理员权限：
 *   (默认)                 = "URL:r-novel Local Service"
 *   URL Protocol           = ""
 *   Application\ApplicationName = "小说阅读器"(浏览器确认框显示的应用名)
 *   shell\open\command     = "C:\Windows\System32\wscript.exe" "<app>\bin\launch.vbs" --no-open
 */
import { execFile } from 'child_process';
import * as path from 'path';

export const SERVICE_PROTOCOL = 'rnovel';
export const SERVICE_PROTOCOL_URL = SERVICE_PROTOCOL + '://reconnect';
/** 浏览器「要打开 xxx 吗」弹窗里显示的应用名(ApplicationName; 否则会显示脚本宿主的系统名称) */
export const SERVICE_APP_NAME = '小说阅读器';

function psSingle(s: string): string {
    return "'" + String(s).replace(/'/g, "''") + "'";
}

/** 协议处理器命令行(只启动服务, 不打开新页面; 旧页面自行轮询重连) */
export function protocolLaunchCommand(appDir: string): string {
    const windir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
    const host = path.join(windir, 'System32', 'wscript.exe');
    const vbs = path.join(appDir, 'bin', 'launch.vbs');
    return '"' + host + '" "' + vbs + '" --no-open';
}

/** 注册/更新协议处理器(幂等)。失败返回 false, 页面重连时退化为提示从桌面图标启动。 */
export function registerServiceProtocol(appDir: string): Promise<boolean> {
    if (process.platform !== 'win32') { return Promise.resolve(false); }
    const base = 'HKCU:\\Software\\Classes\\' + SERVICE_PROTOCOL;
    const appKey = base + '\\Application';
    const cmdKey = base + '\\shell\\open\\command';
    const command = protocolLaunchCommand(appDir);
    const script = [
        '$ErrorActionPreference = "Stop"',
        'New-Item -Path ' + psSingle(base) + ' -Force | Out-Null',
        'New-Item -Path ' + psSingle(appKey) + ' -Force | Out-Null',
        'New-Item -Path ' + psSingle(cmdKey) + ' -Force | Out-Null',
        'Set-Item -Path ' + psSingle(base) + ' -Value ' + psSingle('URL:r-novel Local Service'),
        'New-ItemProperty -Path ' + psSingle(base) + ' -Name ' + psSingle('URL Protocol')
            + ' -Value "" -PropertyType String -Force | Out-Null',
        // Application\ApplicationName 决定浏览器外部协议确认框里的应用名(显示「小说阅读器」而非脚本宿主)
        'Set-Item -Path ' + psSingle(appKey) + ' -Value ' + psSingle(SERVICE_APP_NAME),
        'New-ItemProperty -Path ' + psSingle(appKey) + ' -Name ' + psSingle('ApplicationName')
            + ' -Value ' + psSingle(SERVICE_APP_NAME) + ' -PropertyType String -Force | Out-Null',
        'Set-Item -Path ' + psSingle(cmdKey) + ' -Value ' + psSingle(command),
    ].join('; ');
    return new Promise((resolve) => {
        try {
            execFile(
                'powershell.exe',
                ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
                { windowsHide: true, timeout: 15000 },
                (err) => resolve(!err),
            );
        } catch {
            resolve(false);
        }
    });
}
