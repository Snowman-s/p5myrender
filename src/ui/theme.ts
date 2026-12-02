/** 配色(暗い/明るい)。選んだ配色は localStorage に覚える */
export type Theme = 'dark' | 'light';

const KEY = 'p5paint.theme';
const listeners = new Set<() => void>();

export function getTheme(): Theme {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

export function setTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // 保存できない環境でも、今回の起動の間は切り替えられる
  }
  listeners.forEach((fn) => fn());
}

export function onThemeChange(fn: () => void) {
  listeners.add(fn);
}

/** 起動時に、前回の配色を戻す(最初の描画の前に呼ぶ) */
export function initTheme() {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    // 読めなければ既定(暗い配色)
  }
  document.documentElement.dataset.theme = saved === 'light' ? 'light' : 'dark';
}
