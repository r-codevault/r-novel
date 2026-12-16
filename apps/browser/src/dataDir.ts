/**
 * dataDir.ts — 浏览器版数据目录
 *
 * 默认位置:
 *   Windows: %APPDATA%/r-novel
 *   macOS/Linux: ~/.r-novel
 * 可用环境变量 R_NOVEL_DATA_DIR 覆盖。
 *
 * 目录结构(与 VS Code 版 globalStorageUri 语义对齐):
 *   state.json            —— FileMemento(设置/书架/历史/笔记/书库路径…)
 *   book-sources.json     —— 书源
 *   books/                —— 网页上传/导入的 txt(默认书库目录)
 *   exports/              —— 导出的 txt / 书源 / 数据包(写完后自动触发浏览器下载)
 *   imports/              —— 网页选择的临时上传(数据包导入等, 不入书库)
 *   offline-cache/        —— 离线下载缓存
 *   online-cache/         —— 在线阅读临时缓存
 *   server.json           —— 运行中服务的端口/token(单实例检测用)
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface DataDirs {
    root: string;
    books: string;
    exports: string;
    /** 网页选择的临时上传(数据包导入等), 不入书库 */
    imports: string;
    offlineCache: string;
    onlineCache: string;
    stateFile: string;
    sourcesFile: string;
    serverFile: string;
}

export function resolveDataRoot(): string {
    if (process.env.R_NOVEL_DATA_DIR) {
        return path.resolve(process.env.R_NOVEL_DATA_DIR);
    }
    const home = os.homedir();
    if (process.platform === 'win32') {
        return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'r-novel');
    }
    return path.join(home, '.r-novel');
}

export function ensureDataDirs(): DataDirs {
    const root = resolveDataRoot();
    const dirs: DataDirs = {
        root,
        books: path.join(root, 'books'),
        exports: path.join(root, 'exports'),
        imports: path.join(root, 'imports'),
        offlineCache: path.join(root, 'offline-cache'),
        onlineCache: path.join(root, 'online-cache'),
        stateFile: path.join(root, 'state.json'),
        sourcesFile: path.join(root, 'book-sources.json'),
        serverFile: path.join(root, 'server.json'),
    };
    for (const d of [root, dirs.books, dirs.exports, dirs.imports, dirs.offlineCache, dirs.onlineCache]) {
        fs.mkdirSync(d, { recursive: true });
    }
    return dirs;
}
