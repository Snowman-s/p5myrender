/** ユーザーのコードをランナーに渡す前の判定と整形(DOM に依存しない) */

const HAS_SETUP = /\bfunction\s+setup\s*\(|\bsetup\s*=\s*(async\s*)?(function\b|\()/;
// draw だけのスケッチは setup で包むと draw が局所関数になり呼ばれないので、包まない
const HAS_DRAW = /\bfunction\s+draw\s*\(/;
const LEXICAL_ENTRY = /\b(let|const)\s+(setup|draw)\s*=/;
const USES_BELOW = /\bBELOW\b/;

export const usesBelow = (source: string) => USES_BELOW.test(source);

export type Prepared =
  | { ok: true; code: string; lineOffset: number; needsBelow: boolean }
  | { ok: false; message: string; line: number };

export function prepareSketch(source: string): Prepared {
  const lexical = LEXICAL_ENTRY.exec(source);
  if (lexical) {
    const [, keyword, name] = lexical;
    return {
      ok: false,
      message: `${keyword} ${name} = … は p5 から呼ばれません。function ${name}() で書いてください`,
      line: source.slice(0, lexical.index).split('\n').length,
    };
  }
  const needsBelow = USES_BELOW.test(source);
  if (HAS_SETUP.test(source) || HAS_DRAW.test(source)) {
    return { ok: true, code: source, lineOffset: 0, needsBelow };
  }
  return { ok: true, code: `async function setup() {\n${source}\n}`, lineOffset: 1, needsBelow };
}

/** 例外のスタックから、ユーザーのコード内の位置を取り出す */
export function findSketchPosition(stack: string | undefined): { line: number; col: number } | null {
  const m = stack ? /sketch\.js:(\d+):(\d+)/.exec(stack) : null;
  return m ? { line: Number(m[1]), col: Number(m[2]) } : null;
}

/** 前処理で足した行を除き、ユーザーが見ている行番号に直す */
export function toUserLine(line: number | undefined, lineOffset: number, source: string): number | undefined {
  if (line === undefined || line <= 0) return undefined;
  // 閉じ忘れなどは包んだ側の末尾で報告されるので、ユーザーのコードの範囲に収める
  const total = source.split('\n').length;
  return Math.min(total, Math.max(1, line - lineOffset));
}
