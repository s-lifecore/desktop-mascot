// 設定画面の多言語対応（画面側）
// HTML の data-i18n="キー" の文字を、data-i18n-title / data-i18n-placeholder はその属性を差し替える。
// 文言はプリロードの window.i18n から受け取る。言語が変わったら applyI18n を呼び直す
(function () {
  let strings = {};
  function format(str, vars) {
    return String(str).replace(/\{(\w+)\}/g, (_, k) => (vars && vars[k] != null ? vars[k] : ''));
  }
  function t(key, vars) {
    return format(strings[key] != null ? strings[key] : key, vars);
  }
  function applyI18n(pack) {
    if (pack) {
      strings = pack.strings || {};
      document.documentElement.lang = pack.lang || 'ja';
    }
    for (const e of document.querySelectorAll('[data-i18n]')) e.textContent = t(e.dataset.i18n);
    for (const e of document.querySelectorAll('[data-i18n-title]')) e.title = t(e.dataset.i18nTitle);
    for (const e of document.querySelectorAll('[data-i18n-placeholder]')) e.placeholder = t(e.dataset.i18nPlaceholder);
    const titleKey = document.documentElement.dataset.i18nDoc;
    if (titleKey) document.title = t(titleKey);
  }
  window.t = t;
  window.applyI18n = applyI18n;
  applyI18n(window.i18n.get());
})();
