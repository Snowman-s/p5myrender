import { describe, expect, it } from 'vitest';
import { floodRegion, resizeRegion } from '../../src/engine/fill';
import { paintOperation } from '../../src/engine/pixel-entry';
import { Stabilizer, stabilizerWindow } from '../../src/engine/stabilizer';
import { StrokeSampler } from '../../src/engine/stroke';
import { makeSelection, rectPoints } from '../../src/state/selection';

/** 文字の並び(# が不透明な黒、. が透明)から画素列を作る */
function image(rows: string[]) {
  const h = rows.length;
  const w = rows[0].length;
  const data = new Uint8ClampedArray(w * h * 4);
  rows.forEach((row, y) => [...row].forEach((c, x) => { if (c === '#') data.set([0, 0, 0, 255], (y * w + x) * 4); }));
  return { data, w, h };
}

const count = (mask: Uint8Array) => mask.reduce((a, v) => a + v, 0);

describe('塗りつぶしの範囲', () => {
  const box = image([
    '.......',
    '.#####.',
    '.#...#.',
    '.#...#.',
    '.#####.',
    '.......',
  ]);

  it('線で閉じた内側だけを塗り、外には漏れない', () => {
    const r = floodRegion(box.data, box.w, box.h, 3, 2, 0);
    expect(count(r.mask)).toBe(6);
    expect(r.rect).toEqual({ x: 2, y: 2, w: 3, h: 2 });
  });

  it('外側からは線の外全体を塗る', () => {
    const r = floodRegion(box.data, box.w, box.h, 0, 0, 0);
    expect(count(r.mask)).toBe(7 * 6 - 14 - 6);
  });

  it('線に隙間があれば内側にも広がる', () => {
    const open = image([
      '.....',
      '.###.',
      '.#...',
      '.###.',
      '.....',
    ]);
    expect(count(floodRegion(open.data, open.w, open.h, 2, 2, 0).mask)).toBe(25 - 7);
  });

  it('色の誤差の範囲内なら同じ色として扱う', () => {
    const data = new Uint8ClampedArray(3 * 4);
    data.set([10, 10, 10, 255, 20, 20, 20, 255, 60, 60, 60, 255]);
    expect(count(floodRegion(data, 3, 1, 0, 0, 5).mask)).toBe(1);
    expect(count(floodRegion(data, 3, 1, 0, 0, 10).mask)).toBe(2);
    expect(count(floodRegion(data, 3, 1, 0, 0, 255).mask)).toBe(3);
  });

  it('1px 広げると、線との境目の隙間が無くなる', () => {
    const inside = floodRegion(box.data, box.w, box.h, 3, 2, 0);
    const grown = resizeRegion(inside, box.w, box.h, 1);
    // 内側 3×2 の周囲 1px(8 方向)が加わり、5×4 になる
    expect(count(grown.mask)).toBe(20);
    expect(grown.rect).toEqual({ x: 1, y: 1, w: 5, h: 4 });
  });

  it('広げる量は 8 方向で、ドキュメントの外には出ない', () => {
    const corner = image(['..', '..']);
    const r = floodRegion(corner.data, 2, 2, 0, 0, 0);
    expect(count(resizeRegion(r, 2, 2, 5).mask)).toBe(4);
  });

  it('縮めると、外周が 1px 減る', () => {
    const open = image(['.....', '.....', '.....', '.....', '.....']);
    const r = floodRegion(open.data, 5, 5, 2, 2, 0);
    // 全面が塗られている場合、ドキュメントの端も縮む
    expect(count(resizeRegion(r, 5, 5, -1).mask)).toBe(9);
    expect(count(resizeRegion(r, 5, 5, -2).mask)).toBe(1);
  });
});

describe('手ブレ補正', () => {
  it('強さ 0 なら入力をそのまま返す', () => {
    const s = new Stabilizer(0);
    expect(s.add({ x: 3, y: 4, pressure: 0.5 })).toEqual({ x: 3, y: 4, pressure: 0.5 });
    expect(s.finish()).toEqual([]);
  });

  it('直近 N 点の平均を返す', () => {
    expect(stabilizerWindow(8)).toBe(3);
    const s = new Stabilizer(8);
    s.add({ x: 0, y: 0, pressure: 1 });
    s.add({ x: 3, y: 0, pressure: 1 });
    expect(s.add({ x: 6, y: 0, pressure: 1 }).x).toBe(3);
    expect(s.add({ x: 9, y: 0, pressure: 1 }).x).toBe(6);
  });

  it('離したあとに最後の点を足して、線の端をペンの位置まで追いつかせる', () => {
    const s = new Stabilizer(8);
    for (const x of [0, 3, 6, 9]) s.add({ x, y: 0, pressure: 1 });
    const tail = s.finish();
    expect(tail).toHaveLength(3);
    expect(tail[tail.length - 1].x).toBe(9);
  });
});

