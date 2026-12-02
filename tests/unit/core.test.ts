import { describe, expect, it } from 'vitest';
import { formatColor, hsvToRgb, parseColor, rgbToHsv } from '../../src/state/color';
import { StrokeSampler } from '../../src/engine/stroke';
import {
  docToScreen, fitView, flipAt, initialView, rotateAt, screenToDoc, zoomAt, type View,
} from '../../src/engine/view';
import { findSketchPosition, prepareSketch, toUserLine } from '../../src/p5runner/prepare';
import { History, type HistoryEntry } from '../../src/state/history';

const view: View = { panX: 130, panY: -40, zoom: 2.5, rotation: 0.7, flip: true };
const close = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

describe('表示の座標変換', () => {
  it('画面とドキュメントを往復できる', () => {
    const p = { x: 321, y: 123 };
    close(screenToDoc(view, docToScreen(view, p)), p);
  });

  it.each([
    ['拡大', (v: View) => zoomAt(v, { x: 200, y: 150 }, 7)],
    ['回転', (v: View) => rotateAt(v, { x: 200, y: 150 }, -1.2)],
    ['左右反転', (v: View) => flipAt(v, { x: 200, y: 150 })],
  ])('%sしても中心の下の点は動かない', (_name, op) => {
    const under = screenToDoc(view, { x: 200, y: 150 });
    close(docToScreen(op(view), under), { x: 200, y: 150 });
  });

  it('左右反転は画面上で鏡写しになる', () => {
    const c = { x: 200, y: 150 };
    const after = flipAt(view, c);
    const p = { x: 10, y: 20 };
    const before = docToScreen(view, p);
    close(docToScreen(after, p), { x: 2 * c.x - before.x, y: before.y });
  });

  it('拡大率は 1% 〜 3200% に収める', () => {
    expect(zoomAt(initialView(), { x: 0, y: 0 }, 1000).zoom).toBe(32);
    expect(zoomAt(initialView(), { x: 0, y: 0 }, 0).zoom).toBe(0.01);
  });

  it('全体表示は回転していても全体が収まる', () => {
    const v = fitView({ ...initialView(), rotation: Math.PI / 4 }, 1920, 1080, 800, 600);
    for (const p of [{ x: 0, y: 0 }, { x: 1920, y: 0 }, { x: 0, y: 1080 }, { x: 1920, y: 1080 }]) {
      const s = docToScreen(v, p);
      expect(s.x).toBeGreaterThanOrEqual(0);
      expect(s.x).toBeLessThanOrEqual(800);
      expect(s.y).toBeGreaterThanOrEqual(0);
      expect(s.y).toBeLessThanOrEqual(600);
    }
  });
});

describe('ストロークの間隔', () => {
  const settings = { size: 20, pressureSize: false, minSize: 0 };

  it('入力点の分け方によらず同じ位置にスタンプを置く', () => {
    const run = (xs: number[]) => {
      const s = new StrokeSampler(settings);
      return xs.flatMap((x) => s.add({ x, y: 0, pressure: 1 })).map((p) => Math.round(p.x * 1000) / 1000);
    };
    expect(run([0, 3, 4, 7.5, 20])).toEqual(run([0, 20]));
    expect(run([0, 20])).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20]);
  });

  it('筆圧からサイズを決め、点の間は補間する', () => {
    const s = new StrokeSampler({ size: 100, pressureSize: true, minSize: 0.2 });
    expect(s.add({ x: 0, y: 0, pressure: 0.5 })[0].size).toBeCloseTo(60);
    const sizes = s.add({ x: 200, y: 0, pressure: 1 }).map((p) => p.size);
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
    expect(sizes.at(-1)!).toBeGreaterThan(95);
  });
});

describe('取り消し履歴', () => {
  const entry = (bytes: number, log: string[] = [], name = 'e'): HistoryEntry => ({
    label: name, bytes, undo: () => log.push(`undo ${name}`), redo: () => log.push(`redo ${name}`),
  });

  it('T-HIS-1 バイト数の上限を超えず、古いものから捨てる', () => {
    const MB = 1024 * 1024;
    const h = new History(512 * MB, 1000);
    const log: string[] = [];
    for (let i = 0; i < 300; i++) {
      h.push(entry(8 * MB, log, String(i)));
      expect(h.totalBytes).toBeLessThanOrEqual(512 * MB);
    }
    expect(h.undoCount).toBe(64);
    while (h.undo());
    expect(log.at(-1)).toBe('undo 236');
  });

  it('回数の上限は 200', () => {
    const h = new History();
    for (let i = 0; i < 300; i++) h.push(entry(0));
    expect(h.undoCount).toBe(200);
  });

  it('新しい操作を積むと、やり直しを捨ててバイト数も戻る', () => {
    const h = new History(1000, 10);
    h.push(entry(100));
    h.push(entry(100));
    h.undo();
    h.push(entry(10));
    expect(h.redoCount).toBe(0);
    expect(h.totalBytes).toBe(110);
  });

  it('単独で上限を超える直前の操作は残す', () => {
    const h = new History(10, 10);
    h.push(entry(5));
    h.push(entry(100));
    expect(h.undoCount).toBe(1);
  });
});

describe('p5 のコードの前処理', () => {
  it('setup が無ければ包んで、行を 1 つずらす', () => {
    const r = prepareSketch('circle(1,1,1);');
    expect(r).toMatchObject({ ok: true, lineOffset: 1 });
  });

  it.each([
    'function setup() {}',
    'async function setup() {}',
    'setup = () => {};',
    'setup = async function () {};',
    'function draw() {}',
  ])('%s は包まない', (code) => {
    expect(prepareSketch(code)).toMatchObject({ ok: true, code, lineOffset: 0 });
  });

  it('const setup は案内する', () => {
    expect(prepareSketch('\nconst setup = () => {};')).toMatchObject({ ok: false, line: 2 });
  });

  it('BELOW を参照するときだけ必要とする', () => {
    expect(prepareSketch('image(BELOW,0,0)')).toMatchObject({ needsBelow: true });
    expect(prepareSketch('const BELOWISH = 1')).toMatchObject({ needsBelow: false });
  });

  it('行番号をユーザーのコード基準にする', () => {
    expect(findSketchPosition('Error\n at setup (sketch.js:6:3)')).toEqual({ line: 6, col: 3 });
    expect(toUserLine(6, 1, 'a\nb\nc\nd\ne\nf')).toBe(5);
    expect(toUserLine(4, 1, 'a\nb')).toBe(2);
    expect(toUserLine(undefined, 1, 'a')).toBeUndefined();
  });
});

describe('色の変換', () => {
  it('HSV と RGB が往復で一致する', () => {
    for (const rgb of [[255, 0, 0], [12, 200, 77], [0, 0, 0], [255, 255, 255], [128, 128, 128]] as const) {
      expect(hsvToRgb(rgbToHsv(...rgb))).toEqual([...rgb]);
    }
  });
  it('#rrggbbaa からアルファを取り出す', () => {
    expect(parseColor('#ff000080')).toEqual({ hex: '#ff0000', alpha: 128 / 255 });
    expect(parseColor('f00')).toEqual({ hex: '#ff0000', alpha: null });
    expect(parseColor('#12345')).toBeNull();
  });
  it('アルファが 1 のときは 6 桁で表す', () => {
    expect(formatColor('#ff0000', 1)).toBe('#ff0000');
    expect(formatColor('#ff0000', 128 / 255)).toBe('#ff000080');
  });
});
