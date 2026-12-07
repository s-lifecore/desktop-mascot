// 画像の一覧からキャラを選ぶ画面
// クリックするとすぐマスコットがその子に替わる。画面は開いたままなので、続けて見比べられる
const listEl = document.getElementById('list');
const tabsEl = document.getElementById('tabs');
const statusEl = document.getElementById('status');
const searchEl = document.getElementById('search');
const fixedEl = document.getElementById('fixed');
const emptyEl = document.getElementById('empty');

let data = null;
let tab = 'all';
const cards = new Map(); // キャラ名 → カードの要素

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function labelOf(name) {
  for (const k of data.kinds) for (const g of k.groups) for (const it of g.items) if (it.name === name) return it.label;
  return name;
}

function renderTabs() {
  tabsEl.replaceChildren();
  const all = [{ id: 'all', label: t('picker.all') }, ...data.kinds.map((k) => ({ id: k.id, label: k.label }))];
  if (!all.some((t) => t.id === tab)) tab = 'all';
  for (const t of all) {
    const b = el('button', t.id === tab ? 'on' : '', t.label);
    b.addEventListener('click', () => {
      tab = t.id;
      renderTabs();
      renderList();
      window.scrollTo(0, 0);
    });
    tabsEl.append(b);
  }
}

function makeCard(it) {
  const card = el('button', 'card');
  card.title = it.label;
  const thumb = el('div', 'thumb');
  if (it.img) {
    const img = el('img');
    img.loading = 'lazy';
    img.alt = it.label;
    img.src = it.img;
    thumb.append(img);
  } else {
    thumb.append(el('div', 'model', it.type === 'vrm' ? '3D' : 'Live2D'));
  }
  card.append(thumb, el('div', 'name', it.label));
  if (it.swayOnly) card.append(el('span', 'tag', t('picker.swayOnly')));
  card.append(el('span', 'now', t('picker.current')));
  card.addEventListener('click', () => {
    window.picker.choose(it.name);
    setCurrent(it.name);
  });
  cards.set(it.name, card);
  return card;
}

function renderList() {
  const q = searchEl.value.trim().toLowerCase();
  listEl.replaceChildren();
  cards.clear();
  let shown = 0;
  for (const k of data.kinds) {
    if (tab !== 'all' && tab !== k.id) continue;
    const groups = k.groups
      .map((g) => ({ ...g, items: g.items.filter((it) => !q || it.label.toLowerCase().includes(q)) }))
      .filter((g) => g.items.length);
    if (!groups.length) continue;
    const total = groups.reduce((n, g) => n + g.items.length, 0);
    listEl.append(el('h2', '', t('picker.count', { label: k.label, n: total, unit: k.unit })));
    for (const g of groups) {
      // グループが1つだけの種類（自分のキャラ・どうぶつ）は、見出しを重ねない
      if (k.groups.length > 1) listEl.append(el('h3', '', t('picker.count', { label: g.label, n: g.items.length, unit: k.unit })));
      const grid = el('div', 'grid');
      for (const it of g.items) grid.append(makeCard(it));
      listEl.append(grid);
      shown += g.items.length;
    }
  }
  emptyEl.style.display = shown ? 'none' : 'block';
  setCurrent(data.current);
}

function setCurrent(name) {
  data.current = name;
  for (const [n, c] of cards) c.classList.toggle('current', n === name);
  statusEl.textContent = t(data.fixed ? 'picker.statusFixed' : 'picker.statusToday', { name: labelOf(name) });
  fixedEl.checked = !!data.fixed;
}

async function load() {
  data = await window.picker.getData();
  renderTabs();
  renderList();
  // 開いたときは、今の子が見えるところまで送る
  const c = cards.get(data.current);
  if (c) c.scrollIntoView({ block: 'center' });
}

searchEl.addEventListener('input', renderList);
// 言語を切り替えたら、文言と一覧（キャラの名前も訳す）を作り直す
window.i18n.onChange(async (pack) => {
  applyI18n(pack);
  const scroll = window.scrollY;
  data = await window.picker.getData();
  renderTabs();
  renderList();
  window.scrollTo(0, scroll);
});
document.getElementById('random').addEventListener('click', () => window.picker.random());
fixedEl.addEventListener('change', () => window.picker.setFixed(fixedEl.checked));
window.picker.onCurrent((info) => {
  if (!data) return;
  data.fixed = info.fixed;
  setCurrent(info.current);
  const c = cards.get(info.current);
  if (c) c.scrollIntoView({ block: 'nearest' });
});
// 自分のキャラを足したり外したりしたあとに戻ってきたら、一覧を読み直す
let lastFocusLoad = 0;
window.addEventListener('focus', async () => {
  if (!data || Date.now() - lastFocusLoad < 1000) return;
  lastFocusLoad = Date.now();
  const scroll = window.scrollY;
  data = await window.picker.getData();
  renderTabs();
  renderList();
  window.scrollTo(0, scroll);
});

load();
