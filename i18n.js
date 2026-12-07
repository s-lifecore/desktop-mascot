// 設定画面の多言語対応（メインプロセス側）
// 文言は locales/<言語>.json にある。足りない文言は英語 → 日本語の順に探す。
// 言語を足すときは、locales に ja.json と同じキーのファイルを置いて、LANGS に1行足す
const fs = require('fs');
const path = require('path');

const LANGS = ['ja', 'en', 'zh-CN', 'ko'];
const cache = {};

function readLocale(lang) {
  if (!cache[lang]) {
    try {
      cache[lang] = JSON.parse(fs.readFileSync(path.join(__dirname, 'locales', `${lang}.json`), 'utf8'));
    } catch {
      cache[lang] = {};
    }
  }
  return cache[lang];
}

// 'auto' のときは Windows の表示言語に合わせる（知らない言語なら英語）
function resolveLang(setting, systemLocale) {
  if (setting && setting !== 'auto' && LANGS.includes(setting)) return setting;
  const sys = String(systemLocale || '').toLowerCase();
  if (sys.startsWith('ja')) return 'ja';
  if (sys.startsWith('zh')) return 'zh-CN';
  if (sys.startsWith('ko')) return 'ko';
  return 'en';
}

// 画面に渡す文言のまとまり（足りないキーは英語 → 日本語で埋める）
function strings(lang) {
  const ja = readLocale('ja');
  const en = readLocale('en');
  const cur = readLocale(lang);
  return { ...ja, ...en, ...cur, names: { ...(cur.names || {}) } };
}

function format(str, vars) {
  return String(str).replace(/\{(\w+)\}/g, (_, k) => (vars && vars[k] != null ? vars[k] : ''));
}

function makeT(lang) {
  const s = strings(lang);
  const t = (key, vars) => format(s[key] != null ? s[key] : key, vars);
  // 組み込みキャラの名前とグループ名を訳す。「おしゃれな女の子4」は「グループ名＋番号」として訳す。
  // 自分のキャラなど、訳がない名前はそのまま
  t.char = (label) => {
    if (!label) return label;
    if (s.names[label]) return s.names[label];
    const m = String(label).match(/^(.*?)(\d+)$/);
    if (m && s.names[m[1]]) return format(s.nameNumber, { name: s.names[m[1]], n: m[2] });
    return label;
  };
  return t;
}

function languageNames() {
  return LANGS.map((id) => ({ id, name: readLocale(id)._name || id }));
}

module.exports = { LANGS, resolveLang, strings, makeT, languageNames };
