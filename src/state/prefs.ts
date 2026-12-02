/** アプリ全体の設定(ドキュメントには含めない)。localStorage に覚える */

const KEY = 'p5paint.prefs';

export interface Prefs {
  /** p5 の実行が終わるまで待つ秒数。過ぎると時間切れにする */
  p5TimeoutSec: number;
}

export const TIMEOUT_RANGE = { min: 1, max: 600 };
const DEFAULTS: Prefs = { p5TimeoutSec: 15 };

export const clampTimeout = (v: number) =>
  Number.isFinite(v) ? Math.min(TIMEOUT_RANGE.max, Math.max(TIMEOUT_RANGE.min, Math.round(v))) : DEFAULTS.p5TimeoutSec;

function load(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { p5TimeoutSec: clampTimeout(Number(raw.p5TimeoutSec ?? DEFAULTS.p5TimeoutSec)) };
  } catch {
    return { ...DEFAULTS };
  }
}

export const prefs: Prefs = load();

export function savePrefs() {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // 保存できない環境でも、今回の起動の間は有効にする
  }
}
