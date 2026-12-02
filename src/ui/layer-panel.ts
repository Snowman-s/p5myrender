import * as actions from '../state/actions';
import { context2d, isStale, type BlendMode, type Layer } from '../state/layer';
import { store } from '../state/store';
import type { Commands } from './commands';
import { h, icon, iconButton } from './dom';

const THUMB = 40;

/** SPEC §7.1 の表の並び */
export const BLEND_MODES: [BlendMode, string][] = [
  ['normal', '通常'], ['multiply', '乗算'], ['screen', 'スクリーン'], ['overlay', 'オーバーレイ'],
  ['darken', '比較(暗)'], ['lighten', '比較(明)'], ['colorDodge', '覆い焼きカラー'], ['colorBurn', '焼き込みカラー'],
  ['add', '加算'], ['hardLight', 'ハードライト'], ['softLight', 'ソフトライト'], ['difference', '差の絶対値'],
  ['exclusion', '除外'], ['hue', '色相'], ['saturation', '彩度'], ['color', 'カラー'], ['luminosity', '輝度'],
];
const BLEND_NAME = new Map(BLEND_MODES);

interface Row {
  el: HTMLLIElement;
  layer: Layer;
  eye: HTMLButtonElement;
  thumb: HTMLCanvasElement;
  name: HTMLSpanElement;
  meta: HTMLSpanElement;
}

