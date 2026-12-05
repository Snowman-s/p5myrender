/** ツール一覧と、ツールの設定・描画色 */
import type { PaintSettings } from '../engine/paint-session';
import { formatColor, hexToRgb, parseColor, rgbToHex } from '../state/color';
import { bindingFor, formatBinding } from '../input/keymap';
import { prefs } from '../state/prefs';
import { isStrokeTool, store, type ToolId } from '../state/store';
import { createColorWheel } from './color-wheel';
import { h, iconButton } from './dom';

const MAX_SIZE = 1000;

/** ツール名と、ショートカット以外の補足。キーは割り当てから引く */
const TOOLS: { id: ToolId; title: string }[] = [
  { id: 'pen', title: 'ペン (P)' },
  { id: 'brush', title: 'ブラシ (B)' },
  { id: 'eraser', title: '消しゴム (E)' },
  { id: 'p5brush', title: 'p5 ブラシ (U)' },
  { id: 'fill', title: '塗りつぶし (G)' },
  { id: 'lasso', title: '投げなわ塗り (J)' },
  { id: 'eyedropper', title: 'スポイト (I / Alt)' },
  { id: 'selectRect', title: '矩形選択 (M)' },
  { id: 'selectLasso', title: '投げなわ選択 (L)' },
  { id: 'move', title: 'レイヤー移動 (K)' },
  { id: 'hand', title: '手のひら (H / Space)' },
];

/** クリスタのサイズ一覧のように、丸の大きさでサイズを選ぶ */
const SIZE_PRESETS = [1, 2, 3, 5, 8, 12, 20, 30, 50, 80, 120, 200];

export function swapColors() {
  [store.color, store.subColor] = [store.subColor, store.color];
  [store.alpha, store.subAlpha] = [store.subAlpha, store.alpha];
  store.emit('tool');
}

export function setTool(tool: ToolId) {
  store.tool = tool;
  store.emit('tool');
}

export function stepBrushSize(direction: 1 | -1) {
  const s = store.tool === 'p5brush' ? store.p5Brush : isStrokeTool(store.tool) ? store.settings[store.tool] : null;
  if (!s) return;
  // 小さいサイズでは 1px 刻み、大きいサイズでは割合で変える
  const step = Math.max(1, Math.round(s.size * 0.1));
  s.size = Math.min(MAX_SIZE, Math.max(1, s.size + direction * step));
  store.emit('tool');
}

export function createToolbar(): HTMLElement {
  const buttons = TOOLS.map((t) => iconButton(t.id, t.title, () => setTool(t.id), { 'data-tool': t.id }));
  const update = () => buttons.forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.tool === store.tool));
    // キーを変更できるので、ツールチップは今の割り当てから作る
    const t = TOOLS.find((x) => x.id === b.dataset.tool)!;
    const key = formatBinding(bindingFor(`tool.${t.id}`, prefs.shortcuts));
    const extra = t.id === 'eyedropper' ? ' / Alt' : t.id === 'hand' ? ' / Space' : '';
    const title = `${t.title.replace(/ \(.*\)$/, '')} (${key}${extra})`;
    b.title = title;
    b.setAttribute('aria-label', title);
  });
  store.on('tool', update);
  update();
  return h('nav', { class: 'toolbar', 'aria-label': 'ツール' }, ...buttons);
}

/** サイズは小さい値を細かく指定できるように、スライダーを 2 乗の目盛りにする */
const toSlider = (size: number) => Math.round(Math.sqrt((size - 1) / (MAX_SIZE - 1)) * 1000);
const fromSlider = (v: number) => Math.round(1 + (v / 1000) ** 2 * (MAX_SIZE - 1));

