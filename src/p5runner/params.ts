/**
 * p5 のコードの「// @param」の注記を読み、スライダーなどで値を変えられるようにする(DOM に依存しない)。
 * 値はコードの文字列そのものを書き換えて持つ。保存・未実行の印・Claude に渡すコードが、そのまま今の値になるように
 *
 *   const pitch = 8;        // @param 2 40 1 網点の間隔
 *   let ink = '#e02060';    // @param インクの色
 *   const outline = true;   // @param 輪郭を描く
 *
 * 数値は「最小 最大 [刻み] [名前]」。範囲を省くと今の値から決める
 */

interface ParamBase {
  /** 変数名 */
  name: string;
  /** 画面に出す名前(注記に書いた名前。無ければ変数名) */
  label: string;
  /** コード中の値の位置(書き換える範囲) */
  from: number;
  to: number;
}

export type Param =
  | (ParamBase & { kind: 'number'; value: number; min: number; max: number; step: number })
  | (ParamBase & { kind: 'color'; value: string; quote: string })
  | (ParamBase & { kind: 'boolean'; value: boolean });

const NUMBER = String.raw`-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?`;
const DECLARATION = new RegExp(
  String.raw`^(\s*(?:let|const|var)\s+([A-Za-z_$][\w$]*)\s*=\s*)` +
  String.raw`(${NUMBER}|true|false|(['"])#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\4)` +
  String.raw`\s*;?\s*\/\/\s*@param\b(.*)$`,
);

export function parseParams(source: string): Param[] {
  const params: Param[] = [];
  let offset = 0;
  for (const line of source.split('\n')) {
    const m = DECLARATION.exec(line);
    if (m) {
      const [, head, name, literal, quote, rest] = m;
      const from = offset + head.length;
      const base = { name, from, to: from + literal.length };
      const words = rest.trim().split(/\s+/).filter(Boolean);
      if (literal === 'true' || literal === 'false') {
        params.push({ ...base, kind: 'boolean', value: literal === 'true', label: words.join(' ') || name });
      } else if (quote) {
        params.push({ ...base, kind: 'color', value: expandHex(literal.slice(1, -1)), quote, label: words.join(' ') || name });
      } else {
        params.push(numberParam(base, Number(literal), words));
      }
    }
    offset += line.length + 1;
  }
  return params;
}

function numberParam(base: Pick<ParamBase, 'name' | 'from' | 'to'>, value: number, words: string[]): Param {
  const numbers: number[] = [];
  while (numbers.length < 3 && words.length && Number.isFinite(Number(words[0]))) numbers.push(Number(words.shift()));
  let [min, max] = numbers.length >= 2 ? numbers : [Math.min(0, value * 2), Math.max(1, value * 2)];
  if (numbers.length === 1) [min, max] = [0, numbers[0]];
  if (min > max) [min, max] = [max, min];
  const step = numbers[2] > 0 ? numbers[2] : defaultStep(min, max, value);
  return { ...base, kind: 'number', value, min, max, step, label: words.join(' ') || base.name };
}

/** 端と今の値が整数なら 1 刻み、そうでなければ範囲の約 1/100 のきりのよい刻み */
function defaultStep(min: number, max: number, value: number): number {
  if ([min, max, value].every(Number.isInteger) && max - min >= 10) return 1;
  const span = max - min || 1;
  return 10 ** Math.floor(Math.log10(span / 100));
}

function expandHex(hex: string): string {
  const h = hex.toLowerCase();
  return h.length === 4 ? `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}` : h;
}

/** 刻みの桁で丸めた、コードに書く文字列 */
export function formatParam(param: Param, value: number | string | boolean): string {
  if (param.kind === 'boolean') return String(!!value);
  if (param.kind === 'color') return `${param.quote}${expandHex(String(value))}${param.quote}`;
  const digits = Math.max(0, Math.ceil(-Math.log10(param.step) - 1e-9));
  // toFixed の末尾の 0 や -0 を残さない
  return String(Number(Number(value).toFixed(Math.min(digits, 10))) + 0);
}

/** 画面の部品を作り直すかの判定に使う、値以外の形 */
export function paramShape(params: Param[]): string {
  return params.map((p) => (p.kind === 'number' ? `${p.name}:${p.label}:${p.min}:${p.max}:${p.step}` : `${p.name}:${p.kind}:${p.label}`)).join('\n');
}
