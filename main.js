// デスクトップマスコット：メインプロセス
// 透明・枠なし・最前面のウィンドウを作り、メニューや外部からの再生指示を受け付ける
const {
  app,
  BrowserWindow,
  screen,
  ipcMain,
  Menu,
  dialog,
  shell,
  session,
  desktopCapturer,
  protocol,
  net,
  Tray,
  powerMonitor,
} = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');
const i18n = require('./i18n');
const housekeeping = require('./housekeeping');

// ---- キャッシュをためない ----
// このアプリはネットのページを開かないので、ブラウザのキャッシュはほとんど要らない。
// 置き場所の大きさを小さく決めておき、GPU のシェーダーも保存しない（毎回作り直すが、絵が少ないので一瞬で終わる）
app.commandLine.appendSwitch('disk-cache-size', String(1024 * 1024));
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

// 外部から再生指示を送ったときに、クリックなしですぐ音を鳴らせるようにする
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const WIN_W = 300;
const WIN_H = 500;
const CONTROL_PORT = 47800; // プレイヤー（player.js）などから操作するためのポート
const AUDIO_EXT = ['mp3', 'wav', 'ogg', 'm4a', 'flac'];
const CHAR_DIR = path.join(__dirname, 'characters');
// 曲を置くフォルダ：開発中はこのフォルダの songs、exe として入れたときは「%APPDATA%\DesktopMascot\songs」
// （ドキュメントは OneDrive と同期されることが多いので使わない。フォルダは必要になったときだけ作る）
const SONG_DIR = app.isPackaged
  ? path.join(app.getPath('userData'), 'songs')
  : path.join(__dirname, 'songs');
// アプリに同梱した曲（テスト用のハミング）。exe 版ではコピーせず、ここから直接読む
const BUNDLED_SONGS = path.join(__dirname, 'songs');
// 0.4.1 までの置き場所（起動時に中身を SONG_DIR へ移して片付ける）
const LEGACY_SONG_DIR = path.join(app.getPath('documents'), 'DesktopMascot', 'songs');
// PowerShell は exe の中（app.asar）のファイルを読めないので、外に出しておいた方を使う
const NOWPLAYING_PS1 = path.join(__dirname, 'nowplaying.ps1').replace('app.asar', 'app.asar.unpacked');
const FULLSCREEN_PS1 = path.join(__dirname, 'fullscreen.ps1').replace('app.asar', 'app.asar.unpacked');

let win = null;

// 自分で追加したモデル（mascot://custom/…）と Live2D の Cubism Core（mascot://core/…）を
// 画面側から読めるようにする、アプリ専用の場所
protocol.registerSchemesAsPrivileged([
  { scheme: 'mascot', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);
const coreDir = () => path.join(app.getPath('userData'), 'live2d');
const CORE_FILE = 'live2dcubismcore.min.js';
function registerMascotProtocol() {
  protocol.handle('mascot', (req) => {
    const u = new URL(req.url);
    const base = u.host === 'custom' ? customDir() : u.host === 'core' ? coreDir() : null;
    if (!base) return new Response('not found', { status: 404 });
    const full = path.normalize(path.join(base, decodeURIComponent(u.pathname)));
    // 決めた場所の外のファイルは読ませない
    if (!full.startsWith(path.normalize(base + path.sep))) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(full).toString());
  });
}

// ---- 設定（選んだキャラを次回も使う） ----
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
  } catch {
    return {};
  }
}
function saveSettings(s) {
  try {
    fs.writeFileSync(settingsPath(), JSON.stringify(s, null, 2));
  } catch (e) {
    console.error('設定を保存できません:', e.message);
  }
}
let settings = {};

// ---- キャラクター ----
// 選び方：ふだんは日替わりで自動。メニューで選び直すとその日だけその子になり、
// 「この子に固定する」をオンにすると、日付が変わってもその子のまま。
// 自分で追加したキャラは、書き込める場所（ユーザーデータ\custom）に保存する
const customDir = () => path.join(app.getPath('userData'), 'custom');
const customJson = () => path.join(customDir(), 'custom.json');
function loadCustom() {
  try {
    return JSON.parse(fs.readFileSync(customJson(), 'utf8'));
  } catch {
    return {};
  }
}
function saveCustom(c) {
  fs.mkdirSync(customDir(), { recursive: true });
  fs.writeFileSync(customJson(), JSON.stringify(c, null, 1));
}

function loadCharacters() {
  const builtIn = JSON.parse(fs.readFileSync(path.join(CHAR_DIR, 'characters.json'), 'utf8'));
  const custom = {};
  for (const [k, v] of Object.entries(loadCustom())) custom[k] = { ...v, kind: 'custom', group: '自分のキャラ', custom: true };
  // 自分のキャラをメニューの先頭に出す
  return { ...custom, ...builtIn };
}
function characterImagePath(c) {
  return c.custom ? path.join(customDir(), c.file) : path.join(CHAR_DIR, c.file);
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 日付から決まる「今日の子」（同じ日なら何度起動しても同じ子）
function dailyPick(names, date) {
  let h = 2166136261;
  for (const ch of date) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return names[(h >>> 0) % names.length];
}

function currentCharacter() {
  const names = Object.keys(loadCharacters());
  if (settings.mode === 'fixed' && names.includes(settings.fixed)) return settings.fixed;
  const o = settings.override;
  if (o && o.date === today() && names.includes(o.name)) return o.name;
  return dailyPick(names, today());
}

let shownCharacter = null;
function applyCharacter() {
  const name = currentCharacter();
  if (name !== shownCharacter && winAlive()) {
    shownCharacter = name;
    win.webContents.send('set-character', name);
  }
  notifyPicker();
}

// メニューやプレイヤーから選んだとき
function chooseCharacter(name) {
  if (settings.mode === 'fixed') settings.fixed = name;
  else settings.override = { date: today(), name };
  saveSettings(settings);
  applyCharacter();
}

function setFixed(on) {
  if (on) {
    settings.mode = 'fixed';
    settings.fixed = currentCharacter();
  } else {
    settings.mode = 'daily';
    settings.override = { date: today(), name: settings.fixed || currentCharacter() };
  }
  saveSettings(settings);
  applyCharacter();
}

function backToDaily() {
  settings.mode = 'daily';
  settings.override = null;
  saveSettings(settings);
  applyCharacter();
}

function randomCharacter() {
  const names = Object.keys(loadCharacters()).filter((n) => n !== currentCharacter());
  chooseCharacter(names[Math.floor(Math.random() * names.length)]);
}

ipcMain.handle('get-characters', () => {
  return { config: loadCharacters(), current: currentCharacter(), ...zoomInfo(), base: winSize() };
});
// 画像は使うときに1枚ずつ渡す（人数が多いので、起動時に全部は読まない）
ipcMain.handle('get-character-image', (_e, name) => {
  const c = loadCharacters()[name];
  try {
    return c ? fs.readFileSync(characterImagePath(c)) : null;
  } catch {
    return null;
  }
});

// ---- 自分のキャラを追加・直す ----
let setupWin = null;
function openSetup(job) {
  if (setupWin) setupWin.close();
  setupWin = new BrowserWindow({
    width: 640,
    height: 800,
    title: tr('setup.windowTitle'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'setup-preload.js'), spellcheck: false },
  });
  setupWin.loadFile(path.join(__dirname, 'setup.html'));
  setupWin.webContents.once('did-finish-load', () => setupWin.webContents.send('setup-load', job));
  setupWin.on('closed', () => (setupWin = null));
}

