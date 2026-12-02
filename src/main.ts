import * as project from './io/project';
import { PointerInput } from './input/pointer';
import { installShortcuts } from './input/shortcuts';
import { renderDocument } from './io/png';
import { P5Controller } from './p5runner/controller';
import { store } from './state/store';
import { CanvasView } from './ui/canvas-view';
import { Commands } from './ui/commands';
import { h } from './ui/dom';
import { createLayerPanel } from './ui/layer-panel';
import { createMenubar, createStatusBar } from './ui/menubar';
import { createP5Dock } from './ui/p5-dock';
import { createToolbar, createToolProps } from './ui/tool-props';
import './style.css';

const view = new CanvasView();
const pointer = new PointerInput(view);
const commands = new Commands(view, pointer, new P5Controller());

document.getElementById('app')!.append(
  createMenubar(commands),
  createToolbar(),
  createToolProps(),
  h('main', { class: 'center' }, view.el, createStatusBar(commands), createP5Dock(commands)),
  h('aside', { class: 'right' }, createLayerPanel(commands)),
);
installShortcuts(commands);

// E2E テストから状態と画素を確かめるための入り口(開発時のみ)
if (import.meta.env.DEV) {
  Object.assign(window, { __app: { store, commands, renderDocument, project } });
}
