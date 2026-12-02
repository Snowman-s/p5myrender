/** メニュー・ボタン・ショートカットで共通の、画面の通知を伴う操作 */
import type { PointerInput } from '../input/pointer';
import { exportPng } from '../io/png';
import { exportPsd } from '../io/psd';
import { parseProject, serializeProject } from '../io/project';
import type { P5Controller } from '../p5runner/controller';
import * as actions from '../state/actions';
import { store } from '../state/store';
import type { CanvasView } from './canvas-view';
import { toast } from './toast';

/** ファイルを選ぶ手段がブラウザに無いときの代わり */
function pickFile(): Promise<File> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.p5paint';
    input.onchange = () => (input.files?.[0] ? resolve(input.files[0]) : reject(new DOMException('', 'AbortError')));
    input.oncancel = () => reject(new DOMException('', 'AbortError'));
    input.click();
  });
}

export class Commands {
  constructor(
    readonly view: CanvasView,
    readonly pointer: PointerInput,
    readonly p5: P5Controller,
  ) {}

  clearLayer() {
    const layer = store.activeLayer;
    if (layer.kind === 'raster' && layer.lockAlpha) {
      toast('透明ピクセルをロックしているレイヤーは消せません');
      return;
    }
    if (!actions.clearLayer()) toast('p5 レイヤーは消去できません。ラスタライズするか削除してください');
  }

  deleteLayer() {
    const id = store.activeLayer.id;
    if (!actions.deleteLayer()) toast('最後のレイヤーは削除できません');
    else this.p5.abort(id);
  }

  mergeDown() {
    const reason = actions.mergeDown();
    if (reason) toast(reason);
  }

  rasterize() {
    const layer = store.activeLayer;
    if (layer.kind !== 'p5') return;
    this.p5.abort(layer.id);
    actions.rasterizeLayer(layer);
  }

  newDocument(width: number, height: number, paperColor: string) {
    this.p5.abortAll();
    actions.newDocument(width, height, paperColor);
    this.view.fit();
  }

  /** 未保存の変更があるとき、捨ててよいか確かめる */
  confirmDiscard(): boolean {
    return !store.dirty || confirm('保存していない変更があります。破棄しますか？');
  }

  async save(forcePicker = false) {
    try {
      const bytes = await serializeProject(store.doc);
      const blob = new Blob([bytes as BlobPart], { type: 'application/zip' });
      let file = store.file;
      if (window.showSaveFilePicker && (forcePicker || !file?.handle)) {
        const handle = await window.showSaveFilePicker({
          suggestedName: file?.name ?? 'untitled.p5paint',
          types: [{ description: 'p5paint プロジェクト', accept: { 'application/zip': ['.p5paint'] } }],
        });
        file = { name: handle.name, handle };
      }
      if (file?.handle) {
        const w = await file.handle.createWritable();
        await w.write(blob);
        await w.close();
      } else {
        // 保存先を指定できない環境では、ダウンロードとして保存する
        file = { name: file?.name ?? 'untitled.p5paint' };
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
      store.file = file;
      store.dirty = false;
      store.emit('doc');
      toast(file.handle ? `${file.name} に保存しました` : `${file.name} を書き出しました(ダウンロードフォルダーを確認してください)`);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      toast(`保存に失敗しました: ${e instanceof Error ? e.message : e}`, 8000);
    }
  }

  async open() {
    if (!this.confirmDiscard()) return;
    try {
      let file: File;
      let handle: FileSystemFileHandle | undefined;
      if (window.showOpenFilePicker) {
        [handle] = await window.showOpenFilePicker({
          types: [{ description: 'p5paint プロジェクト', accept: { 'application/zip': ['.p5paint'] } }],
        });
        file = await handle.getFile();
      } else {
        file = await pickFile();
      }
      await this.openFile(file, handle);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      toast(`読み込みに失敗しました: ${e instanceof Error ? e.message : e}`, 8000);
    }
  }

  async openFile(file: File, handle?: FileSystemFileHandle) {
    const doc = await parseProject(new Uint8Array(await file.arrayBuffer()));
    this.p5.abortAll();
    actions.openDocument(doc);
    store.file = { name: file.name, handle };
    this.view.fit();
    toast(`${file.name} を開きました`);
  }

  exportPsd() {
    try {
      exportPsd(store.doc, 'p5paint.psd');
      toast('PSD を書き出しました(ダウンロードフォルダーを確認してください)');
    } catch (e) {
      toast(`書き出しに失敗しました: ${e instanceof Error ? e.message : e}`, 8000);
    }
  }

  async exportPng(includePaper: boolean) {
    try {
      await exportPng(store.doc, includePaper, 'p5paint.png');
      toast('PNG を書き出しました(ダウンロードフォルダーを確認してください)');
    } catch (e) {
      toast(`書き出しに失敗しました: ${e instanceof Error ? e.message : e}`, 8000);
    }
  }
}
