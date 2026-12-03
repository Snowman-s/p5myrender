import * as actions from '../state/actions';
import { store } from '../state/store';
import type { Commands } from './commands';
import { helpDialog, newDocumentDialog, resizeDialog, settingsDialog } from './dialogs';
import { h } from './dom';
import { getTheme, setTheme } from './theme';

type Item = [label: string, shortcut: string, run: () => void] | null;

export function createMenubar(commands: Commands, toggleChat: () => void): HTMLElement {
  const { view } = commands;
  const menus: [string, Item[]][] = [
    ['ファイル', [
      ['新規作成…', '', () => newDocumentDialog(commands)],
      ['開く…', 'Ctrl+O', () => void commands.open()],
      ['PSD を開く…', '', () => void commands.openPsd()],
      ['保存', 'Ctrl+S', () => void commands.save()],
      ['名前を付けて保存…', 'Ctrl+Shift+S', () => void commands.save(true)],
      null,
      ['PNG 書き出し(用紙を含める)', '', () => void commands.exportPng(true)],
      ['PNG 書き出し(用紙を含めない)', '', () => void commands.exportPng(false)],
      ['PSD 書き出し', '', () => commands.exportPsd()],
    ]],
    ['編集', [
      ['取り消し', 'Ctrl+Z', actions.undo],
      ['やり直し', 'Ctrl+Y', actions.redo],
      null,
      ['合成画像をコピー(選択範囲があればその範囲)', 'Ctrl+C', () => void commands.copyImage()],
      ['選択範囲を切り取り', 'Ctrl+X', () => void commands.cutSelection()],
      ['自由変形(選択範囲、なければレイヤー全体)', 'Ctrl+T', () => commands.startTransform()],
      ['画像を貼り付け', 'Ctrl+V', () => void commands.pasteFromClipboard()],
      null,
      ['レイヤーの消去', 'Del', () => commands.clearLayer()],
      null,
      ['設定…', '', settingsDialog],
    ]],
    ['レイヤー', [
      ['新規ラスターレイヤー', 'Ctrl+Shift+N', actions.addRasterLayer],
      ['新規 p5 レイヤー', '', () => actions.addP5Layer()],
      ['新規フォルダー', '', actions.addFolder],
      ['フォルダーに入れる', '', actions.wrapInFolder],
      ['複製', '', actions.duplicateLayer],
      ['削除', '', () => commands.deleteLayer()],
      ['下のレイヤーに結合', '', () => commands.mergeDown()],
      ['p5 レイヤーをラスタライズ', '', () => commands.rasterize()],
      ['すべての p5 レイヤーを再実行', '', () => void commands.runAllP5()],
    ]],
    ['画像', [
      ['キャンバスサイズ変更…', '', () => resizeDialog(commands, 'canvas')],
      ['画像の拡大縮小…', '', () => resizeDialog(commands, 'scale')],
    ]],
    ['表示', [
      ['全体表示', 'Ctrl+0', () => view.fit()],
      ['100% 表示', 'Ctrl+Alt+0', () => view.actualSize()],
      ['拡大', 'Ctrl++', () => view.zoomBy(1.25)],
      ['縮小', 'Ctrl+-', () => view.zoomBy(1 / 1.25)],
      null,
      ['左に 15° 回転', '', () => view.rotateTo(store.view.rotation - Math.PI / 12)],
      ['右に 15° 回転', '', () => view.rotateTo(store.view.rotation + Math.PI / 12)],
      ['回転をリセット', '', () => view.rotateTo(0)],
      ['左右反転', '', () => view.flip()],
      null,
      ['配色を切り替え(暗い/明るい)', '', () => setTheme(getTheme() === 'dark' ? 'light' : 'dark')],
      null,
      ['Claude チャットを開く/閉じる', '', toggleChat],
    ]],
    ['ヘルプ', [['操作の一覧', '', helpDialog]]],
  ];

  const nav = h('nav', { class: 'menubar' });
  // 狭い画面では、ツールの設定とレイヤーのパネルを、ここから引き出す
  const drawer = (label: string, cls: string, other: string) => {
    const button = h('button', {
      type: 'button', 'aria-pressed': 'false', 'data-drawer': cls,
      onclick: () => {
        const open = document.body.classList.toggle(cls);
        document.body.classList.remove(other);
        syncDrawers();
        button.blur();
        return open;
      },
    }, label);
    return button;
  };
  const propsToggle = drawer('ツール設定', 'drawer-props-open', 'drawer-right-open');
  const rightToggle = drawer('レイヤー', 'drawer-right-open', 'drawer-props-open');
  function syncDrawers() {
    for (const b of [propsToggle, rightToggle]) {
      b.setAttribute('aria-pressed', String(document.body.classList.contains(b.dataset.drawer!)));
    }
  }
  // 引き出しの外を触ったら閉じる
  window.addEventListener('pointerdown', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('.tool-props, .right, .drawer-toggles')) return;
    document.body.classList.remove('drawer-props-open', 'drawer-right-open');
    syncDrawers();
  }, true);
  const closeAll = () => nav.querySelectorAll('details[open]').forEach((d) => d.removeAttribute('open'));
  for (const [title, items] of menus) {
    const list = h('div', { class: 'menu-list' }, ...items.map((item) => {
      if (!item) return h('hr', {});
      const [label, shortcut, run] = item;
      return h('button', { type: 'button', onclick: () => { closeAll(); run(); } },
        h('span', {}, label), h('kbd', {}, shortcut));
    }));
    const details = h('details', {}, h('summary', {}, title), list);
    // 開いているメニューは 1 つだけにする
    details.addEventListener('toggle', () => {
      if (details.open) nav.querySelectorAll('details[open]').forEach((d) => d !== details && d.removeAttribute('open'));
    });
    nav.append(details);
  }
  nav.append(h('div', { class: 'drawer-toggles' }, propsToggle, rightToggle));
  // 引き出しをメニューバーの下に置くために、高さを CSS に渡す
  new ResizeObserver(() => document.documentElement.style.setProperty('--menu-h', `${nav.offsetHeight}px`)).observe(nav);
  window.addEventListener('pointerdown', (e) => { if (!nav.contains(e.target as Node)) closeAll(); }, true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAll(); });
  return nav;
}

export function createStatusBar(commands: Commands): HTMLElement {
  const { view } = commands;
  const info = h('span', { 'data-testid': 'status' });
  const update = () => {
    const v = store.view;
    const deg = Math.round(((v.rotation * 180) / Math.PI) % 360);
    const editing = store.maskEditing && store.activeLayer?.mask ? '  /  マスク編集中' : '';
    info.textContent = `${store.doc.width} × ${store.doc.height} px  /  ${Math.round(v.zoom * 100)}%  /  ${deg}°${v.flip ? '  /  左右反転中' : ''}${editing}`;
  };
  store.on('view', update);
  store.on('doc', update);
  update();
  const button = (label: string, run: () => void) => h('button', { type: 'button', onclick: run }, label);
  return h('footer', { class: 'statusbar' }, info, h('span', { class: 'spacer' }),
    button('全体', () => view.fit()),
    button('100%', () => view.actualSize()),
    button('回転リセット', () => view.rotateTo(0)),
    button('左右反転', () => view.flip()),
  );
}