async function addCustomCharacter() {
  const r = await dialog.showOpenDialog({
    title: tr('dialog.pickImage'),
    properties: ['openFile'],
    filters: [{ name: tr('dialog.imageFilter'), extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
  });
  if (r.canceled || !r.filePaths[0]) return;
  const p = r.filePaths[0];
  openSetup({ key: null, label: path.basename(p, path.extname(p)), bytes: fs.readFileSync(p) });
}

function editCustomCharacter(name) {
  const c = loadCustom()[name];
  if (!c) return;
  openSetup({ key: name, label: c.label, cfg: c, bytes: fs.readFileSync(path.join(customDir(), c.file)) });
}

async function removeCustomCharacter(name) {
  const all = loadCustom();
  const c = all[name];
  if (!c) return;
  const r = await dialog.showMessageBox({
    type: 'question',
    buttons: [tr('dialog.removeOk'), tr('dialog.cancel')],
    defaultId: 1,
    cancelId: 1,
    message: tr('dialog.removeQ', { name: c.label }),
    detail: tr('dialog.removeDetail'),
  });
  if (r.response !== 0) return;
  try {
    if (c.type === 'live2d') fs.rmSync(path.join(customDir(), c.file.split('/')[0]), { recursive: true, force: true });
    else fs.unlinkSync(path.join(customDir(), c.file));
  } catch {}
  delete all[name];
  saveCustom(all);
  if (currentCharacter() === name || shownCharacter === name) backToDaily();
}

ipcMain.on('setup-save', (_e, { key, png, cfg }) => {
  const all = loadCustom();
  const name = key || `custom_${Date.now()}`;
  const file = `${name}.png`;
  fs.mkdirSync(customDir(), { recursive: true });
  fs.writeFileSync(path.join(customDir(), file), Buffer.from(png));
  all[name] = { ...cfg, file };
  saveCustom(all);
  if (setupWin) setupWin.close();
  // 追加・直したキャラをすぐに出す
  shownCharacter = null;
  chooseCharacter(name);
});
// ---- 3Dモデル（VRM）を追加 ----
async function addVrmModel() {
  const r = await dialog.showOpenDialog({
    title: tr('dialog.pickVrm'),
    properties: ['openFile'],
    filters: [{ name: 'VRM', extensions: ['vrm'] }],
  });
  if (r.canceled || !r.filePaths[0]) return;
  const src = r.filePaths[0];
  const name = `vrm_${Date.now()}`;
  const file = `${name}.vrm`;
  fs.mkdirSync(customDir(), { recursive: true });
  fs.copyFileSync(src, path.join(customDir(), file));
  const all = loadCustom();
  all[name] = { label: path.basename(src, path.extname(src)), type: 'vrm', file };
  saveCustom(all);
  shownCharacter = null;
  chooseCharacter(name);
}

// ---- 2Dモデル（Live2D）を追加 ----
// Live2D を動かすには、Live2D 社の「Cubism Core」が必要。公開アプリには同梱できないので、
// 使う人に公式サイトから入手してもらい、初回だけ取り込む。
const CUBISM_URL = 'https://www.live2d.com/sdk/download/web/';
async function ensureCubismCore() {
  if (fs.existsSync(path.join(coreDir(), CORE_FILE))) return true;
  for (;;) {
    const r = await dialog.showMessageBox({
      type: 'info',
      buttons: [tr('dialog.coreChoose'), tr('dialog.coreSite'), tr('dialog.cancel')],
      defaultId: 0,
      cancelId: 2,
      message: tr('dialog.coreTitle'),
      detail: tr('dialog.coreMessage'),
    });
    if (r.response === 1) {
      shell.openExternal(CUBISM_URL);
      continue;
    }
    if (r.response !== 0) return false;
    const f = await dialog.showOpenDialog({
      title: tr('dialog.pickCore'),
      properties: ['openFile'],
      filters: [{ name: 'Cubism Core', extensions: ['js'] }],
    });
    if (f.canceled || !f.filePaths[0]) continue;
    const text = fs.readFileSync(f.filePaths[0], 'utf8');
    if (!/Live2DCubismCore/.test(text)) {
      await dialog.showMessageBox({ type: 'warning', message: tr('dialog.notCore'), detail: tr('dialog.notCoreDetail') });
      continue;
    }
    fs.mkdirSync(coreDir(), { recursive: true });
    fs.copyFileSync(f.filePaths[0], path.join(coreDir(), CORE_FILE));
    return true;
  }
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

async function addLive2dModel() {
  if (!(await ensureCubismCore())) return;
  const r = await dialog.showOpenDialog({
    title: tr('dialog.pickModel3'),
    properties: ['openFile'],
    filters: [{ name: tr('dialog.live2dFilter'), extensions: ['json'] }],
  });
  if (r.canceled || !r.filePaths[0]) return;
  const json = r.filePaths[0];
  if (!/\.model3\.json$/i.test(json)) {
    await dialog.showMessageBox({
      type: 'warning',
      message: tr('dialog.notModel3'),
      detail: tr('dialog.notModel3Detail'),
    });
    return;
  }
  const srcDir = path.dirname(json);
  const name = `l2d_${Date.now()}`;
  // モデルのフォルダごと（テクスチャ・モーションなど）コピーする
  copyDir(srcDir, path.join(customDir(), name));
  const all = loadCustom();
  all[name] = { label: path.basename(json).replace(/\.model3\.json$/i, ''), type: 'live2d', file: `${name}/${path.basename(json)}` };
  saveCustom(all);
  shownCharacter = null;
  chooseCharacter(name);
}

function customMenu() {
  const cur = currentCharacter();
  const isCustom = !!loadCustom()[cur];
  return [
    { label: tr('custom.addImage'), click: addCustomCharacter },
    { label: tr('custom.addVrm'), click: addVrmModel },
    { label: tr('custom.addLive2d'), click: addLive2dModel },
    { type: 'separator' },
    { label: tr('custom.edit'), enabled: isCustom && !loadCustom()[cur].type, click: () => editCustomCharacter(cur) },
    { label: tr('custom.remove'), enabled: isCustom, click: () => removeCustomCharacter(cur) },
    { label: tr('custom.note'), enabled: false },
  ];
}

ipcMain.on('setup-cancel', () => {
  if (setupWin) setupWin.close();
});
ipcMain.on('character-shown', (_e, name) => {
  shownCharacter = name;
});

// キャラの種類。characters.json の "kind" に書く。メニューにはこの順で並ぶ（キャラがいない種類は出さない）
const CHARACTER_KINDS = [
  { id: 'custom', label: '自分のキャラ', unit: '人' },
  { id: 'girl', label: '女の子', unit: '人' },
  { id: 'boy', label: '男の子', unit: '人' },
  { id: 'animal', label: 'どうぶつ', unit: '匹' },
  { id: 'other', label: 'そのほか', unit: '人' },
];
// ---- 画像の一覧からキャラを選ぶ画面 ----
// クリックするとすぐその子に替わる。画面は開いたままなので、続けて見比べられる
let pickerWin = null;
function openPicker() {
  if (pickerWin) {
    pickerWin.show();
    pickerWin.focus();
    return;
  }
  pickerWin = new BrowserWindow({
    width: 780,
    height: 640,
    minWidth: 420,
    minHeight: 360,
    title: tr('picker.windowTitle'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'picker-preload.js'), spellcheck: false },
  });
  pickerWin.loadFile(path.join(__dirname, 'picker.html'));
  pickerWin.on('closed', () => (pickerWin = null));
}
function pickerData() {
  const config = loadCharacters();
  const t = i18n.makeT(currentLang());
  const kinds = [];
  for (const [id, groups] of groupCharacters(config)) {
    if (!groups.size) continue;
    const info = kindInfo(id);
    kinds.push({
      id,
      label: t(`kind.${id}`) === `kind.${id}` ? info.label : t(`kind.${id}`),
      unit: t(info.unit === '匹' ? 'unit.animal' : 'unit.person'),
      groups: [...groups].map(([g, names]) => ({
        label: t.char(g),
        items: names.map((name) => {
          const c = config[name];
          // 組み込みの子は画面と同じフォルダから、自分のキャラは mascot:// で読む。モデルは絵がないので文字で出す
          const img = c.type ? null : c.custom ? `mascot://custom/${encodeURI(c.file)}` : `characters/${encodeURI(c.file)}`;
          // 組み込みの子の名前は訳す（自分のキャラは付けた名前のまま）
          return { name, label: c.custom ? c.label || name : t.char(c.label || name), img, type: c.type || 'image', swayOnly: !c.type && !c.eyes };
        }),
      })),
    });
  }
  return { kinds, current: currentCharacter(), fixed: settings.mode === 'fixed' };
}
ipcMain.handle('picker-data', () => pickerData());
ipcMain.on('picker-choose', (_e, name) => {
  if (loadCharacters()[name]) chooseCharacter(name);
});
ipcMain.on('picker-random', () => randomCharacter());
ipcMain.on('picker-fixed', (_e, on) => {
  setFixed(!!on);
  notifyPicker();
});
// 今の子が替わったら、一覧の印も付け直す（メニューや日替わりで替わったときも）
function notifyPicker() {
  if (pickerWin && !pickerWin.isDestroyed()) {
    pickerWin.webContents.send('picker-current', { current: currentCharacter(), fixed: settings.mode === 'fixed' });
  }
}

// キャラを「種類 → グループ → キャラ名の一覧」に分ける（メニューと画像一覧で共通）
function groupCharacters(config) {
  const kinds = new Map(CHARACTER_KINDS.map((k) => [k.id, new Map()]));
  for (const [name, c] of Object.entries(config)) {
    const kind = kinds.has(c.kind) ? c.kind : 'other';
    const groups = kinds.get(kind);
    const g = c.group || 'そのほか';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(name);
  }
  return kinds;
}
function kindInfo(id) {
  return CHARACTER_KINDS.find((k) => k.id === id) || { id, label: id, unit: '人' };
}
function typeSuffix(c) {
  return c.type === 'vrm' ? tr('char.3d') : c.type === 'live2d' ? tr('char.live2d') : c.eyes ? '' : tr('char.swayOnly');
}
// 種類の名前と数え方（「女の子（57人）」など）は、選んでいる言語で出す
function kindLabel(id) {
  const k = `kind.${id}`;
  const v = tr(k);
  return v === k ? kindInfo(id).label : v;
}
function kindUnit(id) {
  return tr(kindInfo(id).unit === '匹' ? 'unit.animal' : 'unit.person');
}
function countLabel(label, n, id) {
  return tr('picker.count', { label, n, unit: kindUnit(id) });
}
// 組み込みの子の名前は訳す（自分のキャラは付けた名前のまま）
function charLabel(name, c) {
  if (!c) return name;
  return c.custom ? c.label || name : i18n.makeT(currentLang()).char(c.label || name);
}
function kindMenus(kinds) {
  const menus = [];
  for (const [id, groups] of kinds) {
    if (!groups.size) continue;
    const total = [...groups.values()].reduce((n, items) => n + items.length, 0);
    const tc = i18n.makeT(currentLang()).char;
    const submenu =
      groups.size === 1
        ? [...groups.values()][0]
        : [...groups].map(([g, items]) => ({ label: countLabel(tc(g), items.length, id), submenu: items }));
    menus.push({ label: countLabel(kindLabel(id), total, id), submenu });
  }
  return menus;
}
function characterMenu() {
  const config = loadCharacters();
  const cur = currentCharacter();
  const fixed = settings.mode === 'fixed';
  // 一覧は「種類（女の子・男の子・どうぶつ…）→ グループ → キャラ」の順にたどる。
  // 種類が1つのグループしか持たないとき（自分のキャラ・どうぶつ）は、グループの段をはさまない
  const kinds = new Map();
  for (const [id, groups] of groupCharacters(config)) {
    const g2 = new Map();
    for (const [g, names] of groups) {
      g2.set(
        g,
        names.map((name) => ({
          label: charLabel(name, config[name]) + typeSuffix(config[name]),
          type: 'radio',
          checked: cur === name,
          click: () => chooseCharacter(name),
        }))
      );
    }
    kinds.set(id, g2);
  }
  return [
    { label: tr(fixed ? 'char.fixed' : 'char.today', { name: charLabel(cur, config[cur]) }), enabled: false },
    { label: tr('char.random'), click: randomCharacter },
    { label: tr('char.pickImage'), click: openPicker },
    { label: tr('char.pickName'), submenu: kindMenus(kinds) },
    { type: 'separator' },
    { label: tr('char.fix'), type: 'checkbox', checked: fixed, click: (item) => setFixed(item.checked) },
    { label: tr('char.daily'), enabled: fixed || !!(settings.override && settings.override.date === today()), click: backToDaily },
  ];
}

// ---- 曲 ----
// songs フォルダの「曲名.mp3」が再生用。
// 「曲名.vocal.wav」のように歌だけの音源を置くと、口パクはそちらに合わせる（再生はされない）。
function isVocal(f) {
  return /\.vocal\.[^.]+$/i.test(f);
}
function songFilesIn(dir) {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => AUDIO_EXT.includes(path.extname(f).slice(1).toLowerCase()) && !isVocal(f));
  } catch {
    return [];
  }
}
// 自分で入れた曲と同梱の曲をまとめた一覧（同じ名前なら自分で入れた方を使う）
function listSongs() {
  const names = new Set(songFilesIn(SONG_DIR));
  if (BUNDLED_SONGS !== SONG_DIR) for (const f of songFilesIn(BUNDLED_SONGS)) names.add(f);
  return [...names].sort((a, b) => a.localeCompare(b, 'ja'));
}
function songPath(name) {
  const own = path.join(SONG_DIR, name);
  return fs.existsSync(own) ? own : path.join(BUNDLED_SONGS, name);
}
function openSongDir() {
  fs.mkdirSync(SONG_DIR, { recursive: true });
  shell.openPath(SONG_DIR);
}
// 0.4.1 まではドキュメントに曲フォルダを作っていたので、中身を新しい場所へ移して片付ける。
// 同梱曲のコピー（中身が同じもの）は消すだけ。移し先に同じ名前があるものは動かさない。
function migrateLegacySongs() {
  if (!app.isPackaged || !fs.existsSync(LEGACY_SONG_DIR)) return;
  try {
    for (const f of fs.readdirSync(LEGACY_SONG_DIR)) {
      const from = path.join(LEGACY_SONG_DIR, f);
      if (!fs.statSync(from).isFile()) continue;
      const bundled = path.join(BUNDLED_SONGS, f);
      if (
        fs.existsSync(bundled) &&
        fs.statSync(bundled).size === fs.statSync(from).size &&
        fs.readFileSync(bundled).equals(fs.readFileSync(from))
      ) {
        fs.unlinkSync(from);
        continue;
      }
      const to = path.join(SONG_DIR, f);
      if (fs.existsSync(to)) continue;
      fs.mkdirSync(SONG_DIR, { recursive: true });
      try {
        fs.renameSync(from, to);
      } catch {
        fs.copyFileSync(from, to);
        fs.unlinkSync(from);
      }
    }
    // 空になったフォルダだけ消す（ほかのファイルが残っていれば触らない）
    for (const dir of [LEGACY_SONG_DIR, path.dirname(LEGACY_SONG_DIR)]) {
      if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    }
  } catch (e) {
    console.warn('古い曲フォルダの片付けに失敗:', e.message);
  }
}
function findVocal(songPath) {
  const dir = path.dirname(songPath);
  const base = path.basename(songPath, path.extname(songPath));
  for (const ext of AUDIO_EXT) {
    const p = path.join(dir, `${base}.vocal.${ext}`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}
function playFile(songPath) {
  try {
    const vocalPath = findVocal(songPath);
    win.webContents.send('play', {
      name: path.basename(songPath, path.extname(songPath)),
      data: fs.readFileSync(songPath),
      vocal: vocalPath ? fs.readFileSync(vocalPath) : null,
    });
    return true;
  } catch (e) {
    console.error('読み込み失敗:', songPath, e.message);
    return false;
  }
}

// ---- ウィンドウ ----
// 大きさは自由に変えられる：キャラの上でマウスホイール、または右クリック →「大きさ」
// いちばん大きいのは、この機能を入れたときに使っていた大きさ（それより大きくはしない）
const OLD_SIZES = { tiny: 0.22, small: 0.3, normal: 0.45, large: 0.6, huge: 1.0 };
const MIN_SCALE = 0.15; // これより小さいと顔が見分けられない
function maxScale() {
  return settings.maxScale || 0.3;
}
function currentScale() {
  return clamp(settings.scale || maxScale(), MIN_SCALE, maxScale());
}
function clamp(v, a, b) {
  return Math.max(a, Math.min(b, v));
}
// ウィンドウはいつも「いちばん大きい」サイズのまま。中の絵だけを縮めて描く。
// （ウィンドウの大きさを毎回変えるとカクつくので、絵の倍率をなめらかに変える）
function winSize() {
  const k = maxScale();
  return { w: Math.round(WIN_W * k), h: Math.round(WIN_H * k) };
}
function zoomInfo() {
  return { zoom: currentScale() / maxScale(), minZoom: MIN_SCALE / maxScale() };
}
let saveTimer = null;
function saveScale(k) {
  settings.scale = Math.round(clamp(k, MIN_SCALE, maxScale()) * 1000) / 1000;
  // ホイールで回し続けたときに毎回書き込まないよう、少し待ってから保存する
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveSettings(settings), 500);
}
// メニューから変えたとき：保存して、画面側になめらかに変えてもらう
function setScale(k) {
  saveScale(k);
  if (winAlive()) win.webContents.send('set-zoom', zoomInfo());
}
// ホイールで変えたとき：画面側はもう変わっているので、保存だけ
ipcMain.on('zoom-changed', (_e, zoom) => saveScale(zoom * maxScale()));
function sizeMenu() {
  const pct = Math.round((currentScale() / maxScale()) * 100);
  return [
    { label: tr('size.now', { pct }), enabled: false },
    { label: tr('size.bigger'), enabled: pct < 100, click: () => setScale(currentScale() * 1.15) },
    { label: tr('size.smaller'), enabled: currentScale() > MIN_SCALE + 0.001, click: () => setScale(currentScale() / 1.15) },
    { type: 'separator' },
    { label: tr('size.max'), click: () => setScale(maxScale()) },
    { label: tr('size.min'), click: () => setScale(MIN_SCALE) },
    { type: 'separator' },
    { label: tr('size.wheel'), enabled: false },
  ];
}

function createWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const { w, h } = winSize();
  win = new BrowserWindow({
    width: w,
    height: h,
    // 画面の右下（タスクバーのすぐ上）に立たせる
    x: workArea.x + workArea.width - w - 24,
    y: workArea.y + workArea.height - h,
    transparent: true,
    frame: false,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      spellcheck: false,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  // 最初はクリックを下のウィンドウに通す。キャラの上にマウスが来たら受け付ける
  win.setIgnoreMouseEvents(true, { forward: true });
  // 何かの拍子にウィンドウの大きさが変わったら、決めた大きさに戻す（キャラの大きさが変わらないように）
  // 閉じたら win を空にする（閉じたあとのウィンドウを触ってエラーにならないように）
  win.on('closed', () => {
    win = null;
  });
  win.on('resize', () => {
    const b = win.getBounds();
    const { w, h } = winSize();
    if (b.width !== w || b.height !== h) win.setBounds({ x: b.x, y: b.y, width: w, height: h });
  });
  win.loadFile(path.join(__dirname, 'index.html'));
}

// ---- 一緒に聴くモード ----
// PCから出ている音（Spotify・YouTubeなど何でも）を拾って、キャラが曲に乗る。
// 音を拾う処理は画面側（renderer.js の startListen）で行う。
// 画面共有の仕組みを使うため、ユーザー操作扱いで呼び出す（第2引数 true）。
function setListen(on) {
  settings.listen = !!on;
  saveSettings(settings);
  if (!winAlive()) return;
  win.webContents.executeJavaScript(on ? 'startListen()' : 'stopListen()', true).catch(() => {});
  // 曲名と曲の操作の見張り役は、一緒に聴くモードと関係なくずっと動かしておく。オンにしたら今の曲名をもう一度もらう
  if (on) mediaSend('refresh');
}

ipcMain.on('renderer-ready', () => {
  // 画面を読み直したときも「！」を出し直す
  if (updateReady && winAlive()) win.webContents.send('update-ready', updateReady);
  // 最初から「一緒に聴くモード」をオンにする（メニューでオフにしたら、次からはオフのまま）
  if (settings.listen !== false) setListen(true);
  // 起動したときのあいさつ（画面を読み直したときは言わない）
  if (!greeted) {
    greeted = true;
    setTimeout(greet, 3500);
  }
});
ipcMain.on('listen-failed', () => {
  settings.listen = false;
  saveSettings(settings);
});

// 今流れている曲名を Windows から教えてもらう（Windowsのみ・取れなくても動作には影響なし）
let nowPlayingProc = null;
function startNowPlaying() {
  if (process.platform !== 'win32' || nowPlayingProc) return;
  try {
    nowPlayingProc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', NOWPLAYING_PS1],
      { windowsHide: true }
    );
  } catch (e) {
    nowPlayingProc = null;
    return;
  }
  let buf = '';
  nowPlayingProc.stdout.setEncoding('utf8');
  nowPlayingProc.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        const info = JSON.parse(line);
        if ('result' in info) onMediaResult(info);
        else {
          lastMedia = info;
          if (winAlive()) win.webContents.send('now-playing', info);
        }
      } catch {}
    }
  });
  nowPlayingProc.on('exit', () => {
    nowPlayingProc = null;
  });
}
// ---- 曲の操作をキャラから ----
// Windows のメディア操作（音量ボタンで出るパネルと同じ仕組み）で、Spotify・YouTube など今の曲を操作する。
// nowplaying.ps1 に1行ずつ命令を書くと、結果が {"result":"next","ok":true} の形で返ってくる
let lastMedia = null; // 今の曲の情報 { title, artist, app, status }
let mediaBefore = null; // 命令を送ったときの再生状態（「再生」「一時停止」どちらになったかを言うため）
const MEDIA_CMDS = ['toggle', 'play', 'pause', 'next', 'prev'];
function mediaSend(cmd) {
  if (!nowPlayingProc || !nowPlayingProc.stdin || nowPlayingProc.stdin.destroyed) return false;
  try {
    nowPlayingProc.stdin.write(cmd + '\n');
    return true;
  } catch {
    return false;
  }
}
function mediaCommand(cmd) {
  if (!MEDIA_CMDS.includes(cmd)) return false;
  if (process.platform !== 'win32') {
    say(tr('msg.mediaWindowsOnly'));
    return false;
  }
  startNowPlaying();
  mediaBefore = lastMedia && lastMedia.status;
  if (!mediaSend(cmd)) {
    say(tr('msg.mediaFailed'));
    return false;
  }
  return true;
}
function onMediaResult(r) {
  if (!r.ok) {
    say(tr('msg.mediaNone'));
    return;
  }
  const wasPlaying = mediaBefore === 'Playing';
  const msg = {
    toggle: tr(wasPlaying ? 'media.pause' : 'media.play'),
    play: tr('media.play'),
    pause: tr('media.pause'),
    next: tr('media.next'),
    prev: tr('media.prev'),
  }[r.result];
  if (msg) say(msg, true);
}
// 吹き出しで知らせる（hop を付けると跳ねて返事もする）
function say(text, hop) {
  if (!winAlive()) return;
  win.webContents.executeJavaScript(`${hop ? 'hop();' : ''}flash(${JSON.stringify(text)})`).catch(() => {});
}
function mediaMenu() {
  if (process.platform !== 'win32') return [{ label: tr('media.windowsOnly'), enabled: false }];
  const m = lastMedia && lastMedia.status !== 'None' ? lastMedia : null;
  const playing = m && m.status === 'Playing';
  const title = m && m.title ? `${m.title}${m.artist ? ' / ' + m.artist : ''}` : tr('media.nothing');
  return [
    { label: title.length > 40 ? title.slice(0, 39) + '…' : title, enabled: false },
    { type: 'separator' },
    { label: tr(playing ? 'media.pause' : 'media.play'), enabled: !!m, click: () => mediaCommand('toggle') },
    { label: tr('media.next'), enabled: !!m, click: () => mediaCommand('next') },
    { label: tr('media.prev'), enabled: !!m, click: () => mediaCommand('prev') },
    { type: 'separator' },
    { label: tr('media.hint'), enabled: false },
  ];
}
ipcMain.on('media', (_e, cmd) => mediaCommand(cmd));