describe('ブラシのスタンプ', () => {
  it('密度と筆圧で濃さが決まり、間隔は設定の倍率になる', () => {
    const s = new StrokeSampler({ size: 20, pressureSize: false, minSize: 0, density: 0.4, pressureOpacity: true, spacing: 0.25 });
    const stamps = [
      ...s.add({ x: 0, y: 0, pressure: 0.5 }),
      ...s.add({ x: 20, y: 0, pressure: 0.5 }),
    ];
    expect(stamps[0].alpha).toBeCloseTo(0.2);
    // 間隔は 20 × 0.25 = 5px
    expect(stamps.map((p) => Math.round(p.x))).toEqual([0, 5, 10, 15, 20]);
  });

  it('省略時は濃さ 1、間隔はサイズの 10%', () => {
    const s = new StrokeSampler({ size: 20, pressureSize: false, minSize: 0 });
    const stamps = [...s.add({ x: 0, y: 0, pressure: 0.3 }), ...s.add({ x: 4, y: 0, pressure: 0.3 })];
    expect(stamps.every((p) => p.alpha === 1)).toBe(true);
    expect(stamps).toHaveLength(3);
  });
});

describe('選択範囲と透明ロック', () => {
  it('面積の無い選択は作らない', () => {
    expect(makeSelection([{ x: 1, y: 1 }, { x: 5, y: 1 }])).toBeNull();
    expect(makeSelection(rectPoints({ x: 3, y: 3 }, { x: 3, y: 9 }))).toBeNull();
    expect(makeSelection(rectPoints({ x: 3, y: 3 }, { x: 9, y: 9 }))?.bounds).toEqual({ x0: 3, y0: 3, x1: 9, y1: 9 });
  });

  it('透明ロック中は既存の色の上にだけ重ね、消すことはできない', () => {
    expect(paintOperation(false, false)).toBe('source-over');
    expect(paintOperation(false, true)).toBe('source-atop');
    expect(paintOperation(true, false)).toBe('destination-out');
    expect(paintOperation(true, true)).toBeNull();
  });
});

describe('設定', () => {
  it('p5 の時間切れ秒数は範囲に収める', async () => {
    const { clampTimeout } = await import('../../src/state/prefs');
    expect(clampTimeout(0)).toBe(1);
    expect(clampTimeout(9999)).toBe(600);
    expect(clampTimeout(7.6)).toBe(8);
    expect(clampTimeout(Number.NaN)).toBe(15);
  });
});

