import * as actions from '../state/actions';
import { context2d, isFolder, isStale, type BlendMode, type FolderBlend, type LayerNode } from '../state/layer';
import { store } from '../state/store';
import { canClip, locate } from '../state/tree';
import type { Commands } from './commands';
import { h, icon, iconButton } from './dom';

const THUMB = 40;
/** フォルダーの中の項目を、1 段ごとにずらす幅(px) */
const INDENT = 14;

/** SPEC §7.1 の表の並び */
export const BLEND_MODES: [BlendMode, string][] = [
  ['normal', '通常'], ['multiply', '乗算'], ['screen', 'スクリーン'], ['overlay', 'オーバーレイ'],
  ['darken', '比較(暗)'], ['lighten', '比較(明)'], ['colorDodge', '覆い焼きカラー'], ['colorBurn', '焼き込みカラー'],
  ['add', '加算'], ['hardLight', 'ハードライト'], ['softLight', 'ソフトライト'], ['difference', '差の絶対値'],
  ['exclusion', '除外'], ['hue', '色相'], ['saturation', '彩度'], ['color', 'カラー'], ['luminosity', '輝度'],
];
const BLEND_NAME = new Map<FolderBlend, string>([...BLEND_MODES, ['passThrough', '通過']]);

interface Row {
  el: HTMLLIElement;
  node: LayerNode;
  eye: HTMLButtonElement;
  /** フォルダーには無い */
  thumb: HTMLCanvasElement | null;
  /** フォルダーの開閉。レイヤーには無い */
  toggle: HTMLButtonElement | null;
  name: HTMLSpanElement;
  meta: HTMLSpanElement;
}

/** ドロップした位置。行の上側なら上、下側なら下、フォルダーの行の中ほどなら中に入れる */
type DropZone = 'above' | 'below' | 'into';

/** 画面に出す行(上から順)。閉じたフォルダーの中身は出さない */
function visibleRows(nodes: LayerNode[], depth = 0, out: { node: LayerNode; depth: number }[] = []) {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    out.push({ node, depth });
    if (isFolder(node) && node.open) visibleRows(node.children, depth + 1, out);
  }
  return out;
}

