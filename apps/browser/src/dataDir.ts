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
 *   state.json            —— 书架 / 进度 / 笔记 / 历史 / 设置（固定留在共享数据目录）
 *   book-sources.json     —— 书源（固定留在共享数据目录）
 *   exports/ imports/     —— 导出/临时上传（固定留在共享数据目录）
 *   server.json           —— 运行中服务的端口/token(单实例检测用，仅浏览器版)
 *
 * 缓存路径（主设置项，默认 = 共享数据目录；state 键 novelReader.cachePath 可改）:
 *   <缓存路径>/novel-books/   自动书库（网页上传/本地导入的 txt 都放这里）
 *   <缓存路径>/offline-cache/ 离线下载缓存(两端共用)
 *   <缓存路径>/online-cache/  在线阅读临时缓存(两端共用)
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
