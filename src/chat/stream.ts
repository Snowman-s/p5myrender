/** `claude -p --output-format stream-json --include-partial-messages` の 1 行を、画面で使う出来事に直す */

export type ChatEvent =
  | { kind: 'session'; sessionId: string }
  | { kind: 'text'; text: string }
  | { kind: 'result'; ok: boolean; text: string; sessionId: string | null };

export class StreamParser {
  private hadText = false;

  parse(line: string): ChatEvent[] {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return [];
    }
    if (!msg || typeof msg !== 'object') return [];
    if (msg.type === 'system' && msg.subtype === 'init' && typeof msg.session_id === 'string') {
      return [{ kind: 'session', sessionId: msg.session_id }];
    }
    if (msg.type === 'stream_event') {
      const ev = msg.event;
      // 1 回の返答が複数のメッセージに分かれたときに、文がくっつかないようにする
      if (ev?.type === 'message_start' && this.hadText) return [{ kind: 'text', text: '\n\n' }];
      // 考えている途中(thinking_delta)は出さず、本文だけを流す
      if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && typeof ev.delta.text === 'string') {
        this.hadText = true;
        return [{ kind: 'text', text: ev.delta.text }];
      }
      return [];
    }
    if (msg.type === 'result') {
      const ok = msg.subtype === 'success' && !msg.is_error;
      let text = typeof msg.result === 'string' ? msg.result : '';
      if (!ok && !text) text = Array.isArray(msg.errors) && msg.errors.length ? msg.errors.join('\n') : `失敗しました(${msg.subtype ?? '不明'})`;
      return [{ kind: 'result', ok, text, sessionId: typeof msg.session_id === 'string' ? msg.session_id : null }];
    }
    return [];
  }
}

export type Segment = { kind: 'text'; text: string } | { kind: 'code'; lang: string; code: string; closed: boolean };

/** 返答を、地の文とコードブロック(```)に分ける。書きかけで閉じていないブロックもコードとして扱う */
export function splitSegments(text: string): Segment[] {
  const out: Segment[] = [];
  const lines = text.split('\n');
  let buf: string[] = [];
  let fence: { mark: string; lang: string } | null = null;
  const flushText = () => {
    const t = buf.join('\n').replace(/^\n+|\n+$/g, '');
    if (t) out.push({ kind: 'text', text: t });
    buf = [];
  };
  for (const line of lines) {
    if (!fence) {
      const open = /^\s*(`{3,})\s*([\w+-]*)\s*$/.exec(line);
      if (open) {
        flushText();
        fence = { mark: open[1], lang: open[2] };
      } else {
        buf.push(line);
      }
    } else if (line.trim().startsWith(fence.mark) && line.trim().replace(/`/g, '') === '') {
      out.push({ kind: 'code', lang: fence.lang, code: buf.join('\n'), closed: true });
      buf = [];
      fence = null;
    } else {
      buf.push(line);
    }
  }
  if (fence) out.push({ kind: 'code', lang: fence.lang, code: buf.join('\n'), closed: false });
  else flushText();
  return out;
}