// ウィンドウがまだ使えるか（終了・更新の途中では、win が残っていても中身は壊れていることがある）
function winAlive() {
  return !!win && !win.isDestroyed() && !win.webContents.isDestroyed();
}
function stopNowPlaying() {
  if (nowPlayingProc) {
    const p = nowPlayingProc;
    nowPlayingProc = null;
    p.removeAllListeners('exit');
    try {
      p.kill();
    } catch {}
  }
  if (winAlive()) win.webContents.send('now-playing', null);
}

// ---- 全画面・プレゼンテーションのときは自動で隠れる ----
// fullscreen.ps1 が「presentation」（プレゼン中）・「full」（そのほかの全画面）・「0」を知らせてくる。
// どちらのときに隠れるかは、メニューの「隠れるとき」で別々に選べる（settings.hideDuring）。
// 自分で「隠す」を選んでいるときは、全画面が終わっても出さない
let fullscreenProc = null;
let hiddenByFullscreen = false;
let userHidden = false;
let fullscreenKind = '0'; // 今の状態（設定を変えたときに、すぐ見直せるように覚えておく）
const HIDE_KINDS = ['presentation', 'full'];
function hideDuring(kind) {
  const h = settings.hideDuring;
  if (h && typeof h[kind] === 'boolean') return h[kind];
  // 0.11 までの「全画面のときは隠れる」をオフにしていた人は、どちらもオフから始める
  return settings.hideOnFullscreen !== false;
}
function hideOnFullscreenEnabled() {
  return HIDE_KINDS.some(hideDuring);
}
function startFullscreenWatch() {
  if (process.platform !== 'win32' || fullscreenProc || !winAlive() || !hideOnFullscreenEnabled()) return;
  // マスコットのウィンドウ番号を渡して、同じモニターかどうかを PowerShell 側で調べてもらう
  const handle = win.getNativeWindowHandle();
  const hwnd = handle.length >= 8 ? handle.readBigInt64LE(0).toString() : String(handle.readInt32LE(0));
  try {
    fullscreenProc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', FULLSCREEN_PS1, hwnd, String(process.pid)],
      { windowsHide: true }
    );
  } catch {
    fullscreenProc = null;
    return;
  }
  let buf = '';
  fullscreenProc.stdout.setEncoding('utf8');
  fullscreenProc.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line === '0' || HIDE_KINDS.includes(line)) onFullscreenChange(line);
    }
  });
  fullscreenProc.on('exit', () => {
    fullscreenProc = null;
  });
}
function stopFullscreenWatch() {
  if (fullscreenProc) {
    const p = fullscreenProc;
    fullscreenProc = null;
    p.removeAllListeners('exit');
    try {
      p.kill();
    } catch {}
  }
  // 全画面で隠していたなら、見張りをやめるときに出しておく
  if (hiddenByFullscreen) onFullscreenChange('0');
}
// ---- 省電力 ----
// 見えないあいだは画面側に休んでもらう。電池で動いているときは、曲がないときの描く回数を減らしてもらう
function sendPower(info) {
  if (winAlive()) win.webContents.send('power', info);
}
function watchPower() {
  win.on('hide', () => sendPower({ paused: true }));
  win.on('show', () => sendPower({ paused: false }));
  win.webContents.on('did-finish-load', () => sendPower({ battery: powerMonitor.isOnBatteryPower() }));
  powerMonitor.on('on-battery', () => sendPower({ battery: true }));
  powerMonitor.on('on-ac', () => sendPower({ battery: false }));
}

