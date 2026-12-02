/** キーボードショートカット(SPEC §9.2) */
import { addRasterLayer, redo, selectAll, setSelection, undo } from '../state/actions';
import { store } from '../state/store';
import type { Commands } from '../ui/commands';
import { setTool, stepBrushSize, swapColors } from '../ui/tool-props';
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

    if (e.code === 'Space') {
      e.preventDefault();
      keys.space = true;
      view.el.classList.add('panning');
      return;
    }

    let handled = true;
    if (ctrl) {
      // 日本語配列では「+」が Shift+「;」になる
      if (['+', '=', ';'].includes(e.key)) view.zoomBy(1.25);
      else if (e.key === '-') view.zoomBy(1 / 1.25);
      else if (e.code === 'Digit0' && e.altKey) view.actualSize();
      else if (e.code === 'Digit0') view.fit();
      else if (pointer.busy) handled = false;
      else if (e.code === 'KeyZ') e.shiftKey ? redo() : undo();
      else if (e.code === 'KeyY') redo();
      else if (e.code === 'KeyN' && e.shiftKey) addRasterLayer();
      else if (e.code === 'KeyC' && !window.getSelection()?.toString()) void commands.copyImage();
      else if (e.code === 'KeyX') void commands.cutSelection();
      else if (e.code === 'KeyA') selectAll();
      else if (e.code === 'KeyD') setSelection(null, '選択解除');
      else handled = false;
    } else if (!e.altKey) {
      // IME が有効でも効くように、文字キーは物理キーで判定する
      if (e.code === 'KeyP') setTool('pen');
      else if (e.code === 'KeyB') setTool('brush');
      else if (e.code === 'KeyE') setTool('eraser');
      else if (e.code === 'KeyG') setTool('fill');
      else if (e.code === 'KeyJ') setTool('lasso');
      else if (e.code === 'KeyI') setTool('eyedropper');
      else if (e.code === 'KeyM') setTool('selectRect');
      else if (e.code === 'KeyL') setTool('selectLasso');
      else if (e.code === 'KeyX') swapColors();
      else if (e.code === 'KeyK') setTool('move');
      else if (e.code === 'KeyH') setTool('hand');
      else if (e.key === '[') stepBrushSize(-1);
      else if (e.key === ']') stepBrushSize(1);
      else if (e.key === 'Delete' && !pointer.busy) commands.clearLayer();
      else handled = false;
    } else {
      handled = false;
    }
    if (handled) e.preventDefault();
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
