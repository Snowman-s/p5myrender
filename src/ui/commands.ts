/** メニュー・ボタン・ショートカットで共通の、画面の通知を伴う操作 */
import type { PointerInput } from '../input/pointer';
import { exportPng } from '../io/png';
import type { P5Controller } from '../p5runner/controller';
import * as actions from '../state/actions';
import { store } from '../state/store';
import type { CanvasView } from './canvas-view';
import { toast } from './toast';

export class Commands {
  constructor(
    readonly view: CanvasView,
    readonly pointer: PointerInput,
    readonly p5: P5Controller,
  ) {}

  clearLayer() {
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

  async exportPng(includePaper: boolean) {
    try {
      await exportPng(store.doc, includePaper, 'p5paint.png');
      toast('PNG を書き出しました(ダウンロードフォルダーを確認してください)');
    } catch (e) {
      toast(`書き出しに失敗しました: ${e instanceof Error ? e.message : e}`, 8000);
    }
  }
}
