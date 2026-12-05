/** キーボードショートカット(SPEC §9.2) */
import { addRasterLayer, redo, selectAll, setSelection, undo } from '../state/actions';
import { store } from '../state/store';
import type { Commands } from '../ui/commands';
import { setTool, stepBrushSize, swapColors } from '../ui/tool-props';
import { prefs } from '../state/prefs';
import { ACTIONS, bindingOf, resolveBindings } from './keymap';
import { keys } from './modifiers';

/** 文字を打ち込む場所にいる間は、ショートカットを効かせない */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest('.cm-editor')) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !['range', 'checkbox', 'color', 'button'].includes(target.type);
}

export function installShortcuts(commands: Commands) {
  const { view, pointer, p5 } = commands;

  /** 操作の ID ごとの処理 */
  const run: Record<string, () => void | false> = {
    'tool.pen': () => setTool('pen'),
    'tool.brush': () => setTool('brush'),
    'tool.eraser': () => setTool('eraser'),
    'tool.p5brush': () => setTool('p5brush'),
    'tool.fill': () => setTool('fill'),
    'tool.lasso': () => setTool('lasso'),
    'tool.eyedropper': () => setTool('eyedropper'),
    'tool.selectRect': () => setTool('selectRect'),
    'tool.selectLasso': () => setTool('selectLasso'),
    'tool.move': () => setTool('move'),
    'tool.hand': () => setTool('hand'),
    'color.swap': swapColors,
    'size.down': () => stepBrushSize(-1),
    'size.up': () => stepBrushSize(1),
    'edit.undo': undo,
    'edit.redo': redo,
    'edit.copy': () => (window.getSelection()?.toString() ? false : void commands.copyImage()),
    'edit.cut': () => void commands.cutSelection(),
    'edit.transform': () => commands.startTransform(),
    'layer.new': addRasterLayer,
    'layer.clear': () => commands.clearLayer(),
    'select.all': selectAll,
    'select.none': () => setSelection(null, '選択解除'),
  };

  window.addEventListener('keydown', (e) => {
    keys.shift = e.shiftKey;
    if (document.querySelector('dialog[open]')) return;
    const ctrl = e.ctrlKey || e.metaKey;

    if (ctrl && e.code === 'KeyS') {
      e.preventDefault();
      void commands.save(e.shiftKey);
      return;
    }
    if (ctrl && e.code === 'KeyO') {
      e.preventDefault();
      void commands.open();
      return;
    }
    if (ctrl && e.key === 'Enter') {
      // エディタ内の Ctrl+Enter はエディタ側で処理済み
      if (!e.defaultPrevented) {
        e.preventDefault();
        // 入力中のシード値などを確定させてから実行する
        (document.activeElement as HTMLElement | null)?.blur();
        void p5.runActive();
      }
      return;
    }
    if (isTyping(e.target)) return;

    // 自由変形の確定と取り消し
    if (commands.transforming && (e.key === 'Enter' || e.key === 'Escape')) {
      e.preventDefault();
      commands.finishTransform(e.key === 'Enter');
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      keys.space = true;
      view.el.classList.add('panning');
      return;
    }

    // 拡大縮小は固定。日本語配列では「+」が Shift+「;」になる
    if (ctrl) {
      if (['+', '=', ';'].includes(e.key)) return void (e.preventDefault(), view.zoomBy(1.25));
      if (e.key === '-') return void (e.preventDefault(), view.zoomBy(1 / 1.25));
      if (e.code === 'Digit0') return void (e.preventDefault(), e.altKey ? view.actualSize() : view.fit());
    }
    const binding = bindingOf(e);
    const id = binding ? resolveBindings(prefs.shortcuts).get(binding) : undefined;
    if (!id) return;
    if (ACTIONS.find((a) => a.id === id)?.editing && pointer.busy) return;
    // false を返す操作は、ブラウザの既定の動作に任せる(文字を選択している間のコピーなど)
    if (run[id]() !== false) e.preventDefault();
  });

  // 貼り付け。文字を打ち込む場所では奪わない
  window.addEventListener('paste', (e) => {
    if (document.querySelector('dialog[open]') || isTyping(e.target) || isTyping(document.activeElement)) return;
    const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
    if (!file) return;
    e.preventDefault();
    void commands.pasteImage(file);
  });

  const releaseSpace = () => {
    keys.space = false;
    view.el.classList.remove('panning');
  };
  window.addEventListener('keyup', (e) => {
    keys.shift = e.shiftKey;
    // Alt だけを押して離すと、ブラウザのメニューに移ってしまう
    if (e.key === 'Alt') e.preventDefault();
    if (e.code === 'Space') {
      // フォーカスのあるボタンが Space で押されないようにする
      if (!isTyping(e.target)) e.preventDefault();
      releaseSpace();
    }
  });
  window.addEventListener('blur', () => {
    releaseSpace();
    keys.shift = false;
  });
  // ブラウザ全体の拡大縮小を止める
  window.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
  window.addEventListener('beforeunload', (e) => {
    if (store.dirty) e.preventDefault();
  });
}
