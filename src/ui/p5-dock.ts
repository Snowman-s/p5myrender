/** 画面下部の p5 パネル: エディタ、実行、シード値、パラメーター、コンソール。p5 ブラシを選んでいる間は、ブラシのコードを編集する */
import { indentWithTab } from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { keymap } from '@codemirror/view';
import { basicSetup, EditorView } from 'codemirror';
import dotsBare from '../p5runner/samples/dots-bare.js?raw';
import flowField from '../p5runner/samples/flow-field.js?raw';
import focusLines from '../p5runner/samples/focus-lines.js?raw';
import halftone from '../p5runner/samples/halftone.js?raw';
import polkaDots from '../p5runner/samples/polka-dots.js?raw';
import screenTone from '../p5runner/samples/screen-tone.js?raw';
import brushBristles from '../p5runner/samples/brushes/bristles.js?raw';
import brushKaleidoscope from '../p5runner/samples/brushes/kaleidoscope.js?raw';
import brushRainbow from '../p5runner/samples/brushes/rainbow.js?raw';
import brushRibbon from '../p5runner/samples/brushes/ribbon.js?raw';
import brushScatter from '../p5runner/samples/brushes/scatter.js?raw';
import { captureP5Baseline, randomSeedValue, type P5Baseline } from '../state/actions';
import { isStale, type Layer } from '../state/layer';
import { prefs, savePrefs } from '../state/prefs';
import { store } from '../state/store';
import { requestAutoRerun } from '../p5runner/auto-rerun';
import { formatParam, paramShape, parseParams, type Param } from '../p5runner/params';
import { usesBelow } from '../p5runner/prepare';
import type { RunError } from '../p5runner/runner';
import { P5_VERSION } from '../p5runner/runner';
import type { Commands } from './commands';
import { h, icon, iconButton } from './dom';
import { getTheme, onThemeChange } from './theme';

const SAMPLES: [string, string][] = [
  ['水玉', polkaDots],
  ['フローフィールド', flowField],
  ['スクリーントーン', screenTone],
  ['集中線', focusLines],
  ['ハーフトーン(下のレイヤーを使う)', halftone],
  ['setup を書かない形式', dotsBare],
];

const BRUSH_SAMPLES: [string, string][] = [
  ['筆圧で太さが変わる線', brushRibbon],
  ['ばらまき', brushScatter],
  ['毛筆', brushBristles],
  ['万華鏡(回転・鏡写し)', brushKaleidoscope],
  ['虹色', brushRainbow],
];

const DRAFT = 'draft';
const BRUSH = 'brush';
const brushMode = () => store.tool === 'p5brush';

/** 暗い配色のときだけ、暗い配色のエディタにする */
const themeSlot = new Compartment();
const editorTheme = () => (getTheme() === 'dark' ? oneDark : []);

export interface P5Dock {
  el: HTMLElement;
  /** エディタの中身を置き換える。エディタの取り消し(Ctrl+Z)で戻せる */
  setCode(code: string): void;
  /** Claude に添える、エディタの内容と前回のエラー */
  snapshot(): { layerName: string | null; brush: boolean; code: string; error: { message: string; line?: number } | null };
  /** 直近の実行のコンソールの出力(Claude のツールに渡す) */
  consoleLines(): string[];
}

/** Claude に渡すコンソールの行数の上限 */
const CONSOLE_KEEP = 200;

