/** claude -p を呼ぶ手段。デスクトップ版だけで使え、テストでは差し替える */
import { Channel, invoke, isTauri } from '@tauri-apps/api/core';

export interface ChatRequest {
  id: number;
  prompt: string;
  systemPrompt: string;
  sessionId: string | null;
  /** Claude にアプリの操作(書き込みのツール)を許可するか */
  allowWrite: boolean;
}

export interface ChatExit {
  code: number | null;
  stderr: string;
  aborted: boolean;
}

export interface ChatTransport {
  /** 出力の各行を onLine に渡し、claude が終わったら解決する。起動できなければ失敗する */
  send(req: ChatRequest, onLine: (line: string) => void): Promise<ChatExit>;
  abort(id: number): Promise<void>;
}

type Message = { kind: 'line'; line: string } | ({ kind: 'exit' } & ChatExit);

const tauriTransport: ChatTransport = {
  send(req, onLine) {
    return new Promise((resolve, reject) => {
      const channel = new Channel<Message>();
      channel.onmessage = (m) => (m.kind === 'line' ? onLine(m.line) : resolve(m));
      invoke('claude_send', { ...req, onEvent: channel }).catch((e) => reject(new Error(String(e))));
    });
  },
  abort: (id) => invoke('claude_abort', { id }),
};

let current: ChatTransport | null = isTauri() ? tauriTransport : null;
const listeners = new Set<() => void>();

export const getTransport = () => current;

export function setTransport(t: ChatTransport | null) {
  current = t;
  for (const f of listeners) f();
}

export function onTransportChange(f: () => void) {
  listeners.add(f);
}
