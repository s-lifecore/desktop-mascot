// ターミナルで曲を選んでマスコットに歌わせるプレイヤー
//   ↑↓ で選ぶ / Enter で再生 / s で停止 / q で終了
// 先に `npm start` でマスコットを起動しておくこと
'use strict';

const http = require('http');
const readline = require('readline');

const PORT = 47800;

function request(method, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: pathname }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// 見た目用の色（ANSIエスケープ）
const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  cyan: '\x1b[96m',
  sel: '\x1b[30;106m',
  bold: '\x1b[1m',
};

let songs = [];
let index = 0;
let playing = null;
let message = '';

function stripExt(f) {
  return f.replace(/\.[^.]+$/, '');
}

function render() {
  const lines = [];
  lines.push(`${C.cyan}♪ mascot-player${C.reset}  ${C.dim}${songs.length} songs${C.reset}`);
  lines.push(C.dim + '─'.repeat(40) + C.reset);
  if (songs.length === 0) {
    lines.push('  songs フォルダに曲がありません');
  }
  // 選択中の曲が真ん中に来るように、最大10曲を表示
  const view = 10;
  const start = Math.max(0, Math.min(index - Math.floor(view / 2), songs.length - view));
  songs.slice(start, start + view).forEach((f, i) => {
    const n = start + i;
    const label = `${String(n + 1).padStart(3)}  ${stripExt(f)}`;
    lines.push(n === index ? `${C.sel}▶${label} ${C.reset}` : ` ${label}`);
  });
  lines.push(C.dim + '─'.repeat(40) + C.reset);
  lines.push(playing ? `${C.bold}▶ ${stripExt(playing)}${C.reset}` : `${C.dim}■ 停止中${C.reset}`);
  if (message) lines.push(message);
  lines.push(`${C.dim}[↑↓] select   [enter] play   [s] stop   [q] quit${C.reset}`);
  process.stdout.write('\x1b[2J\x1b[H' + lines.join('\n') + '\n');
}

async function main() {
  try {
    songs = (await request('GET', '/songs')) || [];
  } catch {
    console.log('マスコットに接続できません。先に別のターミナルで `npm start` を実行してください。');
    process.exit(1);
  }

  readline.emitKeypressEvents(process.stdin);
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  render();

  process.stdin.on('keypress', async (_str, key) => {
    if (!key) return;
    message = '';
    if (key.name === 'q' || (key.ctrl && key.name === 'c')) {
      process.stdout.write('\x1b[2J\x1b[H');
      process.exit(0);
    }
    if (key.name === 'up') index = Math.max(0, index - 1);
    if (key.name === 'down') index = Math.min(songs.length - 1, index + 1);
    if (key.name === 'return' && songs[index]) {
      try {
        const r = await request('POST', '/play?song=' + encodeURIComponent(songs[index]));
        playing = r && r.ok ? r.playing : null;
        if (!playing) message = '再生できませんでした';
      } catch {
        message = 'マスコットに接続できません';
      }
    }
    if (key.name === 's') {
      try {
        await request('POST', '/stop');
      } catch {}
      playing = null;
    }
    if (key.name === 'r') {
      songs = (await request('GET', '/songs').catch(() => songs)) || songs;
      index = Math.min(index, Math.max(0, songs.length - 1));
    }
    render();
  });
}

main();
