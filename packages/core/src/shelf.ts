/**
 * shelf.ts — 我的书架(多本小说管理)
 *
 * 数据保存在 VS Code globalState 的 novelReader.shelf 键下:
 *  - 每本书记录 文件路径 / 书名 / 作者 / 总章数 / 最后阅读章节 / 章内滚动位置
 *  - "上一次阅读的书" = updatedAt 最大的一本, 用于启动时自动延续阅读状态
 *  - 兼容旧版: 首次运行会把 novelReader.session 迁移成一条书架记录
 */

import type { Memento } from './memento';
import type { OnlineRef } from './onlinePath';
import { IDENTITY_BOOK_REF_CODEC, mapBookPaths, unmapBookPaths, type BookRefCodec } from './bookRefCodec';

export interface ShelfBook {
    /** 小说文件绝对路径(唯一键) */
    filePath: string;
    title: string;
    author: string;
    totalChapters: number;
    /** 最后阅读到的章节序号(0 起始, -1 表示未开始) */
    chapterIndex: number;
    /** 章内滚动位置 0~1 */
    scrollRatio: number;
    /** 各章节内滚动位置记忆(章节序号 -> 0~1), 目录切走再切回时恢复原位置 */
    chapterRatios?: Record<number, number>;
    /**
     * 分页模式(左右平移 / 3D 翻页)的章内位置记忆: 章节序号 -> 当前页首段下标。
     * 段落不拆页, 段落下标不随窗口尺寸 / 字号变化 —— 比 scrollRatio 稳定, 作分页恢复的首选。
     */
    chapterParagraphs?: Record<number, number>;
    /** 最后一次上报所在的章内段落下标(当前章的最新位置, 分页恢复用) */
    paragraphIndex?: number;
    /**
     * 翻开过的章节序号(升序去重) —— 目录「已读」的判定依据。
     * 与 chapterRatios 的区别: 后者只在真的滚过才写, 靠「下一章」翻过去不会留痕。
     */
    readChapters?: number[];
    addedAt: number;
    updatedAt: number;
    /** 在线书元信息(filePath 为 online://... 时存在) */
    online?: OnlineRef;
}

const SHELF_KEY = 'novelReader.shelf';
const LEGACY_SESSION_KEY = 'novelReader.session';

/** 旧版 session 结构 */
interface LegacySession {
    filePath: string;
    chapterIndex: number;
    scrollRatio: number;
    updatedAt: number;
}

export class ShelfStore {
    private readonly codec: BookRefCodec;

    constructor(private readonly state: Memento, codec?: BookRefCodec) {
        this.codec = codec || IDENTITY_BOOK_REF_CODEC;
    }

    /** 读盘: 落盘的 local: 标识还原成运行时绝对路径 */
    private _read(): ShelfBook[] {
        return unmapBookPaths(this.state.get<ShelfBook[]>(SHELF_KEY, []), this.codec);
    }

    /** 写盘: 运行时绝对路径转落盘标识 */
    private _write(books: ShelfBook[]): Promise<void> {
        return Promise.resolve(this.state.update(SHELF_KEY, mapBookPaths(books, this.codec))) as Promise<void>;
    }

    /** 全部书籍, 按最近阅读排序 */
    list(): ShelfBook[] {
        return [...this._read()].sort((a, b) => b.updatedAt - a.updatedAt);
    }

    get(filePath: string): ShelfBook | undefined {
        return this._read().find((b) => b.filePath === filePath);
    }

    /** 最近一次阅读的书(用于启动时自动延续) */
    last(): ShelfBook | undefined {
        return this.list()[0];
    }

    get size(): number {
        return this._read().length;
    }

    /** 打开小说时登记/更新书籍信息(保留已有阅读进度) */
    async upsert(book: {
        filePath: string;
        title: string;
        author: string;
        totalChapters: number;
        online?: OnlineRef;
    }): Promise<ShelfBook> {
        const books = this._read();
        const now = Date.now();
        const existing = books.find((b) => b.filePath === book.filePath);
        const next: ShelfBook = existing
            ? { ...existing, ...book, online: book.online || existing.online, updatedAt: now }
            : {
                  ...book,
                  chapterIndex: -1,
                  scrollRatio: 0,
                  addedAt: now,
                  updatedAt: now,
              };
        const rest = books.filter((b) => b.filePath !== book.filePath);
        await this._write([...rest, next]);
        return next;
    }

