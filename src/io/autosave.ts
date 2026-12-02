/** IndexedDB への自動保存と、起動時の復元(SPEC F-IO-7) */
import { store } from '../state/store';
import { parseProject, serializeProject } from './project';
import type { Doc } from '../state/document';

const DB_NAME = 'p5paint';
const STORE_NAME = 'autosave';
const KEY = 'current';
const DELAY_MS = 2000;

interface Record {
  /** プロジェクトファイルと同じ zip */
  project: Blob;
  fileName: string | null;
  savedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE_NAME);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const req = run(tx.objectStore(STORE_NAME));
      // 書き込みは、コミットされるまで成功とみなさない
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export class Autosave {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> = Promise.resolve();
  private pending = false;
  /** 保存の失敗を、続けて何度も知らせないため */
  private failed = false;

  constructor(private onError: (message: string) => void) {}

  start() {
    store.on('dirty', () => this.schedule());
    // 閉じる直前は待てないので、隠れた時点で保存しておく
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && this.pending) void this.flush();
    });
  }

  private schedule() {
    this.pending = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), DELAY_MS);
  }

  /** 待たずに今すぐ保存する。保存中ならその完了まで待つ */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.running = this.running.then(() => this.write());
    return this.running;
  }

  private async write() {
    if (!this.pending) return;
    // 保存している間に起きた変更は、次の保存に回す
    this.pending = false;
    try {
      const bytes = await serializeProject(store.doc);
      const record: Record = {
        project: new Blob([bytes as BlobPart], { type: 'application/zip' }),
        fileName: store.file?.name ?? null,
        savedAt: Date.now(),
      };
      await withStore('readwrite', (s) => s.put(record, KEY));
      this.failed = false;
    } catch (e) {
      this.pending = true;
      if (!this.failed) {
        this.failed = true;
        this.onError(`自動保存に失敗しました。Ctrl+S でファイルに保存してください(${e instanceof Error ? e.message : e})`);
      }
    }
  }
}

/** 前回の自動保存を読み出す。無いか壊れているときは null */
export async function loadAutosave(): Promise<{ doc: Doc; fileName: string | null; savedAt: number } | null> {
  const record = await withStore<Record | undefined>('readonly', (s) => s.get(KEY));
  if (!record) return null;
  const doc = await parseProject(new Uint8Array(await record.project.arrayBuffer()));
  return { doc, fileName: record.fileName, savedAt: record.savedAt };
}