function onFullscreenChange(kind) {
  if (!winAlive()) return;
  fullscreenKind = kind;
  const hide = kind !== '0' && hideDuring(kind);
  if (hide) {
    if (win.isVisible() && !userHidden) {
      hiddenByFullscreen = true;
      win.hide();
    }
  } else if (hiddenByFullscreen) {
    hiddenByFullscreen = false;
    if (!userHidden) win.showInactive();
  }
}
function setHideDuring(kind, on) {
  settings.hideDuring = Object.fromEntries(HIDE_KINDS.map((k) => [k, hideDuring(k)]));
  settings.hideDuring[kind] = on;
  delete settings.hideOnFullscreen;
  saveSettings(settings);
  if (hideOnFullscreenEnabled()) {
    startFullscreenWatch();
    onFullscreenChange(fullscreenKind); // 今まさに全画面なら、すぐ隠す／出す
  } else {
    stopFullscreenWatch();
  }
}
// ---- 時間でひとこと ----
// 起動したとき（あいさつ）・毎時0分（時間帯のひとこと）・スリープや画面ロックから戻ったとき（おかえり）に、吹き出しで話す。
// 文言は locales の comment.* に、時間帯ごとに何通りか入れてある（同じ言葉が続かないように選ぶ）
const COMMENT_SLOTS = [
  [5, 10, 'morning'],
  [11, 13, 'noon'],
  [14, 17, 'afternoon'],
  [18, 21, 'evening'],
  [22, 23, 'night'],
  [0, 4, 'late'],
];
let lastComment = '';
let lastHourSaid = -1;
let greeted = false;
function timeCommentsEnabled() {
  return settings.timeComments !== false;
}
function commentSlot(h) {
  const s = COMMENT_SLOTS.find(([a, b]) => h >= a && h <= b);
  return s ? s[2] : 'morning';
}
function commentLines(key) {
  const v = i18n.strings(currentLang())[key];
  return Array.isArray(v) ? v : [];
}
function sayComment(key, vars) {
  // 隠れているとき（自分で隠した・全画面）は話さない
  if (!timeCommentsEnabled() || !winAlive() || !win.isVisible()) return false;
  const lines = commentLines(key);
  if (!lines.length) return false;
  const choices = lines.length > 1 ? lines.filter((l) => l !== lastComment) : lines;
  const line = choices[Math.floor(Math.random() * choices.length)];
  lastComment = line;
  const text = String(line).replace(/\{(\w+)\}/g, (_, k) => (vars && vars[k] != null ? vars[k] : ''));
  win.webContents.send('comment', text);
  return true;
}
function greet() {
  sayComment(`comment.greet.${commentSlot(new Date().getHours())}`);
}
// 30秒ごとに時計を見て、0分になったら話す（スリープから戻ったときにずれても、次の0分から合う）
function startCommentClock() {
  lastHourSaid = new Date().getHours();
  setInterval(() => {
    const d = new Date();
    const h = d.getHours();
    if (d.getMinutes() === 0 && h !== lastHourSaid) {
      lastHourSaid = h;
      sayComment(`comment.hour.${commentSlot(h)}`, { h });
    }
  }, 30 * 1000);
  // しばらく離れていたら「おかえり」
  const back = () => setTimeout(() => sayComment('comment.back'), 2000);
  powerMonitor.on('resume', back);
  powerMonitor.on('unlock-screen', back);
}
function timeCommentsItem() {
  return {
    label: tr('menu.timeComments'),
    type: 'checkbox',
    checked: timeCommentsEnabled(),
    click: (item) => {
      settings.timeComments = item.checked;
      saveSettings(settings);
      if (item.checked) greet();
    },
  };
}