export function createLayerPanel(commands: Commands): HTMLElement {
  const list = h('ul', { class: 'layers' });
  const rows = new Map<string, Row>();
  let dragging: string | null = null;

  let opacityStart: { layer: Layer; value: number } | null = null;
  const opacityOut = h('output', {});
  const opacity = h('input', {
    type: 'range', min: 0, max: 100, 'aria-label': 'レイヤーの不透明度', 'data-testid': 'layer-opacity',
    oninput: () => {
      opacityStart ??= { layer: store.activeLayer, value: store.activeLayer.opacity };
      actions.previewLayerSetting(opacityStart.layer, 'opacity', Number(opacity.value) / 100);
      opacityOut.textContent = `${opacity.value} %`;
    },
    onchange: () => {
      // 操作の開始から終了までを、履歴の 1 件にまとめる
      const start = opacityStart ?? { layer: store.activeLayer, value: store.activeLayer.opacity };
      opacityStart = null;
      actions.setLayerSetting(start.layer, 'opacity', Number(opacity.value) / 100, start.value);
      opacity.blur();
    },
  });

  const blend = h('select', {
    'aria-label': '合成モード', 'data-testid': 'layer-blend',
    onchange: () => {
      actions.setLayerSetting(store.activeLayer, 'blend', blend.value as BlendMode);
      blend.blur();
    },
  }, ...BLEND_MODES.map(([value, text]) => h('option', { value }, text)));
  const clip = h('button', {
    type: 'button', class: 'toggle', 'data-testid': 'layer-clip', title: '下のレイヤーでクリッピング',
    onclick: () => {
      const layer = store.activeLayer;
      // 一番下のレイヤーには、クリッピングする相手がいない
      if (store.doc.layers.indexOf(layer) === 0) return;
      actions.setLayerSetting(layer, 'clip', !layer.clip);
    },
  }, icon('clip'), 'クリッピング');
  const lock = h('button', {
    type: 'button', class: 'toggle', 'data-testid': 'layer-lock', title: '透明ピクセルをロック',
    onclick: () => actions.setLayerSetting(store.activeLayer, 'lockAlpha', !store.activeLayer.lockAlpha),
  }, icon('lock'), '透明をロック');

  const maskButton = (label: string, id: string, run: () => void) =>
    h('button', { type: 'button', class: 'toggle', 'data-testid': id, onclick: run }, label);
  const maskAdd = maskButton('マスクを追加', 'mask-add', () => commands.maskCommand('add'));
  const maskEdit = maskButton('マスクを編集', 'mask-edit', () => actions.setMaskEditing(!store.maskEditing));
  const maskApply = maskButton('適用', 'mask-apply', () => commands.maskCommand('apply'));
  const maskDelete = maskButton('削除', 'mask-delete', () => commands.maskCommand('delete'));
  maskAdd.title = '選択範囲があれば、その中だけが見えるマスクにする';
  maskEdit.title = 'マスクの編集(ペンで見える部分を足し、消しゴムで隠す)';
  maskApply.title = 'マスクをレイヤーの画像に焼き込む';
  const maskRow = h('div', { class: 'toggles' }, maskAdd, maskEdit, maskApply, maskDelete);

  const paperEye = iconButton('eye', '用紙の表示切り替え', () => actions.setPaper({ visible: !store.doc.paper.visible }));
  const paperColor = h('input', {
    type: 'color', 'aria-label': '用紙の色',
    onchange: () => actions.setPaper({ color: paperColor.value }),
  });

  const root = h('section', { class: 'layer-panel' },
    h('h2', {}, 'レイヤー'),
    h('label', { class: 'field' }, h('span', {}, '合成モード'), blend),
    h('label', { class: 'field' }, h('span', {}, '不透明度', opacityOut), opacity),
    h('div', { class: 'toggles' }, clip, lock),
    maskRow,
    h('div', { class: 'layer-actions' },
      iconButton('plus', '新規ラスターレイヤー (Ctrl+Shift+N)', actions.addRasterLayer),
      iconButton('p5', '新規 p5 レイヤー', () => actions.addP5Layer()),
      iconButton('copy', '複製', actions.duplicateLayer),
      iconButton('merge', '下のレイヤーに結合', () => commands.mergeDown()),
      iconButton('up', '上へ', () => actions.moveLayer(store.activeLayer.id, store.doc.layers.indexOf(store.activeLayer) + 1)),
      iconButton('down', '下へ', () => actions.moveLayer(store.activeLayer.id, store.doc.layers.indexOf(store.activeLayer) - 1)),
      iconButton('trash', '削除', () => commands.deleteLayer()),
    ),
    list,
    h('div', { class: 'paper-row' }, paperEye, paperColor, h('span', {}, '用紙')),
  );

  function startRename(row: Row) {
    const input = h('input', { type: 'text', class: 'rename', value: row.layer.name });
    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      const value = input.value.trim();
      input.replaceWith(row.name);
      if (commit && value) actions.setLayerSetting(row.layer, 'name', value);
    };
    input.addEventListener('keydown', (e) => {
      // 変換の確定に使う Enter では名前を確定しない
      if (e.isComposing) return;
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    row.name.replaceWith(input);
    input.select();
  }

  function createRow(layer: Layer): Row {
    const eye = iconButton('eye', '表示切り替え', () => actions.setLayerSetting(layer, 'visible', !layer.visible));
    eye.addEventListener('click', (e) => e.stopPropagation());
    const thumb = h('canvas', { class: 'thumb', width: THUMB, height: THUMB });
    const name = h('span', { class: 'layer-name' });
    const meta = h('span', { class: 'layer-meta' });
    const el = h('li', { draggable: 'true', 'data-layer': layer.id }, eye, thumb, h('div', { class: 'layer-text' }, name, meta));
    const row: Row = { el, layer, eye, thumb, name, meta };
    el.addEventListener('click', () => actions.selectLayer(layer.id));
    name.addEventListener('dblclick', () => startRename(row));
    el.addEventListener('dragstart', (e) => {
      dragging = layer.id;
      e.dataTransfer!.effectAllowed = 'move';
      e.dataTransfer!.setData('text/plain', layer.id);
    });
    el.addEventListener('dragover', (e) => { if (dragging) e.preventDefault(); });
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      if (dragging) actions.moveLayer(dragging, store.doc.layers.indexOf(layer));
    });
    el.addEventListener('dragend', () => { dragging = null; });
    return row;
  }

  function render() {
    const doc = store.doc;
    for (const [id, row] of rows) {
      if (!doc.layers.includes(row.layer)) {
        row.el.remove();
        rows.delete(id);
      }
    }
    // 画面では上のレイヤーほど上に並べる
    [...doc.layers].reverse().forEach((layer, i) => {
      let row = rows.get(layer.id);
      if (!row) rows.set(layer.id, (row = createRow(layer)));
      // ダブルクリックが途切れないように、位置が変わるときだけ動かす
      if (list.children[i] !== row.el) list.insertBefore(row.el, list.children[i] ?? null);
      const active = layer.id === doc.activeLayerId;
      row.el.classList.toggle('active', active);
      row.el.classList.toggle('hidden-layer', !layer.visible);
      row.eye.replaceChildren(icon(layer.visible ? 'eye' : 'eyeOff'));
      row.name.textContent = layer.name;
      const parts: string[] = [];
      if (layer.opacity < 1) parts.push(`${Math.round(layer.opacity * 100)}%`);
      if (layer.blend !== 'normal') parts.push(BLEND_NAME.get(layer.blend) ?? layer.blend);
      if (layer.clip) parts.push('クリッピング');
      if (layer.lockAlpha) parts.push('ロック');
      if (layer.mask) parts.push(active && store.maskEditing ? 'マスク編集中' : 'マスク');
      if (layer.p5) {
        parts.push('p5');
        if (commands.p5.isRunning(layer.id)) parts.push('実行中');
        else if (isStale(layer)) parts.push('● 未実行の変更');
      }
      row.meta.textContent = parts.join(' / ');
    });
    const layer = store.activeLayer;
    blend.value = layer.blend;
    clip.setAttribute('aria-pressed', String(layer.clip));
    clip.disabled = doc.layers.indexOf(layer) === 0;
    lock.setAttribute('aria-pressed', String(layer.lockAlpha));
    const hasMask = !!layer.mask;
    maskAdd.hidden = hasMask;
    for (const b of [maskEdit, maskApply, maskDelete]) b.hidden = !hasMask;
    maskEdit.setAttribute('aria-pressed', String(hasMask && store.maskEditing));
    if (!opacityStart) opacity.value = String(Math.round(layer.opacity * 100));
    opacityOut.textContent = `${opacity.value} %`;
    paperEye.replaceChildren(icon(doc.paper.visible ? 'eye' : 'eyeOff'));
    paperColor.value = doc.paper.color;
  }

  let thumbTimer = 0;
  function scheduleThumbnails() {
    clearTimeout(thumbTimer);
    thumbTimer = window.setTimeout(() => {
      for (const { layer, thumb } of rows.values()) {
        const ctx = context2d(thumb);
        ctx.clearRect(0, 0, THUMB, THUMB);
        const scale = Math.min(THUMB / layer.canvas.width, THUMB / layer.canvas.height);
        const w = layer.canvas.width * scale;
        const hh = layer.canvas.height * scale;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect((THUMB - w) / 2, (THUMB - hh) / 2, w, hh);
        ctx.drawImage(layer.canvas, (THUMB - w) / 2, (THUMB - hh) / 2, w, hh);
      }
    }, 200);
  }

  store.on('doc', () => { render(); scheduleThumbnails(); });
  store.on('pixels', scheduleThumbnails);
  render();
  scheduleThumbnails();
  return root;
}
