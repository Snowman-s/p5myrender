/** Rust の MCP サーバーから届く依頼をツールの処理に渡し、結果を返す(デスクトップ版だけ) */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { ToolHandler } from './tools';

interface McpRequest {
  id: number;
  method: string;
  params: Record<string, unknown>;
  allowWrite: boolean;
}

export function installMcpBridge(handler: ToolHandler) {
  if (!isTauri()) return;
  void listen<McpRequest>('mcp-request', async ({ payload }) => {
    let reply: { result?: unknown; error?: string };
    try {
      reply = { result: await handler.handle(payload.method, payload.params, payload.allowWrite) };
    } catch (e) {
      reply = { error: e instanceof Error ? e.message : String(e) };
    }
    await invoke('mcp_reply', { id: payload.id, reply });
  });
}