describe('ショートカットの割り当て', async () => {
  const k = await import('../../src/input/keymap');
  const ev = (o: Partial<Record<string, unknown>>) => ({ code: '', key: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o }) as Parameters<typeof k.bindingOf>[0];

  it('文字は物理キー、記号は押したキーで表し、修飾キーだけと Alt は対象外', () => {
    expect(k.bindingOf(ev({ code: 'KeyP', key: 'p' }))).toBe('KeyP');
    expect(k.bindingOf(ev({ code: 'KeyP', key: 'ぷ' }))).toBe('KeyP');
    expect(k.bindingOf(ev({ code: 'KeyN', key: 'N', ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+KeyN');
    expect(k.bindingOf(ev({ code: 'BracketRight', key: ']' }))).toBe(']');
    expect(k.bindingOf(ev({ code: 'Delete', key: 'Delete' }))).toBe('Delete');
    expect(k.bindingOf(ev({ code: 'ControlLeft', key: 'Control', ctrlKey: true }))).toBeNull();
    expect(k.bindingOf(ev({ code: 'KeyP', key: 'p', altKey: true }))).toBeNull();
  });

  it('画面に出す表記は読みやすくする', () => {
    expect(k.formatBinding('Ctrl+Shift+KeyN')).toBe('Ctrl+Shift+N');
    expect(k.formatBinding('Digit5')).toBe('5');
    expect(k.formatBinding(' ')).toBe('Space');
  });

  it('既定の割り当ては重ならない', () => {
    expect(new Set(k.ACTIONS.map((a) => a.default)).size).toBe(k.ACTIONS.length);
    expect(k.ACTIONS.some((a) => k.isReserved(a.default))).toBe(false);
  });

  it('変更した割り当てが引け、元のキーは使えなくなる', () => {
    const o = k.withBinding({}, 'tool.pen', 'KeyQ');
    const map = k.resolveBindings(o);
    expect(map.get('KeyQ')).toBe('tool.pen');
    expect(map.has('KeyP')).toBe(false);
    // 既定に戻すと、指定そのものが消える
    expect(k.withBinding(o, 'tool.pen', 'KeyP')).toEqual({});
  });

  it('ほかの操作が使っているキーは重複として見つかる。自分の今のキーは重複ではない', () => {
    expect(k.findConflict({}, 'tool.pen', 'KeyB')?.id).toBe('tool.brush');
    expect(k.findConflict({}, 'tool.pen', 'KeyP')).toBeNull();
    expect(k.findConflict({ 'tool.brush': 'KeyQ' }, 'tool.pen', 'KeyB')).toBeNull();
  });

  it('やり直しの別名(Ctrl+Shift+Z)は、ほかの操作が使っていないときだけ効く', () => {
    expect(k.resolveBindings({}).get('Ctrl+Shift+KeyZ')).toBe('edit.redo');
    expect(k.resolveBindings({ 'tool.pen': 'Ctrl+Shift+KeyZ' }).get('Ctrl+Shift+KeyZ')).toBe('tool.pen');
  });
});

describe('自由変形の数式', async () => {
  const t = await import('../../src/engine/transform');
  const base = { cx: 100, cy: 50, sx: 1, sy: 1, rotation: 0 };
  const near = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    expect(a.x).toBeCloseTo(b.x, 6);
    expect(a.y).toBeCloseTo(b.y, 6);
  };

  it('変形なしなら、画像の四隅がそのまま位置になる', () => {
    expect(t.corners(base, 40, 20)).toEqual([{ x: 80, y: 40 }, { x: 120, y: 40 }, { x: 120, y: 60 }, { x: 80, y: 60 }]);
  });

  it('90 度回すと、右上の隅が中心の右下に来る', () => {
    // 中心からの差 (20, -10) が (10, 20) になる
    near(t.corners({ ...base, rotation: Math.PI / 2 }, 40, 20)[1], { x: 110, y: 70 });
  });

  it('隅のハンドルを引くと、反対側の隅は動かない', () => {
    const next = t.scaleByHandle(base, 40, 20, 2, { x: 160, y: 80 }, false);
    near(t.corners(next, 40, 20)[0], { x: 80, y: 40 });
    near(t.corners(next, 40, 20)[2], { x: 160, y: 80 });
    expect([next.sx, next.sy]).toEqual([2, 2]);
  });

  it('辺のハンドルは、その向きにだけ伸び縮みする', () => {
    const next = t.scaleByHandle(base, 40, 20, 5, { x: 160, y: 55 }, false);
    expect([next.sx, next.sy]).toEqual([2, 1]);
    near(t.corners(next, 40, 20)[0], { x: 80, y: 40 });
  });

  it('Shift で比率を保つ', () => {
    const next = t.scaleByHandle(base, 40, 20, 2, { x: 160, y: 62 }, true);
    expect(next.sx).toBeCloseTo(next.sy, 6);
  });

  it('回転していても、画像の向きに沿って拡大縮小し、反対側の隅は動かない', () => {
    const rot = { ...base, rotation: Math.PI / 6 };
    const anchor = t.corners(rot, 40, 20)[0];
    // 反対側の隅から、画像の向きに沿って (2 × 40, 3 × 20) 進んだ点
    const cos = Math.cos(rot.rotation);
    const sin = Math.sin(rot.rotation);
    const target = { x: anchor.x + 80 * cos - 60 * sin, y: anchor.y + 80 * sin + 60 * cos };
    const next = t.scaleByHandle(rot, 40, 20, 2, target, false);
    expect(next.sx).toBeCloseTo(2, 6);
    expect(next.sy).toBeCloseTo(3, 6);
    near(t.corners(next, 40, 20)[0], anchor);
  });

  it('ハンドル、枠の内側、外側で操作が決まる', () => {
    expect(t.hitTest(base, 40, 20, { x: 120, y: 60 }, 3)).toEqual({ type: 'scale', handle: 2 });
    expect(t.hitTest(base, 40, 20, { x: 100, y: 50 }, 3)).toEqual({ type: 'move' });
    expect(t.hitTest(base, 40, 20, { x: 200, y: 50 }, 3)).toEqual({ type: 'rotate' });
  });

  it('回転は中心まわりで、Shift で 15 度刻みになる', () => {
    const r = t.rotateBy(base, { x: 200, y: 50 }, { x: 100, y: 150 }, false);
    expect(r.rotation).toBeCloseTo(Math.PI / 2, 6);
    const snapped = t.rotateBy(base, { x: 200, y: 50 }, { x: 200, y: 62 }, true);
    expect(snapped.rotation / (Math.PI / 12)).toBeCloseTo(Math.round(snapped.rotation / (Math.PI / 12)), 6);
  });
});
