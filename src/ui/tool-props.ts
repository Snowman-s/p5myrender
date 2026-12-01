/** ツール一覧と、ツールの設定・描画色 */
import type { PaintSettings } from '../engine/paint-session';
import { store, type ToolId } from '../state/store';
import { h, iconButton } from './dom';

const MAX_SIZE = 1000;

const TOOLS: { id: ToolId; title: string }[] = [
  { id: 'pen', title: 'ペン (P)' },
  { id: 'eraser', title: '消しゴム (E)' },
  { id: 'hand', title: '手のひら (H / Space)' },
];

export function setTool(tool: ToolId) {
  store.tool = tool;
  store.emit('tool');
}

export function stepBrushSize(direction: 1 | -1) {
  if (store.tool === 'hand') return;
  const s = store.settings[store.tool];
  // 小さいサイズでは 1px 刻み、大きいサイズでは割合で変える
  const step = Math.max(1, Math.round(s.size * 0.1));
  s.size = Math.min(MAX_SIZE, Math.max(1, s.size + direction * step));
  store.emit('tool');
}

export function createToolbar(): HTMLElement {
  const buttons = TOOLS.map((t) => iconButton(t.id, t.title, () => setTool(t.id), { 'data-tool': t.id }));
  const update = () => buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === store.tool)));
  store.on('tool', update);
  update();
  return h('nav', { class: 'toolbar', 'aria-label': 'ツール' }, ...buttons);
}

/** サイズは小さい値を細かく指定できるように、スライダーを 2 乗の目盛りにする */
const toSlider = (size: number) => Math.round(Math.sqrt((size - 1) / (MAX_SIZE - 1)) * 1000);
const fromSlider = (v: number) => Math.round(1 + (v / 1000) ** 2 * (MAX_SIZE - 1));

export function createToolProps(): HTMLElement {
  const root = h('section', { class: 'tool-props' });
  const colorPick = h('input', { type: 'color', 'aria-label': '描画色', oninput: () => setColor(colorPick.value) });
  const hex = h('input', {
    type: 'text', class: 'hex', maxlength: 7, 'aria-label': '色(16進数)', spellcheck: 'false',
    onchange: () => {
      const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.value.trim());
      if (!m) { hex.value = store.color; return; }
      const v = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
      setColor(`#${v.toLowerCase()}`);
    },
  });
  function setColor(color: string) {
    store.color = color;
    store.emit('tool');
  }

  const body = h('div', {});
  root.append(
    h('h2', {}, '描画色'),
    h('div', { class: 'color-row' }, colorPick, hex),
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

  function build(tool: ToolId) {
    sync = [];
    body.replaceChildren();
    if (tool === 'hand') {
      body.append(h('p', { class: 'hint' }, 'ドラッグでスクロールします。どのツールでも Space を押している間は手のひらになります。'));
      return;
    }
    const s: PaintSettings = store.settings[tool];
    const percent = (key: 'opacity' | 'minSize' | 'hardness') => ({
      read: () => Math.round(s[key] * 100),
      write: (v: number) => { s[key] = v / 100; },
    });
    const opacity = percent('opacity');
    const min = percent('minSize');
    const hard = percent('hardness');
    const pressure = h('input', {
      type: 'checkbox', 'data-setting': 'pressureSize',
      onchange: () => { s.pressureSize = pressure.checked; pressure.blur(); store.emit('tool'); },
    });
    sync.push(() => { pressure.checked = s.pressureSize; });

    body.append(
      h('h2', {}, tool === 'pen' ? 'ペン' : '消しゴム'),
      slider('サイズ', () => s.size, (v) => { s.size = v; }, { min: 1, max: MAX_SIZE, unit: ' px', key: 'size', to: toSlider, from: fromSlider }),
      slider('不透明度', opacity.read, opacity.write, { min: 1, max: 100, unit: ' %', key: 'opacity' }),
      ...(tool === 'eraser' ? [slider('硬さ', hard.read, hard.write, { min: 0, max: 100, unit: ' %', key: 'hardness' })] : []),
      h('label', { class: 'check' }, pressure, '筆圧でサイズ'),
      slider('最小サイズ', min.read, min.write, { min: 0, max: 100, unit: ' %', key: 'minSize' }),
    );
  }

  function update() {
    if (shownTool !== store.tool) build((shownTool = store.tool));
    sync.forEach((fn) => fn());
    colorPick.value = store.color;
    if (document.activeElement !== hex) hex.value = store.color;
  }
  store.on('tool', update);
  update();
  return root;
}
