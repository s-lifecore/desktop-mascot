// キャッシュや一時ファイルが、使っているうちにたまっていかないようにする片付け係。
// このアプリは何日も起動しっぱなしにされることが多いので、起動したときと、1日1回片付ける。
//
// 片付けるもの
// - Chromium のキャッシュ（Cache・Code Cache・GPU のシェーダーなど）… 消しても次に必要なときに作り直されるだけ
// - クラッシュの記録（Crashpad）… 7日より古いもの
// - 自動アップデートのダウンロード置き場 … 今の版より新しくない（もう入れ終わった）インストーラー
// - 「自分のキャラ」のフォルダにある、どのキャラにも使われていないファイル（追加の途中で止まったときの残り）
// 片付けないもの
// - 設定（settings.json）、自分のキャラ（custom.json とその画像・モデル）、Cubism Core、曲（songs）
const fs = require('fs');
const path = require('path');

const DAY = 24 * 60 * 60 * 1000;
// これより大きくなったら、起動したときに丸ごと消す（GPU のキャッシュは消すと次の起動が少しだけ遅くなるので、毎回は消さない）
const GPU_CACHE_LIMIT = 30 * 1024 * 1024;
const GPU_CACHE_DIRS = ['GPUCache', 'GPUPersistentCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'ShaderCache', 'GrShaderCache'];
// 毎回消してよいもの（このアプリはネットのページを開かないので、持っていても役に立たない）
const ALWAYS_DIRS = ['Cache', 'Code Cache', 'Shared Dictionary', 'blob_storage', 'Dictionaries'];
const CRASH_KEEP_DAYS = 7;

function dirSize(dir) {
  let total = 0;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    try {
      total += e.isDirectory() ? dirSize(p) : fs.statSync(p).size;
    } catch {}
  }
  return total;
}

function removeQuietly(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true });
    return true;
  } catch {
    return false; // 使用中などで消せないときは、次の機会にまわす
  }
}

// 古いファイルだけを消す（フォルダの中を下までたどる）
function removeOlderThan(dir, ms) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  const limit = Date.now() - ms;
  for (const e of entries) {
    const p = path.join(dir, e.name);
    try {
      if (e.isDirectory()) removeOlderThan(p, ms);
      else if (fs.statSync(p).mtimeMs < limit) fs.unlinkSync(p);
    } catch {}
  }
}

// ---- 起動してすぐ（画面や GPU が動き出す前）に片付ける ----
// 二重起動のときは呼ばないこと（先に動いている方が使っているファイルを消してしまう）
function cleanAtStartup(userData) {
  for (const d of ALWAYS_DIRS) removeQuietly(path.join(userData, d));
  const gpuSize = GPU_CACHE_DIRS.reduce((n, d) => n + dirSize(path.join(userData, d)), 0);
  if (gpuSize > GPU_CACHE_LIMIT) for (const d of GPU_CACHE_DIRS) removeQuietly(path.join(userData, d));
  removeOlderThan(path.join(userData, 'Crashpad'), CRASH_KEEP_DAYS * DAY);
}

// ---- 動いているあいだの片付け（起動直後と、1日1回） ----
async function cleanSession(ses) {
  try {
    await ses.clearCache();
    await ses.clearCodeCaches({});
    await ses.clearStorageData({ storages: ['cachestorage', 'serviceworkers', 'shadercache'] });
  } catch {}
}

// ---- 自分のキャラのフォルダの、使われていないファイル ----
// custom.json に載っているファイル（Live2D はフォルダごと）以外を消す。
// 追加している最中のファイルを消さないように、10分以上前のものだけ
function cleanCustomDir(dir, customConfig) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const used = new Set(['custom.json']);
  for (const c of Object.values(customConfig || {})) {
    if (c && c.file) used.add(String(c.file).split('/')[0]);
  }
  const limit = Date.now() - 10 * 60 * 1000;
  const removed = [];
  for (const e of entries) {
    if (used.has(e.name)) continue;
    const p = path.join(dir, e.name);
    try {
      if (fs.statSync(p).mtimeMs > limit) continue;
    } catch {
      continue;
    }
    if (removeQuietly(p)) removed.push(e.name);
  }
  return removed;
}

// ---- 自動アップデートのダウンロード置き場 ----
// electron-updater は %LOCALAPPDATA%\<アプリ名>-updater\pending にインストーラーを置く。
// 入れ終わったあとも残ることがあるので、今の版より新しくないものは消す
function compareVersions(a, b) {
  const pa = String(a).split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}
function updaterCacheDir(resourcesPath) {
  // 置き場所の名前は、exe に入っている app-update.yml に書かれている
  try {
    const yml = fs.readFileSync(path.join(resourcesPath, 'app-update.yml'), 'utf8');
    const m = yml.match(/^updaterCacheDirName:\s*['"]?([^'"\r\n]+)/m);
    const base = process.env.LOCALAPPDATA;
    if (m && base) return path.join(base, m[1].trim());
  } catch {}
  return null;
}
function cleanUpdaterCache(resourcesPath, currentVersion) {
  const dir = updaterCacheDir(resourcesPath);
  if (!dir) return false;
  const pending = path.join(dir, 'pending');
  let version = null;
  try {
    const info = JSON.parse(fs.readFileSync(path.join(pending, 'update-info.json'), 'utf8'));
    const m = String(info.fileName || '').match(/(\d+\.\d+\.\d+)/);
    version = m && m[1];
  } catch {}
  // 版がわからないとき・今の版より新しくないときは、もう要らない
  if (!fs.existsSync(pending)) return false;
  if (version && compareVersions(version, currentVersion) > 0) return false;
  return removeQuietly(pending);
}

module.exports = { cleanAtStartup, cleanSession, cleanCustomDir, cleanUpdaterCache, compareVersions, dirSize, DAY };
