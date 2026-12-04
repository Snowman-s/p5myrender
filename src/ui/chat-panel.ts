/** Claude と話すパネル。claude -p をデスクトップ版の裏で呼び、返答のコードを p5 のエディタに入れられる */
import { buildPrompt, SYSTEM_PROMPT } from '../chat/prompt';
import { splitSegments, StreamParser, type ChatEvent } from '../chat/stream';
import type { ToolHandler } from '../chat/tools';
import { getTransport, onTransportChange } from '../chat/transport';
import { prefs, savePrefs } from '../state/prefs';
import { store } from '../state/store';
import type { Commands } from './commands';
import { h, iconButton } from './dom';
import type { P5Dock } from './p5-dock';
import { toast } from './toast';

export interface ChatPanel {
  el: HTMLElement;
  toggle(open?: boolean): void;
}

export function createChatPanel(commands: Commands, dock: P5Dock, tools: ToolHandler): ChatPanel {
  let sessionId: string | null = null;
  let busy: number | null = null;
  let nextId = 1;

  const log = h('div', { class: 'chat-log', role: 'log', 'aria-label': 'Claude との会話' });
  const notice = h('p', { class: 'chat-notice hint' });
  const input = h('textarea', {
    class: 'chat-input', rows: 3, 'aria-label': 'Claude へのメッセージ',
    placeholder: 'Enter で送信、Shift+Enter で改行',
  });
  const attach = h('input', { type: 'checkbox', checked: true });
  const allowWrite = h('input', {
    type: 'checkbox', checked: prefs.chatAllowWrite,
    onchange: () => { prefs.chatAllowWrite = allowWrite.checked; savePrefs(); },
  });
  const sendButton = h('button', { type: 'button', class: 'primary', onclick: () => void send() }, '送信');
  const abortButton = h('button', {
    type: 'button', hidden: true,
    onclick: () => { if (busy !== null) void getTransport()?.abort(busy); },
  }, '中止');
  const newButton = h('button', {
    type: 'button', title: '今までの会話を忘れて、新しく始める',
    onclick: () => {
      sessionId = null;
      log.replaceChildren();
      input.focus();
    },
  }, '新しい会話');

  input.addEventListener('keydown', (e) => {
    // 日本語の変換を確定する Enter では送らない
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    void send();
  });

  const root = h('aside', { class: 'chat-panel', 'aria-label': 'Claude チャット' },
    h('header', { class: 'chat-header' },
      h('strong', {}, 'Claude'), h('span', { class: 'spacer' }), newButton,
      iconButton('close', 'チャットを閉じる', () => toggle(false)),
    ),
    notice,
    log,
    h('footer', { class: 'chat-footer' },
      input,
      h('div', { class: 'chat-actions' },
        h('label', { class: 'inline', title: 'エディタのコード、ドキュメントの大きさ、前回のエラーを一緒に送る' }, attach, 'コードを添える'),
        h('label', { class: 'inline', title: 'レイヤーの整理や p5 レイヤーの作成・実行を Claude に任せる。オフのときは読むだけ' }, allowWrite, '操作を許可'),
        h('span', { class: 'spacer' }), abortButton, sendButton,
      ),
    ),
  );

  function renderControls() {
    const available = getTransport() !== null;
    notice.textContent = available ? '' : 'Claude チャットはデスクトップ版でのみ使えます(claude コマンドを呼ぶため)';
    notice.hidden = available;
    sendButton.disabled = !available || busy !== null;
    input.disabled = !available;
    abortButton.hidden = busy === null;
    root.classList.toggle('busy', busy !== null);
  }
  onTransportChange(renderControls);

  const scrollToEnd = () => (log.scrollTop = log.scrollHeight);

  function addMessage(cls: string, text: string) {
    log.append(h('div', { class: `msg ${cls}` }, text));
    scrollToEnd();
  }

  function codeBlock(code: string, ready: boolean): HTMLElement {
    const button = (label: string, run: () => void) => h('button', { type: 'button', disabled: !ready, onclick: run }, label);
    return h('div', { class: 'code-block' },
      h('div', { class: 'code-actions' },
        button('エディタに入れる', () => {
          dock.setCode(code);
          toast('エディタに入れました(エディタで Ctrl+Z で戻せます)');
        }),
        button('入れて実行', () => {
          dock.setCode(code);
          void commands.p5.runActive();
        }),
        button('コピー', () => {
          navigator.clipboard.writeText(code).then(() => toast('コピーしました'), () => toast('コピーできませんでした'));
        }),
      ),
      h('pre', {}, h('code', {}, code)),
    );
  }

  /** 返答の欄。本文と、ツールで見たこと・したことの記録を、届いた順に並べる。描き直しは 1 フレームに 1 回にまとめる */
  function addReply() {
    const el = h('div', { class: 'msg assistant' }, h('span', { class: 'hint' }, '考えています…'));
    log.append(el);
    scrollToEnd();
    const parts: { kind: 'text' | 'tool'; text: string }[] = [];
    let frame = 0;
    const draw = (done: boolean) => {
      const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 24;
      el.replaceChildren(...parts.flatMap((p) => p.kind === 'tool'
        ? [h('div', { class: 'tool-note' }, p.text)]
        : splitSegments(p.text).map((s) => s.kind === 'text' ? h('div', { class: 'text' }, s.text) : codeBlock(s.code, done || s.closed))));
      // 読み返しているときに、勝手に下へ動かさない
      if (atEnd) scrollToEnd();
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(false); });
    };
    return {
      append(t: string) {
        const last = parts.at(-1);
        if (last?.kind === 'text') last.text += t;
        else parts.push({ kind: 'text', text: t });
        schedule();
      },
      tool(t: string) {
        parts.push({ kind: 'tool', text: t });
        schedule();
      },
      /** 流れてきた本文が無ければ、結果の本文を使う */
      finish(fallback: string) {
        cancelAnimationFrame(frame);
        if (!parts.some((p) => p.kind === 'text' && p.text.trim()) && fallback) parts.push({ kind: 'text', text: fallback });
        if (parts.length) draw(true);
        else el.remove();
      },
    };
  }

  async function send() {
    const transport = getTransport();
    const message = input.value.trim();
    if (!transport || !message || busy !== null) return;
    input.value = '';
    addMessage('user', message);
    const context = attach.checked ? { docWidth: store.doc.width, docHeight: store.doc.height, ...dock.snapshot() } : null;
    const id = nextId++;
    busy = id;
    renderControls();
    const reply = addReply();
    tools.startReply();
    const stopNotes = tools.onActivity((t) => reply.tool(t));
    const parser = new StreamParser();
    // コールバックの中で書き換えるので、型が null に絞られないように入れ物に入れる
    const got: { result: Extract<ChatEvent, { kind: 'result' }> | null } = { result: null };
    try {
      const exit = await transport.send(
        { id, prompt: buildPrompt(message, context), systemPrompt: SYSTEM_PROMPT, sessionId, allowWrite: allowWrite.checked },
        (line) => {
          for (const ev of parser.parse(line)) {
            if (ev.kind === 'session') sessionId = ev.sessionId;
            else if (ev.kind === 'text') reply.append(ev.text);
            else got.result = ev;
          }
        },
      );
      const r = got.result;
      if (r?.sessionId) sessionId = r.sessionId;
      if (r?.ok) {
        reply.finish(r.text);
      } else {
        reply.finish('');
        if (r) addMessage('error', r.text);
        else if (exit.aborted) addMessage('note', '中止しました');
        else addMessage('error', exit.stderr.trim() || `claude が終了コード ${exit.code ?? '不明'} で終わりました`);
      }
    } catch (e) {
      reply.finish('');
      addMessage('error', e instanceof Error ? e.message : String(e));
    } finally {
      stopNotes();
      if (tools.wrote) addMessage('note', 'この返答での変更は、取り消し(Ctrl+Z)でまとめて戻せます');
      busy = null;
      renderControls();
    }
  }

  function toggle(open = !document.body.classList.contains('chat-open')) {
    document.body.classList.toggle('chat-open', open);
    prefs.chatOpen = open;
    savePrefs();
    if (open && !input.disabled) input.focus();
  }

  document.body.classList.toggle('chat-open', prefs.chatOpen);
  renderControls();
  return { el: root, toggle };
}
