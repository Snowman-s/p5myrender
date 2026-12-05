import { MAX_SIDE } from '../state/document';
import { ACTIONS, bindingFor, bindingOf, findConflict, formatBinding, isReserved, withBinding } from '../input/keymap';
import { clampTimeout, prefs, savePrefs, TIMEOUT_RANGE } from '../state/prefs';
import { store } from '../state/store';
import type { Commands } from './commands';
import { h } from './dom';

const PRESETS: [string, number, number][] = [
  ['1920 × 1080', 1920, 1080],
  ['1080 × 1080', 1080, 1080],
  ['2048 × 2048', 2048, 2048],
  ['A4 300dpi (2480 × 3508)', 2480, 3508],
  ['A4 350dpi (2894 × 4093)', 2894, 4093],
  ['B5 350dpi (2508 × 3541)', 2508, 3541],
];

/** これを超えると、数枚のレイヤーでもメモリが苦しくなる */
const LARGE_PIXELS = 4096 * 4096;

function openDialog(...children: Node[]): HTMLDialogElement {
  const dialog = h('dialog', {}, ...children);
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export function newDocumentDialog(commands: Commands) {
  const side = (value: number, name: string) =>
    h('input', { type: 'number', min: 1, max: MAX_SIDE, value, name, required: true });
  const width = side(store.doc.width, 'width');
  const height = side(store.doc.height, 'height');
  const paper = h('input', { type: 'color', value: store.doc.paper.color, name: 'paper' });
  const warning = h('p', { class: 'warning' });
  const check = () => {
    warning.textContent = Number(width.value) * Number(height.value) > LARGE_PIXELS
      ? 'かなり大きいサイズです。レイヤーを増やすとメモリが足りなくなる可能性があります。'
      : '';
  };
  width.addEventListener('input', check);
  height.addEventListener('input', check);
  const preset = h('select', {
    onchange: () => {
      const p = PRESETS[Number(preset.value)];
      if (p) { width.value = String(p[1]); height.value = String(p[2]); check(); }
    },
  }, h('option', { value: '' }, 'プリセットから選ぶ'), ...PRESETS.map((p, i) => h('option', { value: i }, p[0])));

  const form = h('form', {
    onsubmit: (e: Event) => {
      e.preventDefault();
      if (!commands.confirmDiscard()) return;
      commands.newDocument(Number(width.value), Number(height.value), paper.value);
      dialog.close();
    },
  },
    h('h2', {}, '新規作成'),
    h('label', {}, 'プリセット', preset),
    h('label', {}, '幅 (px)', width),
    h('label', {}, '高さ (px)', height),
    h('label', {}, '用紙の色', paper),
    warning,
    h('div', { class: 'dialog-buttons' },
      h('button', { type: 'button', onclick: () => dialog.close() }, 'キャンセル'),
      h('button', { type: 'submit', class: 'primary' }, '作成'),
    ),
  );
  const dialog = openDialog(form);
  check();
}

/** 操作ごとのキーの一覧。ボタンを押してから、割り当てたいキーを押す。変更はすぐに反映する */
function shortcutSection(): HTMLElement {
  const table = h('table', { class: 'shortcuts' });
  const message = h('p', { class: 'warning', role: 'status' });
  let capturing: string | null = null;

  const render = () => {
    table.replaceChildren(...ACTIONS.map((a) => h('tr', {},
      h('th', {}, a.label),
      h('td', {}, h('button', {
        type: 'button', 'data-action': a.id, 'aria-pressed': String(capturing === a.id),
        onclick: () => { capturing = a.id; message.textContent = ''; render(); table.querySelector<HTMLElement>(`[data-action="${a.id}"]`)?.focus(); },
      }, capturing === a.id ? 'キーを押してください…' : formatBinding(bindingFor(a.id, prefs.shortcuts)))),
    )));
  };

  const root = h('section', {},
    h('h2', {}, 'ショートカット'),
    h('p', { class: 'hint' }, '変更したい操作のボタンを押してから、割り当てるキーを押します(Esc でやめる)。変更はすぐに反映されます。'),
    table, message,
    h('button', {
      type: 'button', 'data-testid': 'reset-shortcuts',
      onclick: () => { prefs.shortcuts = {}; savePrefs(); capturing = null; message.textContent = ''; render(); store.emit('tool'); },
    }, 'ショートカットを既定に戻す'),
  );
  root.addEventListener('keydown', (e) => {
    if (!capturing) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { capturing = null; render(); return; }
    const binding = bindingOf(e);
    if (!binding) {
      if (e.altKey && !['Alt', 'Control', 'Shift', 'Meta'].includes(e.key)) message.textContent = 'Alt を含むキーは使えません(Alt はスポイトに使います)';
      return;
    }
    const conflict = findConflict(prefs.shortcuts, capturing, binding);
    if (isReserved(binding)) {
      message.textContent = `${formatBinding(binding)} は、保存・貼り付け・拡大縮小などに使われているので割り当てられません`;
      return;
    }
    if (conflict) {
      message.textContent = `${formatBinding(binding)} は「${conflict.label}」に使われています。先にそちらを変えてください`;
      return;
    }
    const id = capturing;
    prefs.shortcuts = withBinding(prefs.shortcuts, id, binding);
    savePrefs();
    capturing = null;
    message.textContent = '';
    render();
    store.emit('tool');
    table.querySelector<HTMLElement>(`[data-action="${id}"]`)?.focus();
  });
  render();
  return root;
}

/** キャンバスサイズの変更(絵はそのまま、基準の位置に置く)と、画像の拡大縮小 */
export function resizeDialog(commands: Commands, mode: 'canvas' | 'scale') {
  const { width: w0, height: h0 } = store.doc;
  const width = h('input', { type: 'number', min: 1, max: MAX_SIDE, value: w0, name: 'width', required: true, 'aria-label': '幅(px)' });
  const height = h('input', { type: 'number', min: 1, max: MAX_SIDE, value: h0, name: 'height', required: true, 'aria-label': '高さ(px)' });
  const keep = h('input', { type: 'checkbox', checked: true, 'aria-label': '縦横の比率を保つ' });
  const warning = h('p', { class: 'warning', role: 'status' });
  const check = () => {
    warning.textContent = Number(width.value) * Number(height.value) > LARGE_PIXELS
      ? 'かなり大きいサイズです。レイヤーが多いとメモリが足りなくなる可能性があります。'
      : '';
  };
  // 比率を保つときは、片方を変えるともう片方を合わせる
  width.addEventListener('input', () => {
    if (keep.checked && Number(width.value) > 0) height.value = String(Math.max(1, Math.round((Number(width.value) * h0) / w0)));
    check();
  });
  height.addEventListener('input', () => {
    if (keep.checked && Number(height.value) > 0) width.value = String(Math.max(1, Math.round((Number(height.value) * w0) / h0)));
    check();
  });

  let anchor = { x: 0, y: 0 } as { x: 0 | 0.5 | 1; y: 0 | 0.5 | 1 };
  const cells = [0, 0.5, 1].flatMap((y) => [0, 0.5, 1].map((x) => {
    const cell = h('button', {
      type: 'button', 'data-anchor': `${x},${y}`, 'aria-label': `基準の位置 ${['上', '中央', '下'][y * 2]}${['左', '中央', '右'][x * 2]}`,
      onclick: () => { anchor = { x, y } as typeof anchor; mark(); },
    });
    return { x, y, cell };
  }));
  const mark = () => cells.forEach(({ x, y, cell }) => cell.setAttribute('aria-pressed', String(x === anchor.x && y === anchor.y)));
  mark();

  const message = h('p', { class: 'warning', role: 'alert' });
  const form = h('form', {
    onsubmit: (e: Event) => {
      e.preventDefault();
      const reason = commands.resizeDocument(mode, Number(width.value), Number(height.value), anchor);
      if (reason) { message.textContent = reason; return; }
      dialog.close();
    },
  },
    h('h2', {}, mode === 'canvas' ? 'キャンバスサイズ変更' : '画像の拡大縮小'),
    h('p', { class: 'hint' }, mode === 'canvas'
      ? '絵の大きさは変えずに、キャンバスだけを変えます。広げた分は透明になり、狭めた分は切れます(取り消せます)。'
      : 'すべてのレイヤーを、絵ごと拡大縮小します(取り消せます)。p5 レイヤーも画素として拡大縮小されます。'),
    h('label', {}, '幅 (px)', width),
    h('label', {}, '高さ (px)', height),
    h('label', {}, '縦横の比率を保つ', keep),
    ...(mode === 'canvas' ? [h('div', { class: 'anchor-field' }, h('span', {}, '絵を置く位置'), h('div', { class: 'anchor-grid', role: 'group', 'aria-label': '絵を置く位置' }, ...cells.map((c) => c.cell)))] : []),
    warning, message,
    h('div', { class: 'dialog-buttons' },
      h('button', { type: 'button', onclick: () => dialog.close() }, 'キャンセル'),
      h('button', { type: 'submit', class: 'primary' }, '変更'),
    ),
  );
  const dialog = openDialog(form);
  // キャンバスサイズ変更は、既定では比率を保たない
  if (mode === 'canvas') keep.checked = false;
  check();
}

export function settingsDialog() {
  const timeout = h('input', {
    type: 'number', name: 'timeout', min: TIMEOUT_RANGE.min, max: TIMEOUT_RANGE.max, step: 1,
    value: prefs.p5TimeoutSec, required: true, 'aria-label': 'p5 の時間切れ(秒)',
  });
  const form = h('form', {
    onsubmit: (e: Event) => {
      e.preventDefault();
      prefs.p5TimeoutSec = clampTimeout(Number(timeout.value));
      savePrefs();
      dialog.close();
    },
  },
    h('h2', {}, '設定'),
    h('label', {}, 'p5 の時間切れ(秒)', timeout),
    h('p', { class: 'hint' }, `p5 の実行がこの秒数で終わらないと、時間切れにします(${TIMEOUT_RANGE.min}〜${TIMEOUT_RANGE.max})。重いスケッチは長くしてください。`),
    shortcutSection(),
    h('div', { class: 'dialog-buttons' },
      h('button', { type: 'button', onclick: () => dialog.close() }, 'キャンセル'),
      h('button', { type: 'submit', class: 'primary' }, 'OK'),
    ),
  );
  const dialog = openDialog(form);
  dialog.classList.add('settings');
}

const HELP: [string, string][] = [
  ['P / B / E', 'ペン / ブラシ / 消しゴム'],
  ['U', 'p5 ブラシ(p5 パネルに書いたコードがペンの動きに合わせて描く)'],
  ['G / J / I(Alt)', '塗りつぶし / 投げなわ塗り / スポイト(Alt を押している間も一時的に)'],
  ['M / L', '矩形選択 / 投げなわ選択'],
  ['K / H', 'レイヤー移動 / 手のひら'],
  ['X', 'メイン色とサブ色の入れ替え'],
  ['Ctrl+A / Ctrl+D', '全選択 / 選択解除'],
  ['Ctrl+C / Ctrl+X / Ctrl+V', '合成画像のコピー / 選択範囲の切り取り / 画像の貼り付け'],
  ['[ / ]', 'ブラシサイズ'],
  ['Shift+クリック / ドラッグ', '直線'],
  ['Space+ドラッグ、中ボタン', 'スクロール'],
  ['Shift+Space+ドラッグ', '回転'],
  ['ホイール、Ctrl + / -', '拡大・縮小'],
  ['Ctrl+0 / Ctrl+Alt+0', '全体表示 / 100% 表示'],
  ['Ctrl+Z / Ctrl+Y', '取り消し / やり直し'],
  ['Ctrl+Shift+N', '新規ラスターレイヤー(ブラウザ版では効きません)'],
  ['Delete', 'レイヤー(選択範囲があればその中)の消去'],
  ['Ctrl+S / Ctrl+Shift+S / Ctrl+O', '保存 / 名前を付けて保存 / 開く'],
  ['Ctrl+Enter', 'p5 を実行'],
  ['Esc', 'エディタから抜ける'],
];

export function helpDialog() {
  // ショートカットは変更できるので、一覧は既定の割り当てを示す
  const dialog = openDialog(
    h('h2', {}, 'ヘルプ'),
    h('table', {}, ...HELP.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v)))),
    h('p', { class: 'hint' }, 'ここに載せているキーは既定です。編集 > 設定… で変更できます。'),
    h('p', { class: 'warning' }, 'while(true) のような止まらないコードは時間切れになります。環境によっては画面ごと固まることがあります。Ctrl+S で .p5paint として保存できます。'),
    h('div', { class: 'dialog-buttons' }, h('button', { type: 'button', class: 'primary', onclick: () => dialog.close() }, '閉じる')),
  );
}