function fullscreenItem() {
  if (process.platform !== 'win32') return { label: tr('menu.hideWhenWinOnly'), enabled: false };
  return {
    label: tr('menu.hideWhen'),
    submenu: HIDE_KINDS.map((k) => ({
      label: tr(`menu.hideWhen.${k}`),
      type: 'checkbox',
      checked: hideDuring(k),
      click: (item) => setHideDuring(k, item.checked),
    })),
  };
}

ipcMain.on('set-ignore', (_e, ignore) => {
  if (winAlive()) win.setIgnoreMouseEvents(ignore, { forward: true });
});

// ドラッグで移動するときは、位置だけを変えて大きさは必ずそのままにする。
// （Windows で画面の拡大率が100%以外だと、setPosition だけでウィンドウが少しずつ大きくなることがあるため、
//   毎回「この大きさで」と指定して動かす）
ipcMain.on('move-by', (_e, dx, dy) => {
  if (!winAlive()) return;
  const b = win.getBounds();
  const { w, h } = winSize();
  win.setBounds({ x: Math.round(b.x + dx), y: Math.round(b.y + dy), width: w, height: h });
});

// ---- PC の起動時に自動で起動する ----
// Windows の「スタートアップ」に登録する（exe として入れたときだけ。更新しても場所は変わらないので登録はそのまま使える）
function autoStartEnabled() {
  return app.isPackaged && app.getLoginItemSettings().openAtLogin;
}
function setAutoStart(on) {
  if (!app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: on, path: process.execPath });
  say(tr(on ? 'msg.autoStartOn' : 'msg.autoStartOff'));
}
function autoStartItem() {
  return app.isPackaged
    ? { label: tr('menu.autoStart'), type: 'checkbox', checked: autoStartEnabled(), click: (item) => setAutoStart(item.checked) }
    : { label: tr('menu.autoStartExeOnly'), enabled: false };
}

