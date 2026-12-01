import { h } from './dom';

let current: HTMLElement | null = null;
let timer = 0;

export function toast(message: string, ms = 3500) {
  current?.remove();
  clearTimeout(timer);
  current = h('div', { class: 'toast', role: 'status' }, message);
  document.body.append(current);
  timer = window.setTimeout(() => current?.remove(), ms);
}
