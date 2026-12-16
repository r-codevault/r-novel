/**
 * dataDir.ts — 浏览器版数据目录（与 VS Code 插件共用同一份本地共享目录）
 *
 * 默认位置（与 @r-novel/host/sharedStore 同源）:
 *   Windows: C://ProgramData//r-novel（公共目录；不可写时自动回退 %APPDATA%\r-novel）
 *   macOS/Linux: ~/.r-novel
 * 可用环境变量 R_NOVEL_DATA_DIR 覆盖。
 * 首次启动会自动把旧 %APPDATA%\r-novel 的数据合并迁入（见 host/sharedStore.ts）。
 *
 * 目录结构(两端共用):
 *   state.json            —— 书架 / 进度 / 笔记 / 历史 / 设置 / 书库路径
 *   book-sources.json     —— 书源
 *   books/                —— 网页上传/导入的 txt(默认书库目录)
 *   exports/              —— 导出的 txt / 书源 / 数据包(写完后自动触发浏览器下载)
 *   imports/              —— 网页选择的临时上传(数据包导入等，不入书库)
 *   offline-cache/        —— 离线下载缓存(两端共用)
 *   online-cache/         —— 在线阅读临时缓存(两端共用)
 *   server.json           —— 运行中服务的端口/token(单实例检测用，仅浏览器版)
 */
import * as path from 'path';
import {
    ensureSharedDirs,
    type SharedDirs,
} from '@r-novel/host/sharedStore';

export interface DataDirs extends SharedDirs {
    serverFile: string;
}

export function resolveDataRoot(): string {
    // 实际生效的共享目录(含公共目录不可写时的回退与旧目录迁移)
    return ensureSharedDirs().root;
}

export function ensureDataDirs(): DataDirs {
    const dirs = ensureSharedDirs();
    return { ...dirs, serverFile: path.join(dirs.root, 'server.json') };
}
