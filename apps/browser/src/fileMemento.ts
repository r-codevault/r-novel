/**
 * fileMemento.ts — 基于 JSON 文件的 Memento(替代 VS Code globalState)
 *
 * 接口与 VS Code Memento 兼容(get / update / keys), 直接喂给
 * SettingsStore / ShelfStore / HistoryStore / NotesStore。
 * 每次 update 立即原子落盘(tmp + rename), 进程意外退出也不丢数据。
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Memento } from '@r-novel/core/memento';

export class FileMemento implements Memento {
    private data: Record<string, unknown> = {};

    constructor(private readonly file: string) {
        this.load();
    }

    private load(): void {
        try {
            const raw = fs.readFileSync(this.file, 'utf8');
            const parsed = JSON.parse(raw);
            this.data = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
        } catch {
            this.data = {};
        }
    }

    keys(): readonly string[] {
        return Object.keys(this.data);
    }

    get<T>(key: string): T | undefined;
    get<T>(key: string, defaultValue: T): T;
    get<T>(key: string, defaultValue?: T): T | undefined {
        if (Object.prototype.hasOwnProperty.call(this.data, key)) {
            return this.data[key] as T;
        }
        return defaultValue;
    }

    update(key: string, value: unknown): Promise<void> {
        if (value === undefined) {
            delete this.data[key];
        } else {
            this.data[key] = value;
        }
        this.flushSync();
        return Promise.resolve();
    }

    /** 原子写盘: 先写临时文件再 rename, 避免半截 JSON */
    flushSync(): void {
        const dir = path.dirname(this.file);
        fs.mkdirSync(dir, { recursive: true });
        const tmp = this.file + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(this.data), 'utf8');
        fs.renameSync(tmp, this.file);
    }

    /** 直接读状态文件(服务端生成首帧主题变量时用, 不经过宿主闭包) */
    static readFile(file: string): Record<string, unknown> {
        try {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
            return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
        } catch {
            return {};
        }
    }
}
