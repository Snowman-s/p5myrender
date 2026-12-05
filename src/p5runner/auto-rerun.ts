/**
 * BELOW を使う p5 レイヤーを、下の絵が変わったら自動で描き直す(「下が変わったら再実行」をオンにしたレイヤーだけ)。
 * 描き直した結果は履歴に記録しない。記録すると、線を取り消したときの描き直しでやり直しの履歴が消えるため
 */
import { isStale, type Layer } from '../state/layer';
import { store } from '../state/store';
import { leaves } from '../state/tree';
import { belowPixels, fingerprint, type P5Controller } from './controller';
import { usesBelow } from './prepare';

/** 線を続けて描いている間に何度も走らないように、操作が落ち着くのを待つ時間 */
const DELAY_MS = 300;

/** 書きかけのコードや失敗したコードを、線を描くたびに走らせないように対象から外す */
export function isAutoTarget(layer: Layer): boolean {
  const p5 = layer.p5;
  return !!p5?.autoRun && layer.visible && usesBelow(p5.code) && !isStale(layer) && p5.lastRun?.ok !== false;
}

let schedule = () => {};

/** 下の絵が前回の実行から変わっていれば描き直す(切り替えをオンにしたときなど) */
export const requestAutoRerun = () => schedule();

export function installAutoRerun(p5: P5Controller) {
  let timer = 0;
  let checking = false;
  let again = false;

  schedule = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => void check(), DELAY_MS);
  };
  // 描画・設定の変更・取り消し・やり直しは、どれも履歴の変化として届く
  store.on('history', schedule);

  async function check() {
    if (checking) {
      again = true;
      return;
    }
    checking = true;
    try {
      do {
        again = false;
        // 確定すれば履歴が変わり、改めて呼ばれる
        if (store.transforming) return;
        const doc = store.doc;
        // 下から順に見る。描き直した結果は履歴に残らないので、上のレイヤーへの影響はこの 1 周で拾う
        for (const layer of leaves(doc.layers)) {
          if (store.doc !== doc) break;
          if (!isAutoTarget(layer) || p5.isRunning(layer.id)) continue;
          const now = fingerprint(belowPixels(doc, layer));
          const seen = p5.belowSeen.get(layer);
          p5.belowSeen.set(layer, now);
          // 初めて見るレイヤー(開いたばかりのファイルなど)は、今の絵を基準にするだけにする
          if (seen === undefined || seen === now) continue;
          await p5.run(layer, { record: false, keepSeed: true });
        }
      } while (again);
    } finally {
      checking = false;
    }
  }
}
