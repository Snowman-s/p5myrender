/** ランナー iframe の srcdoc を組み立てる */
import { WRAPPER_SOURCE } from './wrapper-source';

const BOOT_SCRIPT = `
(() => {
  // 画面の拡大率で結果が再標本化されないように、常に等倍として扱わせる
  Object.defineProperty(window, 'devicePixelRatio', { get: () => 1, configurable: true });
  // p5 は起動のたびに翻訳を取りに行き、失敗すると CDN に接続するので、空の翻訳を返して通信を止める
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, init) =>
    input === './' + navigator.language + '.json'
      ? Promise.resolve(new Response('{}'))
      : nativeFetch(input, init);
  let RUN = null;
  let failed = false;
  let loadingSketch = false;
  const send = (m) => parent.postMessage(Object.assign({ runId: RUN }, m), '*');
  const fmt = (a) => a.map((v) => {
    if (typeof v === 'string') return v;
    if (v instanceof Error) return v.stack || String(v);
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol') return String(v);
    try { return JSON.stringify(v); } catch { return String(v); }
  }).join(' ');
  for (const lv of ['log', 'info', 'warn', 'error']) {
    const orig = console[lv].bind(console);
    console[lv] = (...a) => { send({ type: 'log', level: lv, text: fmt(a) }); orig(...a); };
  }
  addEventListener('error', (e) => {
    failed = true;
    // 挿入したスクリプトの構文エラーは about:srcdoc と報告されるが、行はその中身が基準なので出所を印付ける
    const file = loadingSketch ? 'sketch.js' : e.filename;
    send({ type: 'error', message: e.message, line: e.lineno, col: e.colno, file, stack: e.error && e.error.stack });
  });
  addEventListener('unhandledrejection', (e) => {
    send({ type: 'error', message: String((e.reason && e.reason.message) || e.reason), stack: e.reason && e.reason.stack });
  });
  addEventListener('message', (e) => {
    if (e.source !== parent || !e.data || e.data.type !== 'init') return;
    const d = e.data;
    RUN = d.runId;
    window.__P5PAINT__ = d;
    const add = (text) => {
      const s = document.createElement('script');
      s.textContent = text;
      document.body.appendChild(s);
    };
    loadingSketch = true;
    add(d.code + '\\n//# sourceURL=sketch.js');
    loadingSketch = false;
    // ユーザーのコードが読み込めなかった場合は、空の絵を結果にしないように止める
    if (failed) return;
    add(__WRAPPER__);
    const s = document.createElement('script');
    s.src = d.p5Url;
    s.onerror = () => send({ type: 'error', message: 'p5.js を読み込めませんでした: ' + d.p5Url });
    document.body.appendChild(s);
  });
  send({ type: 'ready' });
})();
`;

/** wrapper を替えると、同じ起動の手順で p5 ブラシの iframe にもなる */
export function buildBootHtml(wrapperSource = WRAPPER_SOURCE): string {
  // 文字列内の </script> で HTML が途切れないようにする
  const wrapper = JSON.stringify(wrapperSource).replace(/</g, '\\u003c');
  const script = BOOT_SCRIPT.replace('__WRAPPER__', () => wrapper);
  return `<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;overflow:hidden;background:transparent}</style></head><body>
<script>${script}</script></body></html>`;
}