export function createToolProps(): HTMLElement {
  const root = h('section', { class: 'tool-props' });
  const wheel = createColorWheel((hex) => setColor(hex));
  const channel = (label: string, max: number, write: (v: number) => void) => {
    const input = h('input', {
      type: 'number', min: 0, max, step: 1, 'aria-label': label,
      onchange: () => {
        const v = Math.round(Number(input.value));
        if (Number.isFinite(v)) write(Math.min(max, Math.max(0, v)));
        else update();
      },
    });
    return { input, label: h('label', { class: 'channel' }, h('span', {}, label), input) };
  };
  const rgbWrite = (i: 0 | 1 | 2) => (v: number) => {
    const rgb = hexToRgb(store.color);
    rgb[i] = v;
    setColor(rgbToHex(...rgb));
  };
  const chR = channel('R', 255, rgbWrite(0));
  const chG = channel('G', 255, rgbWrite(1));
  const chB = channel('B', 255, rgbWrite(2));
  const chA = channel('A', 255, (v) => { store.alpha = v / 255; store.emit('tool'); });
  const swatch = h('div', { class: 'swatch', 'aria-hidden': 'true', title: 'メイン色' }, h('div', {}));
  const subSwatch = h('div', { class: 'swatch sub', 'aria-hidden': 'true', title: 'サブ色' }, h('div', {}));
  const swap = iconButton('swap', 'メイン色とサブ色を入れ替える (X)', swapColors, { 'data-testid': 'swap-colors' });
  // #rrggbb のほか、アルファ付きの #rrggbbaa も受け付ける
  const hex = h('input', {
    type: 'text', class: 'hex', maxlength: 9, 'aria-label': '色(16進数)', spellcheck: 'false',
    onchange: () => {
      const c = parseColor(hex.value);
      if (!c) { update(); return; }
      if (c.alpha !== null) store.alpha = c.alpha;
      setColor(c.hex);
    },
  });
  function setColor(color: string) {
    store.color = color;
    store.emit('tool');
  }

  const transparent = h('input', {
    type: 'checkbox', 'data-testid': 'transparent-color',
    onchange: () => { store.transparent = transparent.checked; transparent.blur(); store.emit('tool'); },
  });
  const recent = h('div', { class: 'recent-colors', role: 'group', 'aria-label': '使った色' });
  const body = h('div', {});
  root.append(
    h('h2', {}, '描画色'),
    wheel.el,
    h('div', { class: 'channels' }, chR.label, chG.label, chB.label, chA.label),
    h('div', { class: 'color-row' }, swatch, subSwatch, swap, hex),
    h('label', { class: 'check' }, transparent, '透明色(描くと消える)'),
    recent,
    body,
  );

  let shownTool: ToolId | null = null;
  let sync: (() => void)[] = [];

  function slider(label: string, read: () => number, write: (v: number) => void, opts: {
    min: number; max: number; unit: string; key: string;
    to?: (v: number) => number; from?: (v: number) => number;
  }) {
    const to = opts.to ?? ((v) => v);
    const from = opts.from ?? ((v) => v);
    const out = h('output', {});
    const input = h('input', {
      type: 'range', min: to(opts.min), max: to(opts.max), 'data-setting': opts.key, 'aria-label': label,
      oninput: () => { write(from(Number(input.value))); store.emit('tool'); },
      onchange: () => input.blur(),
    });
    sync.push(() => {
      const v = read();
      if (document.activeElement !== input) input.value = String(to(v));
      out.textContent = `${v}${opts.unit}`;
    });
    return h('label', { class: 'field' }, h('span', {}, label, out), input);
  }

  /** 設定欄に使う、選択肢の一覧 */
  function choice(label: string, options: [string, string][], read: () => string, write: (v: string) => void, key: string) {
    const select = h('select', {
      'aria-label': label, 'data-setting': key,
      onchange: () => { write(select.value); select.blur(); store.emit('tool'); },
    }, ...options.map(([value, text]) => h('option', { value }, text)));
    sync.push(() => { select.value = read(); });
    return h('label', { class: 'field' }, h('span', {}, label), select);
  }

  function presets(s: { size: number }) {
    const row = h('div', { class: 'size-presets', role: 'group', 'aria-label': 'サイズのプリセット' });
    const buttons = SIZE_PRESETS.map((size) => {
      // 大きいサイズも一覧に収まるように、直径は平方根で縮める
      const d = Math.max(2, Math.min(18, Math.round(Math.sqrt(size) * 1.6)));
      const dot = h('span', { class: 'dot' });
      dot.style.width = dot.style.height = `${d}px`;
      const b = h('button', {
        type: 'button', title: `${size} px`, 'aria-label': `サイズ ${size} px`, 'data-size': size,
        onclick: () => { s.size = size; b.blur(); store.emit('tool'); },
      }, dot);
      return b;
    });
    row.append(...buttons);
    sync.push(() => buttons.forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.size) === s.size))));
    return row;
  }

  function build(tool: ToolId) {
    sync = [];
    body.replaceChildren();
    if (tool === 'hand') {
      body.append(h('p', { class: 'hint' }, 'ドラッグでスクロールします。どのツールでも Space を押している間は手のひらになります。'));
      return;
    }
    if (tool === 'eyedropper') {
      body.append(
        h('h2', {}, 'スポイト'),
        h('p', { class: 'hint' }, '表示中の合成結果から色を取ります。ドラッグしながら選べます。どのツールでも Alt を押している間は一時的にスポイトになります。'),
      );
      return;
    }
    if (tool === 'move') {
      body.append(
        h('h2', {}, 'レイヤー移動'),
        h('p', { class: 'hint' }, '編集中のレイヤー全体をドラッグでずらします(整数 px)。はみ出した部分は失われます。'),
      );
      return;
    }
    if (tool === 'selectRect' || tool === 'selectLasso') {
      body.append(
        h('h2', {}, tool === 'selectRect' ? '矩形選択' : '投げなわ選択'),
        h('p', { class: 'hint' }, 'ドラッグで範囲を選びます。描画・塗りつぶし・消去(Del)は、選択範囲の中だけに効きます。クリックで解除、Ctrl+A で全選択、Ctrl+D で解除します。'),
      );
      return;
    }
    if (tool === 'p5brush') {
      const s = store.p5Brush;
      body.append(
        h('h2', {}, 'p5 ブラシ'),
        slider('サイズ', () => s.size, (v) => { s.size = v; }, { min: 1, max: MAX_SIZE, unit: ' px', key: 'size', to: toSlider, from: fromSlider }),
        presets(s),
        h('p', { class: 'hint' }, 'ペンの動きに合わせて、p5 パネルに書いたコード(brushMove など)が描きます。サイズと描画色はコードに p.size、p.color で渡します。ペンを離すとレイヤーに描き込みます。'),
      );
      return;
    }
    if (tool === 'fill') {
      const f = store.fill;
      body.append(
        h('h2', {}, '塗りつぶし'),
        slider('色の誤差', () => f.tolerance, (v) => { f.tolerance = v; }, { min: 0, max: 255, unit: '', key: 'tolerance' }),
        choice('参照するレイヤー', [['layer', '編集中のレイヤーのみ'], ['all', '全レイヤー(用紙を除く)']],
          () => f.reference, (v) => { f.reference = v as typeof f.reference; }, 'reference'),
        slider('領域の拡大縮小', () => f.grow, (v) => { f.grow = v; }, { min: -10, max: 20, unit: ' px', key: 'grow' }),
        h('p', { class: 'hint' }, '不透明度は描画色の A で決まります。'),
      );
      return;
    }
    if (tool === 'lasso') {
      body.append(
        h('h2', {}, '投げなわ塗り'),
        choice('操作', [['paint', '塗る'], ['erase', '消す']],
          () => (store.lassoErase ? 'erase' : 'paint'), (v) => { store.lassoErase = v === 'erase'; }, 'lassoMode'),
        h('p', { class: 'hint' }, 'ドラッグで囲んだ範囲を、メイン色で塗ります。'),
      );
      return;
    }
    const s: PaintSettings = store.settings[tool];
    const percent = (key: 'opacity' | 'minSize' | 'hardness' | 'density') => ({
      read: () => Math.round((s[key] ?? 1) * 100),
      write: (v: number) => { s[key] = v / 100; },
    });
    const opacity = percent('opacity');
    const min = percent('minSize');
    const hard = percent('hardness');
    const density = percent('density');
    const check = (label: string, key: 'pressureSize' | 'pressureOpacity') => {
      const input = h('input', {
        type: 'checkbox', 'data-setting': key,
        onchange: () => { s[key] = input.checked; input.blur(); store.emit('tool'); },
      });
      sync.push(() => { input.checked = !!s[key]; });
      return h('label', { class: 'check' }, input, label);
    };

    body.append(
      h('h2', {}, tool === 'pen' ? 'ペン' : tool === 'brush' ? 'ブラシ' : '消しゴム'),
      slider('サイズ', () => s.size, (v) => { s.size = v; }, { min: 1, max: MAX_SIZE, unit: ' px', key: 'size', to: toSlider, from: fromSlider }),
      presets(s),
      // ペンとブラシの不透明度は描画色のアルファで決まる
      ...(tool === 'eraser' ? [slider('強さ', opacity.read, opacity.write, { min: 1, max: 100, unit: ' %', key: 'opacity' })] : []),
      ...(tool !== 'pen' ? [slider('硬さ', hard.read, hard.write, { min: 0, max: 100, unit: ' %', key: 'hardness' })] : []),
      ...(tool === 'brush' ? [slider('密度', density.read, density.write, { min: 1, max: 100, unit: ' %', key: 'density' })] : []),
      check('筆圧でサイズ', 'pressureSize'),
      ...(tool === 'brush' ? [h('br'), check('筆圧で不透明度', 'pressureOpacity')] : []),
      slider('最小サイズ', min.read, min.write, { min: 0, max: 100, unit: ' %', key: 'minSize' }),
      slider('手ブレ補正', () => s.stabilizer, (v) => { s.stabilizer = v; }, { min: 0, max: 100, unit: '', key: 'stabilizer' }),
    );
  }

  function update() {
    if (shownTool !== store.tool) build((shownTool = store.tool));
    sync.forEach((fn) => fn());
    transparent.checked = store.transparent;
    wheel.set(store.color);
    const [r, g, b] = hexToRgb(store.color);
    const a = Math.round(store.alpha * 255);
    for (const [ch, v] of [[chR, r], [chG, g], [chB, b], [chA, a]] as const) {
      if (document.activeElement !== ch.input) ch.input.value = String(v);
    }
    (swatch.firstElementChild as HTMLElement).style.background = `rgba(${r},${g},${b},${store.alpha})`;
    recent.replaceChildren(...store.recentColors.map((c) => {
      const b = h('button', { type: 'button', title: c, 'aria-label': `使った色 ${c}`, 'data-color': c, onclick: () => { setColor(c); b.blur(); } });
      b.style.background = c;
      return b;
    }));
    const [sr, sg, sb] = hexToRgb(store.subColor);
    (subSwatch.firstElementChild as HTMLElement).style.background = `rgba(${sr},${sg},${sb},${store.subAlpha})`;
    if (document.activeElement !== hex) hex.value = formatColor(store.color, store.alpha);
  }
  store.on('tool', update);
  update();
  return root;
}
