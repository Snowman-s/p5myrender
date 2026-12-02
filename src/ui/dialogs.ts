import { MAX_SIDE } from '../state/document';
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
    h('div', { class: 'dialog-buttons' },
      h('button', { type: 'button', onclick: () => dialog.close() }, 'キャンセル'),
      h('button', { type: 'submit', class: 'primary' }, 'OK'),
    ),
  );
  const dialog = openDialog(form);
}

const HELP: [string, string][] = [
  ['P / B / E', 'ペン / ブラシ / 消しゴム'],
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
  const dialog = openDialog(
    h('h2', {}, 'ヘルプ'),
    h('table', {}, ...HELP.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v)))),
    h('p', { class: 'warning' }, 'while(true) のような止まらないコードは時間切れになります。環境によっては画面ごと固まることがあります。Ctrl+S で .p5paint として保存できます。'),
    h('div', { class: 'dialog-buttons' }, h('button', { type: 'button', class: 'primary', onclick: () => dialog.close() }, '閉じる')),
  );
}
