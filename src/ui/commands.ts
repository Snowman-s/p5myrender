/** メニュー・ボタン・ショートカットで共通の、画面の通知を伴う操作 */
import type { PointerInput } from '../input/pointer';
import { cropToSelection } from '../engine/crop';
import { drawTransformUi, TransformSession } from '../engine/transform';
import { canvasToPng, exportPng, renderDocument } from '../io/png';
import { exportPsd } from '../io/psd';
import { parsePsd } from '../io/psd-import';
import { parseProject, serializeProject } from '../io/project';
import type { P5Controller } from '../p5runner/controller';
import * as actions from '../state/actions';
import { store } from '../state/store';
import { contains, isShown } from '../state/tree';
import type { CanvasView } from './canvas-view';
import { toast } from './toast';

/** ファイルを選ぶ手段がブラウザに無いときの代わり */
function pickFile(accept = '.p5paint'): Promise<File> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => (input.files?.[0] ? resolve(input.files[0]) : reject(new DOMException('', 'AbortError')));
    input.oncancel = () => reject(new DOMException('', 'AbortError'));
    input.click();
  });
}

export class Commands {
  private transformDoc: typeof store.doc | null = null;
  private transformTool = store.tool;

  constructor(
    readonly view: CanvasView,
    readonly pointer: PointerInput,
    readonly p5: P5Controller,
  ) {
    // 変形の途中で、ほかのツールに替えたり、ほかのレイヤーを選んだりしたら確定する。ドキュメントが替わったら捨てる
    store.on('tool', () => { if (this.pointer.transform && store.tool !== this.transformTool) this.finishTransform(true); });
    store.on('doc', () => {
      const s = this.pointer.transform;
      if (!s) return;
      if (store.doc !== this.transformDoc || !contains(store.doc.layers, s.layer)) this.finishTransform(false);
      else if (store.activeLayer !== s.layer) this.finishTransform(true);
    });
  }

  get transforming() {
    return this.pointer.transform !== null;
  }

  /** 選択範囲(なければレイヤー全体)の自由変形を始める。Enter で確定、Esc で取り消す */
  startTransform() {
    if (this.pointer.transform) return;
    const layer = store.activeLayer;
    if (!layer) return void toast('フォルダーは変形できません。中のレイヤーを選んでください');
    if (layer.kind !== 'raster') return void toast('p5 レイヤーは変形できません。ラスタライズしてください');
    if (!isShown(store.doc.layers, layer)) return void toast('非表示のレイヤーは変形できません');
    const session = new TransformSession(layer, store.selection);
    this.pointer.transform = session;
    this.transformDoc = store.doc;
    this.transformTool = store.tool;
    store.transforming = true;
    this.view.session = session;
    this.view.overlay = (ctx, unit) => drawTransformUi(ctx, session, unit);
    this.view.invalidate();
    toast('ドラッグで移動、四隅と辺で拡大縮小、外側で回転(Shift で比率を保つ・15° 刻み)。Enter で確定、Esc で取り消し', 7000);
  }

  finishTransform(apply: boolean) {
    const s = this.pointer.transform;
    if (!s) return;
    this.pointer.transform = null;
    this.view.overlay = null;
    store.transforming = false;
    const valid = apply && store.doc === this.transformDoc && contains(store.doc.layers, s.layer);
    const result = valid ? s.commit() : null;
    this.view.endSession();
    if (!result) return;
    const before = store.selection;
    const { entry } = result;
    store.selection = result.selection;
    actions.record({
      label: entry.label,
      bytes: entry.bytes,
      undo: () => { entry.undo(); store.selection = before; },
      redo: () => { entry.redo(); store.selection = result.selection; },
    });
    store.emit('pixels');
  }

  clearLayer() {
    const layer = store.activeLayer;
    if (!layer) return void toast('フォルダーは消去できません。中のレイヤーを選んでください');
    if (layer.kind === 'raster' && layer.lockAlpha && !(store.maskEditing && layer.mask)) {
      toast('透明ピクセルをロックしているレイヤーは消せません');
      return;
    }
    if (!actions.clearLayer()) toast('p5 レイヤーは消去できません。ラスタライズするか削除してください');
  }

  /** マスクの追加・削除・適用。できないときは理由を通知する */
  maskCommand(kind: 'add' | 'delete' | 'apply') {
    const reason = { add: actions.addMask, delete: actions.deleteMask, apply: actions.applyMask }[kind]();
    if (reason) toast(reason);
  }