export function createP5Dock(commands: Commands, onChat?: () => void): P5Dock {
  const { p5 } = commands;
  /** エディタの取り消し履歴がレイヤーごとに残るように、状態を分けて持つ */
  const states = new Map<string, EditorState>();
  const errors = new Map<string, { error: RunError; code: string }>();
  let shownKey = DRAFT;
  let staleShown = false;

  const currentLayer = (): Layer | null => (!brushMode() && store.activeLayer?.p5 ? store.activeLayer : null);

  function createState(code: string): EditorState {
    return EditorState.create({
      doc: code,
      extensions: [
        Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => { void p5.runActive(); return true; } }])),
        basicSetup,
        javascript(),
        themeSlot.of(editorTheme()),
        lintGutter(),
        keymap.of([indentWithTab]),
        Prec.lowest(keymap.of([{ key: 'Escape', run: (v) => { v.contentDOM.blur(); return true; } }])),
        EditorView.contentAttributes.of({ 'aria-label': 'p5 のコード' }),
        EditorView.updateListener.of((u) => {
          if (!u.docChanged) return;
          const text = u.state.doc.toString();
          refreshParams(text);
          const layer = currentLayer();
          if (shownKey === BRUSH) {
            // 次の線で、変わったコードを読み込み直す
            prefs.p5BrushCode = text;
            savePrefs();
          } else if (layer && layer.id === shownKey) {
            layer.p5!.code = text;
            autoRun.disabled = !usesBelow(text);
            store.dirty = true;
            // 打つたびにレイヤー一覧を作り直さないように、印が変わるときだけ知らせる
            if (isStale(layer) !== staleShown) {
              staleShown = isStale(layer);
              store.emit('doc');
            }
          } else {
            store.draftCode = text;
          }
        }),
      ],
    });
  }

  const editorHost = h('div', { class: 'editor' });
  const editor = new EditorView({ state: createState(store.draftCode), parent: editorHost });
  // 配色を切り替えたら、表示中のエディタと、取っておいた他のレイヤーのエディタの状態に反映する
  onThemeChange(() => {
    const effects = themeSlot.reconfigure(editorTheme());
    for (const [key, state] of states) states.set(key, state.update({ effects }).state);
    editor.dispatch({ effects });
  });
  const output = h('div', { class: 'console', role: 'log', 'aria-label': 'コンソール' });

  // --- パラメーター(コードの「// @param」の注記から作るスライダーなど) ---
  const paramList = h('div', { class: 'list' });
  const draftNote = h('p', { class: 'note' }, '実行して p5 レイヤーにすると、動かすたびに描き直します');
  const paramsBox = h('div', { class: 'p5-params', role: 'group', 'aria-label': 'パラメーター', hidden: true }, paramList, draftNote);
  let shape = '';
  /** 作った部品と、値を表示し直す処理(並びは parseParams の順) */
  let paramViews: { row: HTMLElement; input: HTMLInputElement; show(p: Param): void }[] = [];

  function refreshParams(code = editor.state.doc.toString()) {
    const params = parseParams(code);
    const next = paramShape(params);
    // 動かしている最中に部品を作り直すとドラッグが切れるので、形が変わったときだけ作り直す
    if (next !== shape) {
      shape = next;
      paramViews = params.map((p, i) => paramView(p, i));
      paramList.replaceChildren(...paramViews.map((v) => v.row));
    }
    params.forEach((p, i) => paramViews[i].show(p));
    paramsBox.hidden = params.length === 0;
    draftNote.textContent = brushMode() ? '次に描く線から反映します' : '実行して p5 レイヤーにすると、動かすたびに描き直します';
    draftNote.hidden = !!currentLayer();
  }

  function paramView(p: Param, index: number) {
    const value = h('span', { class: 'value' });
    const input = h('input', {
      type: p.kind === 'number' ? 'range' : p.kind === 'color' ? 'color' : 'checkbox',
      'aria-label': p.label,
      'data-param': p.name,
    }) as HTMLInputElement;
    if (p.kind === 'number') Object.assign(input, { min: String(p.min), max: String(p.max), step: String(p.step) });
    const read = () => (p.kind === 'number' ? Number(input.value) : p.kind === 'color' ? input.value : input.checked);
    // 動かしている間は途中経過として描き直し、離したときに 1 回の取り消しで戻せる操作として記録する
    if (p.kind !== 'boolean') input.addEventListener('input', () => setParam(index, read(), false));
    input.addEventListener('change', () => setParam(index, read(), true));
    const row = h('label', { class: `param ${p.kind}` }, h('span', { class: 'name', title: p.name }, p.label), input, value);
    return {
      row,
      input,
      show(q: Param) {
        value.textContent = q.kind === 'number' ? formatParam(q, q.value) : q.kind === 'color' ? q.value : '';
        // 取り消しで値が戻ったときにも合わせる(動かしている最中は同じ値なので、ドラッグは切れない)
        if (q.kind === 'boolean') input.checked = q.value;
        else input.value = String(q.value);
      },
    };
  }

  /** スライダーで変えた値の実行。同時に 1 つだけ走らせ、終わったら最新の値でもう一度実行する */
  let tweak: { layer: Layer; baseline: P5Baseline } | null = null;
  let tweakPending: 'preview' | 'final' | null = null;
  let tweakRunning = false;

  function setParam(index: number, value: number | string | boolean, final: boolean) {
    const p = parseParams(editor.state.doc.toString())[index];
    if (!p) return;
    const layer = currentLayer();
    // 取り消しの戻り先には、書き換える前のコードを入れる
    if (layer && tweak?.layer !== layer) tweak = { layer, baseline: captureP5Baseline(layer) };
    const text = formatParam(p, value);
    if (text !== editor.state.doc.sliceString(p.from, p.to)) {
      editor.dispatch({ changes: { from: p.from, to: p.to, insert: text }, userEvent: 'input.param' });
    }
    // 下書きを実行すると新しいレイヤーが増えていくので、コードだけを変える
    if (!layer) return;
    tweakPending = final || tweakPending === 'final' ? 'final' : 'preview';
    void pumpTweak();
  }

  async function pumpTweak() {
    if (tweakRunning) return;
    tweakRunning = true;
    try {
      while (tweakPending && tweak) {
        const t = tweak;
        const final = tweakPending === 'final';
        tweakPending = null;
        if (!final) {
          await p5.run(t.layer, { keepSeed: true, record: false });
          continue;
        }
        await p5.run(t.layer, { keepSeed: true, baseline: t.baseline });
        // 記録した後にまた動かしていたら、今の状態を次の取り消しの戻り先にする
        if (tweak === t) tweak = tweakPending ? { layer: t.layer, baseline: captureP5Baseline(t.layer) } : null;
      }
    } finally {
      tweakRunning = false;
    }
  }

  function showMarks() {
    const found = errors.get(shownKey);
    const text = editor.state.doc;
    const diagnostics: Diagnostic[] = [];
    if (found && found.code === text.toString() && found.error.line) {
      const line = text.line(Math.min(text.lines, found.error.line));
      diagnostics.push({ from: line.from, to: line.to, severity: 'error', message: found.error.message });
    }
    editor.dispatch(setDiagnostics(editor.state, diagnostics));
  }

  function syncEditor() {
    const layer = currentLayer();
    const key = brushMode() ? BRUSH : layer?.id ?? DRAFT;
    const code = brushMode() ? prefs.p5BrushCode : layer?.p5!.code ?? store.draftCode;
    const switched = key !== shownKey;
    if (switched) {
      states.set(shownKey, editor.state);
      shownKey = key;
    }
    const cached = switched ? states.get(key) : editor.state;
    if (switched || editor.state.doc.toString() !== code) {
      editor.setState(cached && cached.doc.toString() === code ? cached : createState(code));
      showMarks();
    }
    staleShown = layer ? isStale(layer) : false;
  }

  const runButton = h('button', { type: 'button', class: 'primary run', title: '実行 (Ctrl+Enter)', onclick: () => void p5.runActive() },
    icon('play'), '実行');
  const runAllButton = h('button', {
    type: 'button', title: 'すべての p5 レイヤーを下から順に再実行', 'data-testid': 'run-all',
    onclick: () => void commands.runAllP5(),
  }, '全再実行');
  const stopButton = iconButton('stop', '実行を中止', () => p5.abort(store.activeNode.id));
  const seed = h('input', {
    type: 'number', class: 'seed', step: 1, 'aria-label': 'シード値',
    onchange: () => {
      const layer = currentLayer();
      if (!layer) return;
      layer.p5!.seed = Math.trunc(Number(seed.value) || 0);
      store.dirty = true;
      store.emit('doc');
    },
  });
  const dice = iconButton('dice', 'シード値を振り直して実行', () => {
    const layer = currentLayer();
    if (!layer) return;
    layer.p5!.seed = randomSeedValue();
    store.emit('doc');
    // 「毎回ランダム」が有効なら実行時に改めて振られる
    void p5.run(layer);
  });
  const randomize = h('input', {
    type: 'checkbox',
    onchange: () => {
      const layer = currentLayer();
      if (layer) layer.p5!.randomizeSeed = randomize.checked;
    },
  });
  const autoRun = h('input', {
    type: 'checkbox',
    onchange: () => {
      const layer = currentLayer();
      if (!layer) return;
      layer.p5!.autoRun = autoRun.checked;
      store.dirty = true;
      // 前回の実行から下の絵が変わっていれば、今の絵に合わせる
      if (autoRun.checked) requestAutoRerun();
    },
  });
  const autoRunLabel = h('label', {
    class: 'inline',
    title: 'コードで BELOW を使うとき、下のレイヤーを描き変えたら自動で描き直します(取り消しの履歴には残りません)。一度実行して成功したコードが対象です',
  }, autoRun, '下が変わったら再実行');
  const rasterize = h('button', { type: 'button', onclick: () => commands.rasterize() }, 'ラスタライズ');
  const samples = () => (brushMode() ? BRUSH_SAMPLES : SAMPLES);
  const sample = h('select', {
    'aria-label': 'サンプル',
    onchange: () => {
      const found = samples()[Number(sample.value)];
      sample.value = '';
      // エディタの取り消し(Ctrl+Z)で元のコードに戻せるように、編集として反映する
      if (found) editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: found[1] } });
    },
  });
  let samplesShown: [string, string][] | null = null;
  function fillSamples() {
    if (samplesShown === samples()) return;
    samplesShown = samples();
    sample.replaceChildren(h('option', { value: '' }, 'サンプル…'), ...samplesShown.map(([name], i) => h('option', { value: i }, name)));
  }
  const target = h('span', { class: 'p5-target' });
  const chatButton = onChat && h('button', { type: 'button', title: 'Claude チャットを開く/閉じる', onclick: onChat }, 'Claude');
  const collapse = iconButton('chevron', 'p5 パネルの折りたたみ', () => root.classList.toggle('collapsed'));

  const resizer = h('div', { class: 'resizer', title: 'ドラッグで高さを変える' });
  resizer.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    resizer.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const startH = root.getBoundingClientRect().height;
    const move = (m: PointerEvent) => {
      const height = Math.max(120, Math.min(window.innerHeight * 0.75, startH + startY - m.clientY));
      root.style.height = `${height}px`;
    };
    resizer.addEventListener('pointermove', move);
    resizer.addEventListener('lostpointercapture', () => resizer.removeEventListener('pointermove', move), { once: true });
  });

  const root = h('section', { class: 'p5-dock' },
    resizer,
    h('div', { class: 'p5-bar' },
      runButton, runAllButton, stopButton, target,
      h('label', { class: 'inline' }, 'シード', seed), dice,
      h('label', { class: 'inline' }, randomize, '実行ごとにランダム'),
      autoRunLabel,
      h('span', { class: 'version' }, `p5 ${P5_VERSION}`),
      sample, rasterize,
      h('span', { class: 'spacer' }),
      chatButton,
      collapse,
    ),
    h('div', { class: 'p5-body' }, editorHost, paramsBox, output),
  );

  let brushShown = brushMode();
  function render() {
    brushShown = brushMode();
    syncEditor();
    refreshParams();
    fillSamples();
    const layer = currentLayer();
    target.textContent = brushShown ? 'p5 ブラシ' : layer ? layer.name : '新しい p5 レイヤー';
    runButton.title = brushShown ? 'ブラシを読み込み直す (Ctrl+Enter)' : '実行 (Ctrl+Enter)';
    root.classList.toggle('brush', brushShown);
    for (const el of [seed, dice, randomize, rasterize]) el.disabled = !layer;
    if (document.activeElement !== seed) seed.value = layer ? String(layer.p5!.seed) : '';
    randomize.checked = layer?.p5!.randomizeSeed ?? false;
    autoRun.checked = layer?.p5!.autoRun ?? false;
    autoRun.disabled = !layer || !usesBelow(layer.p5!.code);
    const running = !!layer && p5.isRunning(layer.id);
    stopButton.disabled = !running;
    root.classList.toggle('running', running);
  }

  let recent: string[] = [];
  p5.events = {
    clear: () => {
      output.replaceChildren();
      recent = [];
    },
    log: (level, text) => {
      recent.push(level === 'log' ? text : `[${level}] ${text}`);
      if (recent.length > CONSOLE_KEEP) recent.shift();
      output.append(h('div', { class: `line ${level}` }, text));
      output.scrollTop = output.scrollHeight;
    },
    error: (layer, error, code) => {
      errors.set(layer.id, { error, code });
      if (layer.id === shownKey) showMarks();
    },
    clearError: (layer) => {
      errors.delete(layer.id);
      if (layer.id === shownKey) showMarks();
    },
    brushError: (error, code) => {
      errors.set(BRUSH, { error, code });
      if (shownKey === BRUSH) showMarks();
    },
    clearBrushError: () => {
      errors.delete(BRUSH);
      if (shownKey === BRUSH) showMarks();
    },
    running: () => store.emit('doc'),
  };

  store.on('doc', render);
  // ツールの通知は色を変えるたびにも届くので、p5 ブラシとの切り替えのときだけ作り直す
  store.on('tool', () => { if (brushMode() !== brushShown) render(); });
  render();

  function setCode(code: string) {
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: code } });
  }

  function snapshot() {
    const layer = currentLayer();
    const code = editor.state.doc.toString();
    const found = errors.get(shownKey);
    // 書き換えた後のコードには、前のエラーの行番号が合わないので添えない
    const error = found && found.code === code ? { message: found.error.message, line: found.error.line } : null;
    return { layerName: layer?.name ?? null, brush: brushMode(), code, error };
  }

  return { el: root, setCode, snapshot, consoleLines: () => [...recent] };
}