// ---- 設定画面の言語 ----
// 'auto'（Windows に合わせる）か、locales にある言語。今のところ訳しているのは設定画面（自分のキャラ・画像の一覧）
function currentLang() {
  return i18n.resolveLang(settings.lang || 'auto', app.getLocale());
}
function i18nPack() {
  const lang = currentLang();
  return { lang, strings: i18n.strings(lang) };
}
function tr(key, vars) {
  return i18n.makeT(currentLang())(key, vars);
}
ipcMain.on('i18n-get', (e) => {
  e.returnValue = i18nPack();
});
function setLang(lang) {
  settings.lang = lang;
  saveSettings(settings);
  const pack = i18nPack();
  if (setupWin && !setupWin.isDestroyed()) {
    setupWin.setTitle(tr('setup.windowTitle'));
    setupWin.webContents.send('i18n-changed', pack);
  }
  if (pickerWin && !pickerWin.isDestroyed()) {
    pickerWin.setTitle(tr('picker.windowTitle'));
    pickerWin.webContents.send('i18n-changed', pack);
  }
  // マスコットの吹き出しと、タスクトレイの文字も切り替える（メニューは開くたびに作るので、そのままで変わる）
  if (winAlive()) win.webContents.send('i18n-changed', pack);
  updateTrayTip();
}
function langItem() {
  const sel = settings.lang || 'auto';
  return {
    label: tr('menu.language'),
    submenu: [
      { label: tr('menu.languageAuto'), type: 'radio', checked: sel === 'auto', click: () => setLang('auto') },
      { type: 'separator' },
      ...i18n.languageNames().map((l) => ({ label: l.name, type: 'radio', checked: sel === l.id, click: () => setLang(l.id) })),
    ],
  };
}