    /**
     * 保存阅读进度(同时把章内比例记入 chapterRatios, 供切章后恢复原位置)。
     * paragraphIndex 可选: 分页模式下上报的「当前页首段下标」。
     */
    async updateProgress(
        filePath: string,
        chapterIndex: number,
        scrollRatio: number,
        paragraphIndex?: number,
    ): Promise<void> {
        const books = this._read();
        const idx = books.findIndex((b) => b.filePath === filePath);
        if (idx < 0) {
            return;
        }
        const ratio = Math.min(1, Math.max(0, scrollRatio || 0));
        const book = books[idx];
        const ratios = { ...(book.chapterRatios || {}) };
        // 如实记忆每章位置(含顶部 0): 滚回顶部后离开, 下次回来也在顶部;
        // 切章瞬间的旧位置上报已由 webview 侧抑制, 不会把旧位置记到新章
        const ratioChanged = Math.abs((ratios[chapterIndex] ?? -1) - ratio) >= 0.01;
        if (ratioChanged) {
            // 记忆表只在比例真的变了时才更新, 避免高频滚动反复整表写盘
            ratios[chapterIndex] = ratio;
        }
        // 分页进度(段落下标): 只有调用方带了才写; 换了段落下标也要落盘
        let paragraphChanged = false;
        let paragraphs = book.chapterParagraphs;
        const para = typeof paragraphIndex === 'number' && Number.isFinite(paragraphIndex)
            ? Math.max(0, Math.round(paragraphIndex))
            : undefined;
        if (para !== undefined) {
            const existing = book.chapterParagraphs || {};
            if (existing[chapterIndex] !== para) {
                paragraphChanged = true;
                paragraphs = { ...existing, [chapterIndex]: para };
            }
        }
        if (
            book.chapterIndex === chapterIndex &&
            Math.abs(book.scrollRatio - ratio) < 0.01 &&
            !ratioChanged &&
            !paragraphChanged
        ) {
            return;
        }
        books[idx] = {
            ...book,
            chapterIndex,
            scrollRatio: ratio,
            chapterRatios: ratioChanged ? ratios : book.chapterRatios,
            chapterParagraphs: paragraphs,
            paragraphIndex: para !== undefined ? para : book.paragraphIndex,
            updatedAt: Date.now(),
        };
        await this._write(books);
    }

    /**
     * 标记某一章「翻开过」(目录里的已读依据)。
     * 已记录过就直接返回 —— 每章只写一次盘, 不跟阅读进度抢写入。
     */
    async markRead(filePath: string, chapterIndex: number): Promise<void> {
        if (!filePath || !Number.isInteger(chapterIndex) || chapterIndex < 0) {
            return;
        }
        const books = this._read();
        const idx = books.findIndex((b) => b.filePath === filePath);
        if (idx < 0) {
            return;
        }
        const book = books[idx];
        const list = book.readChapters || [];
        if (list.indexOf(chapterIndex) >= 0) {
            return;
        }
        books[idx] = {
            ...book,
            readChapters: list.concat([chapterIndex]).sort((a, b) => a - b),
        };
        await this._write(books);
    }

    /** 查询某章的阅读位置记忆(无记录返回 undefined; 0=顶部也算有效记录) */
    getRatio(filePath: string, chapterIndex: number): number | undefined {
        const book = this.get(filePath);
        const r = book?.chapterRatios?.[chapterIndex];
        return typeof r === 'number' ? Math.min(1, Math.max(0, r)) : undefined;
    }

    /** 查询某章的分页位置记忆(段落下标; 无记录返回 undefined) */
    getParagraph(filePath: string, chapterIndex: number): number | undefined {
        const book = this.get(filePath);
        const p = book?.chapterParagraphs?.[chapterIndex];
        return typeof p === 'number' && Number.isFinite(p) ? Math.max(0, Math.round(p)) : undefined;
    }

    /** 从书架移除 */
    async remove(filePath: string): Promise<void> {
        const books = this._read();
        await this.state.update(
            SHELF_KEY,
            books.filter((b) => b.filePath !== filePath)
        );
    }

    /**
     * 文件被移动/改名后重新定位: 把阅读进度从旧路径迁移到新路径。
     * 旧条目被替换为新条目(保留 chapterIndex / scrollRatio / addedAt)。
     */
    async relink(
        oldPath: string,
        newPath: string,
        meta: { title: string; author: string; totalChapters: number }
    ): Promise<void> {
        const books = this._read();
        const old = books.find((b) => b.filePath === oldPath);
        const rest = books.filter((b) => b.filePath !== oldPath && b.filePath !== newPath);
        const now = Date.now();
        const next: ShelfBook = {
            filePath: newPath,
            title: meta.title,
            author: meta.author,
            totalChapters: meta.totalChapters,
            chapterIndex: old ? old.chapterIndex : -1,
            scrollRatio: old ? old.scrollRatio : 0,
            // 章内位置记忆必须一起迁走, 否则重选文件后"目录切走再切回"会回到章首
            chapterRatios: old ? old.chapterRatios : undefined,
            chapterParagraphs: old ? old.chapterParagraphs : undefined,
            paragraphIndex: old ? old.paragraphIndex : undefined,
            addedAt: old ? old.addedAt : now,
            updatedAt: now,
        };
        await this._write([...rest, next]);
    }

    /**
     * 迁移旧版的单本 session 到书架(幂等)。
     * 仅在书架为空且存在旧 session 时执行, 迁移后删除旧键。
     */
    async migrateLegacySession(): Promise<void> {
        const legacy = this.state.get<LegacySession | undefined>(LEGACY_SESSION_KEY);
        if (!legacy || !legacy.filePath) {
            return;
        }
        if (this.size === 0) {
            const now = Date.now();
            const book: ShelfBook = {
                filePath: legacy.filePath,
                title: legacy.filePath.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, ''),
                author: '',
                totalChapters: 0,
                chapterIndex: typeof legacy.chapterIndex === 'number' ? legacy.chapterIndex : -1,
                scrollRatio: legacy.scrollRatio || 0,
                addedAt: legacy.updatedAt || now,
                updatedAt: legacy.updatedAt || now,
            };
            await this._write([book]);
        }
        await this.state.update(LEGACY_SESSION_KEY, undefined);
    }
}
