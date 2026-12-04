/** 取り消し履歴。上限はバイト数と回数の両方で管理する */

export interface HistoryEntry {
  label: string;
  /** 保持している画素データの合計(上限の管理に使う) */
  bytes: number;
  undo(): void;
  redo(): void;
}

/** 続けて記録した操作を 1 つの項目にまとめる単位。key が同じ間は、直前の項目に足していく */
export interface MergeGroup {
  key: object;
  label: string;
}

interface GroupEntry extends HistoryEntry {
  group: object;
  entries: HistoryEntry[];
}

export const HISTORY_MAX_BYTES = 512 * 1024 * 1024;
export const HISTORY_MAX_COUNT = 200;

export class History {
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private bytes = 0;
  onChange: () => void = () => {};

  constructor(
    private maxBytes = HISTORY_MAX_BYTES,
    private maxCount = HISTORY_MAX_COUNT,
  ) {}

  get totalBytes() { return this.bytes; }
  get undoCount() { return this.undoStack.length; }
  get redoCount() { return this.redoStack.length; }
  get undoLabel() { return this.undoStack.at(-1)?.label; }
  get redoLabel() { return this.redoStack.at(-1)?.label; }

  /**
   * 記録する。merge を渡すと、直前の項目が同じ key のまとまりならそこに足し、そうでなければ新しくまとめ始める
   * (間にほかの操作が入ると、まとまりが分かれる。取り消しの順番が入れ違わないようにするため)
   */
  push(entry: HistoryEntry, merge?: MergeGroup) {
    for (const e of this.redoStack) this.bytes -= e.bytes;
    this.redoStack = [];
    const top = this.undoStack.at(-1) as Partial<GroupEntry> | undefined;
    if (merge && top?.group === merge.key) {
      top.entries!.push(entry);
      top.bytes! += entry.bytes;
    } else if (merge) {
      const entries = [entry];
      const group: GroupEntry = {
        label: merge.label,
        bytes: entry.bytes,
        group: merge.key,
        entries,
        undo: () => { for (let i = entries.length - 1; i >= 0; i--) entries[i].undo(); },
        redo: () => { for (const e of entries) e.redo(); },
      };
      this.undoStack.push(group);
    } else {
      this.undoStack.push(entry);
    }
    this.bytes += entry.bytes;
    // 直前の操作は、単独で上限を超えていても取り消せるように残す
    while (this.undoStack.length > 1 && (this.bytes > this.maxBytes || this.undoStack.length > this.maxCount)) {
      this.bytes -= this.undoStack.shift()!.bytes;
    }
    this.onChange();
  }

  undo(): HistoryEntry | undefined {
    const e = this.undoStack.pop();
    if (!e) return undefined;
    e.undo();
    this.redoStack.push(e);
    this.onChange();
    return e;
  }

  redo(): HistoryEntry | undefined {
    const e = this.redoStack.pop();
    if (!e) return undefined;
    e.redo();
    this.undoStack.push(e);
    this.onChange();
    return e;
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this.bytes = 0;
    this.onChange();
  }
}