// ---- 右クリックメニュー ----
// キャラの右クリックと、タスクトレイのアイコンで同じメニューを使う
function menuTemplate() {
  const songs = listSongs();
  const template = [
    {
      label: tr('menu.playSong'),
      submenu: songs.length
        ? songs.map((f) => ({ label: f, click: () => playFile(songPath(f)) }))
        : [{ label: tr('menu.noSongs'), enabled: false }],
    },
    {
      label: tr('menu.playFile'),
      click: async () => {
        const r = await dialog.showOpenDialog(win, {
          properties: ['openFile'],
          filters: [{ name: 'Audio', extensions: AUDIO_EXT }],
        });
        if (!r.canceled && r.filePaths[0]) playFile(r.filePaths[0]);
      },
    },
    { label: tr('menu.stop'), click: () => win.webContents.send('stop') },
    { label: tr('menu.media'), submenu: mediaMenu() },
    {
      label: tr('menu.listen'),
      type: 'checkbox',
      checked: !!settings.listen,
      click: (item) => setListen(item.checked),
    },
    { type: 'separator' },
    { label: tr('menu.character'), submenu: characterMenu() },
    { label: tr('menu.custom'), submenu: customMenu() },
    { label: tr('menu.size'), submenu: sizeMenu() },
    { label: tr('menu.openSongs'), click: openSongDir },
    autoStartItem(),
    fullscreenItem(),
    timeCommentsItem(),
    langItem(),
    { type: 'separator' },
    { label: tr('menu.update'), submenu: updateMenu() },
    { label: tr('menu.devtools'), click: () => win.webContents.openDevTools({ mode: 'detach' }) },
    { label: tr('menu.quit'), click: () => app.quit() },
  ];
  return template;
}
ipcMain.on('show-menu', () => {
  if (!winAlive()) return;
  Menu.buildFromTemplate(menuTemplate()).popup({ window: win });
});

// ---- タスクトレイ（画面右下の通知領域）のアイコン ----
// 左クリック：隠していたら出す／出ていたら跳ねて返事をする。右クリック：メニュー
let tray = null;
function showMascot() {
  if (!winAlive()) return;
  // 自分で出したときは、全画面中でも出す（次に全画面になるまでは隠さない）
  userHidden = false;
  hiddenByFullscreen = false;
  if (!win.isVisible()) win.showInactive();
  win.webContents.executeJavaScript('hop()').catch(() => {});
}
// 画面の外に行ってしまったときのために、右下（はじめの場所）に戻す
function resetPosition() {
  if (!winAlive()) return;
  const { workArea } = screen.getPrimaryDisplay();
  const { w, h } = winSize();
  win.setBounds({ x: workArea.x + workArea.width - w - 24, y: workArea.y + workArea.height - h, width: w, height: h });
  showMascot();
}
function hideMascot() {
  if (!winAlive()) return;
  userHidden = true;
  win.hide();
}
function trayTemplate() {
  const visible = winAlive() && win.isVisible();
  return [
    visible
      ? { label: tr('tray.hide'), click: hideMascot }
      : { label: tr('tray.show'), click: showMascot },
    { label: tr('tray.reset'), click: resetPosition },
    { type: 'separator' },
    ...menuTemplate(),
  ];
}
function updateTrayTip() {
  if (tray) tray.setToolTip(updateReady ? tr('tray.titleUpdate', { version: updateReady }) : tr('tray.title'));
}
function createTray() {
  try {
    // Windows は大きさ違いを1つにまとめた .ico を使う（画面の拡大率に合わせてくっきり出る）
    tray = new Tray(path.join(__dirname, 'assets', process.platform === 'win32' ? 'tray.ico' : 'tray.png'));
  } catch (e) {
    console.error('トレイのアイコンを出せません:', e.message);
    return;
  }
  updateTrayTip();
  tray.on('click', showMascot);
  tray.on('right-click', () => tray.popUpContextMenu(Menu.buildFromTemplate(trayTemplate())));
}