export function createLayerPanel(commands: Commands): HTMLElement {
  const list = h('ul', { class: 'layers' });
  const rows = new Map<string, Row>();
  let dragging: string | null = null;

  let opacityStart: { node: LayerNode; value: number } | null = null;
  const opacityOut = h('output', {});
  const opacity = h('input', {
    type: 'range', min: 0, max: 100, 'aria-label': 'レイヤーの不透明度', 'data-testid': 'layer-opacity',
    oninput: () => {
      opacityStart ??= { node: store.activeNode, value: store.activeNode.opacity };
      actions.previewLayerSetting(opacityStart.node, 'opacity', Number(opacity.value) / 100);
      opacityOut.textContent = `${opacity.value} %`;
    },
    onchange: () => {
      // 操作の開始から終了までを、履歴の 1 件にまとめる
      const start = opacityStart ?? { node: store.activeNode, value: store.activeNode.opacity };
      opacityStart = null;
      actions.setLayerSetting(start.node, 'opacity', Number(opacity.value) / 100, start.value);
      opacity.blur();
    },
  });

  // 「通過」はフォルダーを選んでいるときだけ選べる
  const passThrough = h('option', { value: 'passThrough' }, '通過');
  const blend = h('select', {
    'aria-label': '合成モード', 'data-testid': 'layer-blend',
    onchange: () => {
      const node = store.activeNode;
      if (isFolder(node)) actions.setLayerSetting(node, 'blend', blend.value as FolderBlend);
      else actions.setLayerSetting(node, 'blend', blend.value as BlendMode);
      blend.blur();
    },
  }, passThrough, ...BLEND_MODES.map(([value, text]) => h('option', { value }, text)));
  const clip = h('button', {
    type: 'button', class: 'toggle', 'data-testid': 'layer-clip', title: '下のレイヤーでクリッピング',
    onclick: () => {
      const layer = store.activeLayer;
      const at = layer && locate(store.doc.layers, layer.id);
      // すぐ下に同じフォルダーのレイヤーが無ければ、クリッピングする相手がいない
      if (!layer || !at || (!layer.clip && !canClip(at.siblings, at.index))) return;
      actions.setLayerSetting(layer, 'clip', !layer.clip);
    },
  }, icon('clip'), 'クリッピング');
  const lock = h('button', {
    type: 'button', class: 'toggle', 'data-testid': 'layer-lock', title: '透明ピクセルをロック',
    onclick: () => {
      const layer = store.activeLayer;
      if (layer) actions.setLayerSetting(layer, 'lockAlpha', !layer.lockAlpha);
    },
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
      iconButton('folder', '新規フォルダー', actions.addFolder, { 'data-testid': 'folder-add' }),
      iconButton('copy', '複製', actions.duplicateLayer),
      iconButton('merge', '下のレイヤーに結合', () => commands.mergeDown()),
      iconButton('up', '上へ(フォルダーの一番上では、フォルダーの外へ)', () => actions.stepNode(store.activeNode.id, 1)),
      iconButton('down', '下へ(フォルダーの一番下では、フォルダーの外へ)', () => actions.stepNode(store.activeNode.id, -1)),
      iconButton('trash', '削除', () => commands.deleteLayer()),
    ),
    list,
    h('div', { class: 'paper-row' }, paperEye, paperColor, h('span', {}, '用紙')),
  );

  function startRename(row: Row) {
    const input = h('input', { type: 'text', class: 'rename', value: row.node.name });
    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      const value = input.value.trim();
      input.replaceWith(row.name);
      if (commit && value) actions.setLayerSetting(row.node, 'name', value);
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

  function dropZone(row: Row, e: DragEvent): DropZone {
    const r = row.el.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    if (y < 0.25) return 'above';
    // 開いたフォルダーの行のすぐ下は中身の一番上なので、フォルダーの中に入れる(フォルダーの下に出すのは「下へ」で行う)
    if (isFolder(row.node)) return y > 0.75 && !row.node.open ? 'below' : 'into';
    if (y > 0.75) return 'below';
    // 中ほどでは、落とした行の場所を取る(下へ運んだらその下、上へ運んだらその上)
    const from = dragging ? rows.get(dragging)?.el : undefined;
    const rowsEls = [...list.children];
    return from && rowsEls.indexOf(from) < rowsEls.indexOf(row.el) ? 'below' : 'above';
  }

  function clearDropMarks() {
    list.querySelectorAll('.drop-above, .drop-below, .drop-into').forEach((el) => el.classList.remove('drop-above', 'drop-below', 'drop-into'));
  }

  function drop(target: LayerNode, zone: DropZone) {
    if (!dragging || dragging === target.id) return;
    if (zone === 'into' && isFolder(target)) {
      actions.moveNode(dragging, { parent: target, index: target.children.length });
      return;
    }
    const at = locate(store.doc.layers, target.id);
    if (!at) return;
    actions.moveNode(dragging, { parent: at.parent, index: zone === 'above' ? at.index + 1 : at.index });
  }

  function createRow(node: LayerNode): Row {
    const eye = iconButton('eye', '表示切り替え', () => actions.setLayerSetting(node, 'visible', !node.visible));
    eye.addEventListener('click', (e) => e.stopPropagation());
    const folder = isFolder(node) ? node : null;
    const toggle = folder
      ? iconButton('chevron', 'フォルダーを開く・閉じる', () => actions.setFolderOpen(folder, !folder.open), { class: 'icon-button folder-toggle' })
      : null;
    toggle?.addEventListener('click', (e) => e.stopPropagation());
    const thumb = folder ? null : h('canvas', { class: 'thumb', width: THUMB, height: THUMB });
    const name = h('span', { class: 'layer-name' });
    const meta = h('span', { class: 'layer-meta' });
    const el = h('li', { draggable: 'true', 'data-layer': node.id },
      eye, toggle, folder ? h('span', { class: 'folder-icon' }, icon('folder')) : thumb,
      h('div', { class: 'layer-text' }, name, meta));
    if (folder) el.classList.add('folder');
    const row: Row = { el, node, eye, thumb, toggle, name, meta };
    el.addEventListener('click', () => actions.selectLayer(node.id));
    name.addEventListener('dblclick', () => startRename(row));
    el.addEventListener('dragstart', (e) => {
      dragging = node.id;
      e.dataTransfer!.effectAllowed = 'move';
      e.dataTransfer!.setData('text/plain', node.id);
    });
    el.addEventListener('dragover', (e) => {
      if (!dragging) return;
      e.preventDefault();
      clearDropMarks();
      el.classList.add(`drop-${dropZone(row, e)}`);
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-above', 'drop-below', 'drop-into'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      clearDropMarks();
      drop(node, dropZone(row, e));
    });
    el.addEventListener('dragend', () => { dragging = null; clearDropMarks(); });
    return row;
  }

  function render() {
    const doc = store.doc;
    const shown = visibleRows(doc.layers);
    const ids = new Set(shown.map((r) => r.node.id));
    for (const [id, row] of rows) {
      // 消えた項目と、閉じたフォルダーの中の項目の行を外す
      if (!ids.has(id) || locate(doc.layers, id)?.node !== row.node) {
        row.el.remove();
        rows.delete(id);
      }
    }
    shown.forEach(({ node, depth }, i) => {
      let row = rows.get(node.id);
      if (!row) rows.set(node.id, (row = createRow(node)));
      // ダブルクリックが途切れないように、位置が変わるときだけ動かす
      if (list.children[i] !== row.el) list.insertBefore(row.el, list.children[i] ?? null);
      row.el.style.paddingLeft = depth ? `${4 + depth * INDENT}px` : '';
      row.el.dataset.depth = String(depth);
      const active = node.id === doc.activeLayerId;
      row.el.classList.toggle('active', active);
      row.el.classList.toggle('hidden-layer', !node.visible);
      row.eye.replaceChildren(icon(node.visible ? 'eye' : 'eyeOff'));
      row.name.textContent = node.name;
      const parts: string[] = [];
      if (node.opacity < 1) parts.push(`${Math.round(node.opacity * 100)}%`);
      if (isFolder(node)) {
        row.el.classList.toggle('closed', !node.open);
        row.toggle?.setAttribute('aria-expanded', String(node.open));
        if (node.blend !== 'passThrough') parts.push(BLEND_NAME.get(node.blend) ?? node.blend);
        parts.push(node.children.length ? `${node.children.length} 項目` : '空');
        row.meta.textContent = parts.join(' / ');
        return;
      }
      if (node.blend !== 'normal') parts.push(BLEND_NAME.get(node.blend) ?? node.blend);
      if (node.clip) parts.push('クリッピング');
      if (node.lockAlpha) parts.push('ロック');
      if (node.mask) parts.push(active && store.maskEditing ? 'マスク編集中' : 'マスク');
      if (node.p5) {
        parts.push('p5');
        if (commands.p5.isRunning(node.id)) parts.push('実行中');
        else if (isStale(node)) parts.push('● 未実行の変更');
      }
      row.meta.textContent = parts.join(' / ');
    });
    while (list.children.length > shown.length) list.lastElementChild!.remove();

    const node = store.activeNode;
    const layer = store.activeLayer;
    passThrough.hidden = !!layer;
    passThrough.disabled = !!layer;
    blend.value = node.blend;
    const at = locate(doc.layers, node.id);
    clip.setAttribute('aria-pressed', String(!!layer?.clip));
    clip.disabled = !layer || !at || (!layer.clip && !canClip(at.siblings, at.index));
    lock.setAttribute('aria-pressed', String(!!layer?.lockAlpha));
    lock.disabled = !layer;
    const hasMask = !!layer?.mask;
    maskAdd.hidden = hasMask;
    maskAdd.disabled = !layer;
    for (const b of [maskEdit, maskApply, maskDelete]) b.hidden = !hasMask;
    maskEdit.setAttribute('aria-pressed', String(hasMask && store.maskEditing));
    if (!opacityStart) opacity.value = String(Math.round(node.opacity * 100));
    opacityOut.textContent = `${opacity.value} %`;
    paperEye.replaceChildren(icon(doc.paper.visible ? 'eye' : 'eyeOff'));
    paperColor.value = doc.paper.color;
  }

  let thumbTimer = 0;
  function scheduleThumbnails() {
    clearTimeout(thumbTimer);
    thumbTimer = window.setTimeout(() => {
      for (const { node, thumb } of rows.values()) {
        if (!thumb || isFolder(node)) continue;
        const ctx = context2d(thumb);
        ctx.clearRect(0, 0, THUMB, THUMB);
        const scale = Math.min(THUMB / node.canvas.width, THUMB / node.canvas.height);
        const w = node.canvas.width * scale;
        const hh = node.canvas.height * scale;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect((THUMB - w) / 2, (THUMB - hh) / 2, w, hh);
        ctx.drawImage(node.canvas, (THUMB - w) / 2, (THUMB - hh) / 2, w, hh);
      }
    }, 200);
  }

  store.on('doc', () => { render(); scheduleThumbnails(); });
  store.on('pixels', scheduleThumbnails);
  render();
  scheduleThumbnails();
  return root;
}