  deleteLayer() {
    const removed = actions.deleteLayer();
    if (!removed) toast('最後のレイヤーは削除できません');
    else for (const l of removed) this.p5.abort(l.id);
  }

  mergeDown() {
    const reason = actions.mergeDown();
    if (reason) toast(reason);
  }

  rasterize() {
    const layer = store.activeLayer;
    if (layer?.kind !== 'p5') return;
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

  /** 表示中の合成画像(用紙を含む)を PNG でクリップボードにコピーする。クリスタで Ctrl+V すると新規レイヤーになる */
  async copyImage() {
    try {
      let image = renderDocument(store.doc, true);
      // 選択範囲があれば、その形に切り抜いたものをコピーする
      if (store.selection) image = cropToSelection(image, store.selection) ?? image;
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': await canvasToPng(image) })]);
      toast(store.selection ? '選択範囲の合成画像をクリップボードにコピーしました' : '合成画像をクリップボードにコピーしました');
    } catch (e) {
      toast(`コピーに失敗しました: ${e instanceof Error ? e.message : e}`, 8000);
    }
  }

  /** 大きさを変えたあと、全体が見えるように表示を合わせる */
  resizeDocument(mode: 'canvas' | 'scale', width: number, height: number, anchor?: actions.Anchor): string | null {
    // 実行中の p5 は古い大きさで結果を返すので、取り消してから変える
    this.p5.abortAll();
    const reason = actions.resizeDocument(mode, width, height, anchor);
    if (!reason) this.view.fit();
    return reason;
  }

  async runAllP5() {
    const count = await this.p5.runAll();
    if (count === 0) toast('p5 レイヤーがありません');
  }

  /** 選択範囲の、編集中のレイヤーの画素をクリップボードに入れて、レイヤーから消す */
  async cutSelection() {
    const layer = store.activeLayer;
    if (!store.selection) return void toast('選択範囲がありません');
    if (!layer) return void toast('フォルダーからは切り取れません。中のレイヤーを選んでください');
    if (layer.kind !== 'raster') return void toast('p5 レイヤーからは切り取れません。ラスタライズしてください');
    if (layer.lockAlpha) return void toast('透明ピクセルをロックしているレイヤーは消せません');
    try {
      const image = cropToSelection(layer.canvas, store.selection);
      if (!image) return;
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': await canvasToPng(image) })]);
      actions.clearLayer();
      toast('選択範囲を切り取りました');
    } catch (e) {
      toast(`切り取りに失敗しました: ${e instanceof Error ? e.message : e}`, 8000);
    }
  }

  /** 画像を新規レイヤーとして貼り付ける */
  async pasteImage(blob: Blob) {
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      toast('画像として読めませんでした');
      return;
    }
    try {
      actions.addImageLayer(bitmap);
      toast(
        bitmap.width > store.doc.width || bitmap.height > store.doc.height
          ? 'ドキュメントより大きいので、はみ出した部分は切れました'
          : '新規レイヤーに貼り付けました',
      );
    } finally {
      bitmap.close();
    }
  }

  /** メニューからの貼り付け。ショートカットは paste イベントで受けるので、許可の確認は出ない */
  async pasteFromClipboard() {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) return await this.pasteImage(await item.getType(type));
      }
      toast('クリップボードに画像がありません');
    } catch (e) {
      toast(`貼り付けに失敗しました: ${e instanceof Error ? e.message : e}`, 8000);
    }
  }

  /** PSD を新しいドキュメントとして開く */
  async openPsd() {
    if (!this.confirmDiscard()) return;
    try {
      const file = await pickFile('.psd');
      const { doc, warnings } = parsePsd(new Uint8Array(await file.arrayBuffer()));
      this.p5.abortAll();
      actions.openDocument(doc);
      // どのファイルにも保存されていない状態なので、閉じる前の警告を出す
      store.file = null;
      store.dirty = true;
      this.view.fit();
      const shown = warnings.slice(0, 3).join(' / ');
      toast(
        warnings.length ? `${file.name} を開きました(注意 ${warnings.length} 件: ${shown}${warnings.length > 3 ? ' ほか' : ''})` : `${file.name} を開きました`,
        warnings.length ? 10000 : 3500,
      );
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      toast(`読み込みに失敗しました: ${e instanceof Error ? e.message : e}`, 8000);
    }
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
