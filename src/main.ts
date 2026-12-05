import { installMcpBridge } from './chat/mcp-bridge';
import { createToolHandler } from './chat/tools';
import * as chatTransport from './chat/transport';
import { Autosave, loadAutosave } from './io/autosave';
import * as project from './io/project';
import { PointerInput } from './input/pointer';
import { installFileDrop } from './input/file-drop';
import { installShortcuts } from './input/shortcuts';
import { renderDocument } from './io/png';
import { installAutoRerun } from './p5runner/auto-rerun';
import { P5Controller } from './p5runner/controller';
import * as actions from './state/actions';
import { prefs } from './state/prefs';
import { store } from './state/store';
import { CanvasView } from './ui/canvas-view';
import { createChatPanel, type ChatPanel } from './ui/chat-panel';
import { Commands } from './ui/commands';
import { h } from './ui/dom';
import { createLayerPanel } from './ui/layer-panel';
import { createMenubar, createStatusBar } from './ui/menubar';
import { createP5Dock } from './ui/p5-dock';
import { toast } from './ui/toast';
import { createToolbar, createToolProps } from './ui/tool-props';
import { initTheme } from './ui/theme';
import './style.css';

initTheme();
const view = new CanvasView();
const pointer = new PointerInput(view);
const commands = new Commands(view, pointer, new P5Controller());

// パネルとドックは互いを呼ぶので、ドックのボタンからは後で作るパネルを参照する
let chat: ChatPanel;
const toggleChat = () => chat.toggle();
const dock = createP5Dock(commands, toggleChat);
const tools = createToolHandler({ consoleLines: dock.consoleLines, commands });
installMcpBridge(tools);
chat = createChatPanel(commands, dock, tools);

document.getElementById('app')!.append(
  createMenubar(commands, toggleChat),
  createToolbar(),
  createToolProps(),
  h('main', { class: 'center' }, view.el, createStatusBar(commands), dock.el),
  h('aside', { class: 'right' }, createLayerPanel(commands)),
  chat.el,
);
installShortcuts(commands);
installAutoRerun(commands.p5);
installFileDrop(commands);

const restored = (() => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
})();
const autosave = new Autosave((message) => toast(message, 10000));
// 前回の続きを復元してから、変更の監視を始める(復元前の空のドキュメントで上書きしないため)
void (async () => {
  try {
    const last = await loadAutosave();
    if (last) {
      actions.openDocument(last.doc);
      store.file = last.fileName ? { name: last.fileName } : null;
      commands.view.fit();
      // ファイルには保存されていない可能性があるので、閉じる前の警告は出す
      store.dirty = true;
      toast('前回の続きを復元しました');
    }
  } catch (e) {
    toast(`前回の自動保存を復元できませんでした: ${e instanceof Error ? e.message : e}`, 8000);
  }
  autosave.start();
  restored.resolve();
})();

// E2E テストから状態と画素を確かめるための入り口(開発時のみ)
if (import.meta.env.DEV) {
  Object.assign(window, { __app: { store, commands, actions, renderDocument, project, autosave, restored: restored.promise, chatTransport, tools, prefs } });
}
