// 権限ルールで「サーバー停止だけ」を許可するため、停止対象を dev サーバーのポートの待ち受けプロセスに限定する
import { execFileSync } from 'node:child_process';

const PORT = 5173;

function listeningPids() {
  if (process.platform === 'win32') {
    // -p tcp だと IPv4 だけになり、vite が待ち受ける [::1] を見落とすため、プロトコルを絞らない
    const out = execFileSync('netstat', ['-ano'], { encoding: 'utf8' });
    const pids = new Set();
    for (const line of out.split(/\r?\n/)) {
      const cols = line.trim().split(/\s+/);
      if (cols[0] === 'TCP' && cols[3] === 'LISTENING' && cols[1].endsWith(`:${PORT}`)) {
        pids.add(cols[4]);
      }
    }
    return [...pids];
  }
  try {
    return execFileSync('lsof', ['-ti', `tcp:${PORT}`, '-sTCP:LISTEN'], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
  } catch {
    // lsof は該当なしのとき終了コード 1 を返す
    return [];
  }
}

const pids = listeningPids();
if (pids.length === 0) {
  console.log(`ポート ${PORT} で待ち受けているサーバーはありません`);
  process.exit(0);
}

for (const pid of pids) {
  if (process.platform === 'win32') {
    execFileSync('taskkill', ['/PID', pid, '/F', '/T'], { stdio: 'inherit' });
  } else {
    process.kill(Number(pid), 'SIGTERM');
  }
  console.log(`サーバー (PID ${pid}) を停止しました`);
}
