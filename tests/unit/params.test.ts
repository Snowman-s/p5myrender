import { describe, expect, it } from 'vitest';
import { formatParam, paramShape, parseParams } from '../../src/p5runner/params';

const replace = (src: string, from: number, to: number, text: string) => src.slice(0, from) + text + src.slice(to);

describe('@param の読み取り', () => {
  it('数値・色・真偽値を、範囲と表示名とともに読む', () => {
    const src = [
      'function setup() {',
      '  const pitch = 8;      // @param 3 32 1 網点の間隔',
      "  let ink = '#e02060';  // @param インクの色",
      '  var outline = true // @param',
      '  const plain = 5;',
      '}',
    ].join('\n');
    const ps = parseParams(src);
    expect(ps.map((p) => [p.kind, p.name, p.label, p.value])).toEqual([
      ['number', 'pitch', '網点の間隔', 8],
      ['color', 'ink', 'インクの色', '#e02060'],
      ['boolean', 'outline', 'outline', true],
    ]);
    expect(ps[0]).toMatchObject({ min: 3, max: 32, step: 1 });
    for (const p of ps) expect(src.slice(p.from, p.to)).toBe(p.kind === 'color' ? "'#e02060'" : String(p.value));
  });

  it('範囲を省くと今の値から決め、小数なら細かい刻みにする', () => {
    const [a, b, c] = parseParams('const a = 45; // @param\nconst b = 0.3; // @param 0 1\nconst c = -2; // @param 10');
    expect(a).toMatchObject({ min: 0, max: 90, step: 1 });
    expect(b).toMatchObject({ min: 0, max: 1, step: 0.01 });
    expect(c).toMatchObject({ min: 0, max: 10 });
  });

  it('3 桁の色は 6 桁にし、書き換えでは引用符を保つ', () => {
    const src = 'const c = "#f0a"; // @param';
    const [p] = parseParams(src);
    expect(p.value).toBe('#ff00aa');
    expect(formatParam(p, '#123456')).toBe('"#123456"');
  });

  it('書き換えた値は刻みの桁で丸め、書き換えた後も同じ形で読める', () => {
    const src = 'function setup() {\n  const d = 0.5; // @param 0 1 0.01 濃さ\n  const n = 10; // @param 1 100\n}';
    const ps = parseParams(src);
    const text = formatParam(ps[0], 0.30000000000000004);
    expect(text).toBe('0.3');
    const next = replace(src, ps[0].from, ps[0].to, text);
    const again = parseParams(next);
    expect(again[0].value).toBe(0.3);
    expect(again[1].value).toBe(10);
    expect(paramShape(again)).toBe(paramShape(ps));
    expect(formatParam(ps[1], -0)).toBe('0');
  });

  it('注記の無い行、複数の宣言、式の値は対象にしない', () => {
    expect(parseParams('const a = 1, b = 2; // @param\nconst c = 1 + 2; // @param\nconst d = 1; // param')).toEqual([]);
  });
});