// ---- 外部からの操作（このPCからのみ） ----
//   GET  /songs                 曲の一覧
//   POST /play?song=曲名        再生（名前の一部だけでもOK）
//   POST /stop                  停止
//   POST /character?name=bob    キャラ変更
//   POST /listen?on=1           一緒に聴くモード（on=0 で解除）
function startControlServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${CONTROL_PORT}`);
    const send = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/songs') return send(200, listSongs());
    if (url.pathname === '/media') {
      // 例：/media?cmd=toggle（toggle / play / pause / next / prev）
      const cmd = url.searchParams.get('cmd') || 'toggle';
      if (!MEDIA_CMDS.includes(cmd)) return send(400, { error: `cmd は ${MEDIA_CMDS.join(' / ')} のどれかです` });
      return send(mediaCommand(cmd) ? 200 : 503, { cmd });
    }
    if (url.pathname === '/stop') {
      win.webContents.send('stop');
      return send(200, { ok: true });
    }
    if (url.pathname === '/play') {
      const song = (url.searchParams.get('song') || '').trim();
      const songs = listSongs();
      const hit =
        songs.find((f) => f === song) ||
        songs.find((f) => f.toLowerCase().includes(song.toLowerCase()));
      if (!song || !hit) return send(404, { ok: false, error: 'song not found', songs });
      playFile(songPath(hit));
      return send(200, { ok: true, playing: hit });
    }
    if (url.pathname === '/character') {
      const name = url.searchParams.get('name');
      if (name === 'random') {
        randomCharacter();
        return send(200, { ok: true, character: currentCharacter() });
      }
      if (name === 'daily') {
        backToDaily();
        return send(200, { ok: true, character: currentCharacter() });
      }
      if (!loadCharacters()[name]) return send(404, { ok: false, characters: Object.keys(loadCharacters()) });
      chooseCharacter(name);
      return send(200, { ok: true, character: name });
    }
    if (url.pathname === '/listen') {
      setListen(url.searchParams.get('on') !== '0');
      return send(200, { ok: true, listen: !!settings.listen });
    }
    send(404, { ok: false });
  });
  server.on('error', (e) => console.error('操作用サーバーを起動できません:', e.message));
  server.listen(CONTROL_PORT, '127.0.0.1');
}

// 2つ目を起動しようとしたら、すでに出ている子が跳ねるだけにする（二重起動しない）
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  // 起動してすぐ（GPU や画面が動き出す前）に、古いキャッシュやクラッシュの記録を片付ける。
  // 二重起動のときは、先に動いている方が使っているので触らない
  housekeeping.cleanAtStartup(app.getPath('userData'));
  app.on('second-instance', () => {
    // 隠していたら出してから知らせる
    if (winAlive() && !win.isVisible()) showMascot();
    say(tr('msg.already'), true);
  });
}

// ---- 片付け（キャッシュ・使われていないファイル・入れ終わったアップデート） ----
function tidyUp() {
  const ses = session.defaultSession;
  // 文字を打つ欄で、スペルチェックの辞書をダウンロードしてためないように
  ses.setSpellCheckerEnabled(false);
  housekeeping.cleanSession(ses);
  const removed = housekeeping.cleanCustomDir(customDir(), loadCustom());
  if (removed.length) console.log('使われていない自分のキャラのファイルを片付けました:', removed.join(', '));
  // ダウンロード中のアップデートは消さない（新しい版のものは残る）
  if (app.isPackaged && !updateReady) housekeeping.cleanUpdaterCache(process.resourcesPath, app.getVersion());
}

// ---- 自動アップデート（exe として入れたときだけ） ----
// GitHub のリリースに新しい版が出ていたら、裏でダウンロードして、次に終了したときに入れ替える
let updater = null;
function setupAutoUpdate() {
  if (!app.isPackaged) {
    // 開発中の確認用：MASCOT_FAKE_UPDATE=0.9.9 npm start で「！」の表示を試せる
    if (process.env.MASCOT_FAKE_UPDATE) setTimeout(() => setUpdateReady(process.env.MASCOT_FAKE_UPDATE), 3000);
    return;
  }
  try {
    updater = require('electron-updater').autoUpdater;
  } catch (e) {
    console.error('自動アップデートを使えません:', e.message);
    return;
  }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  const say = (text) => {
    if (winAlive()) win.webContents.executeJavaScript(`flash(${JSON.stringify(text)})`).catch(() => {});
  };
  updater.on('update-available', (info) => say(tr('update.downloading', { version: info.version })));
  updater.on('update-downloaded', (info) => {
    setUpdateReady(info.version);
    say(tr('update.ready', { version: info.version }));
  });
  updater.on('error', (e) => console.error('アップデートの確認に失敗:', e && e.message));
  // 起動して10秒後に1回。そのあとは、毎日 0時・6時・12時・18時の00分に確認する。
  // 1分ごとに時計を見て、まだ確認していない決まった時刻を過ぎていたら確認する。
  // そのため、スリープ中に決まった時刻を過ぎたときは、戻ってすぐ確認する。
  // 手で「アップデートを確認」を押しても、決まった時刻は変わらない
  lastUpdateSlot = updateSlotAtOrBefore(Date.now()); // 起動直後の確認で、今の時間帯のぶんは済んだことにする
  setTimeout(() => checkForUpdate().catch(() => {}), 10 * 1000);
  setInterval(() => {
    const slot = updateSlotAtOrBefore(Date.now());
    if (slot <= lastUpdateSlot) return;
    lastUpdateSlot = slot;
    checkForUpdate().catch(() => {});
  }, 60 * 1000);
}
const UPDATE_CHECK_HOURS = [0, 6, 12, 18]; // 自動で確認する時刻（どれも00分）
let lastUpdateSlot = 0; // 最後に確認を済ませた「決まった時刻」
// t より前（t ちょうども含む）で、いちばん近い決まった時刻
function updateSlotAtOrBefore(t) {
  const d = new Date(t);
  const h = [...UPDATE_CHECK_HOURS].reverse().find((x) => x <= d.getHours());
  if (h === undefined) {
    // 0時より前はないので、ここには来ない（念のため前の日の最後の時刻）
    d.setDate(d.getDate() - 1);
    d.setHours(UPDATE_CHECK_HOURS[UPDATE_CHECK_HOURS.length - 1], 0, 0, 0);
  } else {
    d.setHours(h, 0, 0, 0);
  }
  return d.getTime();
}
function checkForUpdate() {
  if (!updater) return Promise.resolve(null);
  return updater.checkForUpdates();
}
let updateReady = null;
// 新しい版の準備ができたら、画面側に「！」を出してもらう
function setUpdateReady(version) {
  updateReady = version;
  updateTrayTip();
  if (winAlive()) win.webContents.send('update-ready', version);
}
// 「！」をクリックされたら、今すぐ更新するか聞く
ipcMain.on('update-click', async () => {
  if (!updateReady || !winAlive()) return;
  const r = await dialog.showMessageBox(win, {
    type: 'info',
    title: tr('update.dialogTitle'),
    message: tr('update.dialogMessage', { version: updateReady }),
    detail: tr('update.dialogDetail'),
    buttons: [tr('update.now'), tr('update.later')],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (r.response !== 0) return;
  if (updater) updater.quitAndInstall();
  else say(tr('update.dev'));
});
function updateMenu() {
  const items = [{ label: tr('update.version', { version: app.getVersion() }), enabled: false }];
  if (!app.isPackaged) return items;
  if (updateReady) {
    items.push({ label: tr('update.installNow', { version: updateReady }), click: () => updater && updater.quitAndInstall() });
  } else {
    items.push({
      label: tr('update.check'),
      click: () => {
        if (!updater) return;
        checkForUpdate()
          .then((r) => {
            const latest = r && r.updateInfo && r.updateInfo.version;
            if (latest === app.getVersion()) say(tr('update.latest'));
          })
          .catch(() => say(tr('update.checkFailed')));
      },
    });
  }
  return items;
}

app.whenReady().then(() => {
  if (!gotLock) return;
  settings = loadSettings();
  tidyUp();
  // 何日も起動しっぱなしでもたまらないように、1日1回片付ける
  setInterval(tidyUp, housekeeping.DAY);
  // 曲フォルダは起動時には作らない（「songs フォルダを開く」を押したときに作る）
  migrateLegacySongs();
  registerMascotProtocol();
  setupAutoUpdate();

  // 画面側から「PCの音をちょうだい」と頼まれたら、画面選択なしでPC全体の音（loopback）を渡す。
  // 映像も一緒に渡されるが、画面側ですぐ止めて使わない。
  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      desktopCapturer
        .getSources({ types: ['screen'] })
        .then((sources) => callback({ video: sources[0], audio: 'loopback' }))
        .catch(() => callback(null));
    },
    { useSystemPicker: false }
  );

  // 大きさ：自由に変えられるようになる前の大きさを「いちばん大きい」として引き継ぐ
  if (!settings.maxScale) {
    settings.maxScale = OLD_SIZES[settings.size] || 0.3;
    settings.scale = settings.maxScale;
    delete settings.size;
    saveSettings(settings);
  }

  // 以前の版の「選んだキャラ」設定は、固定として引き継ぐ
  if (settings.character && !settings.mode) {
    settings.mode = 'fixed';
    settings.fixed = settings.character;
    delete settings.character;
    saveSettings(settings);
  }

  createWindow();
  createTray();
  watchPower();
  startCommentClock();
  startNowPlaying();
  startFullscreenWatch();
  startControlServer();
  // 起動したまま日付が変わったら、今日の子に交代する
  setInterval(applyCharacter, 60 * 1000);
});

app.on('window-all-closed', () => app.quit());
// 終了・更新のときは、ウィンドウが閉じる前に曲名の取得を止める
app.on('before-quit', stopNowPlaying);
app.on('will-quit', stopNowPlaying);
app.on('will-quit', () => {
  hiddenByFullscreen = false;
  stopFullscreenWatch();
});
