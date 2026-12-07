// 自分のキャラを設定する画面
// 1. 画像を読み込む（背景が塗られていれば、まわりから同じ色を消す）
// 2. 左目・右目・口の順にクリックしてもらう
// 3. 切り抜いた画像と、目と口の位置をメインに渡して保存する
'use strict';

const stage = document.getElementById('stage');
const sctx = stage.getContext('2d');
const $ = (id) => document.getElementById(id);

let source = null; // 読み込んだままの画像（ImageData）
let processed = null; // 背景を消して切り抜いた画像（canvas）
let opaque = false; // 元の画像に透明な部分がないか
let points = []; // [左目, 右目, 口]（切り抜いた画像の座標）
let view = { s: 1, ox: 0, oy: 0 }; // 表示の倍率とずれ
let editing = null; // 既存のキャラを直すときの情報

// 手順の案内（文言は locales/*.json の setup.step1〜4）
const STEPS = ['setup.step1', 'setup.step2', 'setup.step3', 'setup.step4'];

function fitStage() {
  const r = stage.getBoundingClientRect();
  stage.width = Math.round(r.width * devicePixelRatio);
  stage.height = Math.round(r.height * devicePixelRatio);
}

// ---------- 背景を消す ----------
// まわりの端の色をもとに、端からつながっている「同じような色」の部分を透明にする
function removeBackground(img, tol) {
  const { width: w, height: h } = img;
  const src = img.data;
  const out = new Uint8ClampedArray(src);
  // 端の色の平均（背景の色とみなす）
  let r = 0, g = 0, b = 0, n = 0;
  const addPx = (x, y) => {
    const i = (y * w + x) * 4;
    r += src[i]; g += src[i + 1]; b += src[i + 2]; n++;
  };
  for (let x = 0; x < w; x += 2) { addPx(x, 0); addPx(x, h - 1); }
  for (let y = 0; y < h; y += 2) { addPx(0, y); addPx(w - 1, y); }
  r /= n; g /= n; b /= n;
  const near = (i) => {
    const dr = src[i] - r, dg = src[i + 1] - g, db = src[i + 2] - b;
    return Math.sqrt(dr * dr + dg * dg + db * db) < tol * 2.2;
  };
  const seen = new Uint8Array(w * h);
  const stack = [];
  const push = (x, y) => {
    const p = y * w + x;
    if (seen[p]) return;
    seen[p] = 1;
    if (near(p * 4)) stack.push(p);
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (stack.length) {
    const p = stack.pop();
    out[p * 4 + 3] = 0;
    const x = p % w, y = (p / w) | 0;
    if (x > 0) push(x - 1, y);
    if (x < w - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < h - 1) push(x, y + 1);
  }
  // 髪のすき間や腕と体のあいだなど、まわりから囲まれて残った背景も消す（ある程度の大きさのものだけ）
  if ($('holes').checked) {
    const done = new Uint8Array(w * h);
    for (let p0 = 0; p0 < w * h; p0++) {
      if (done[p0] || out[p0 * 4 + 3] === 0 || !near(p0 * 4)) continue;
      const region = [p0];
      done[p0] = 1;
      for (let k = 0; k < region.length; k++) {
        const p = region[k], x = p % w, y = (p / w) | 0;
        const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
        for (const q of nb) {
          if (q < 0 || done[q] || out[q * 4 + 3] === 0 || !near(q * 4)) continue;
          done[q] = 1;
          region.push(q);
        }
      }
      if (region.length >= 30) for (const p of region) out[p * 4 + 3] = 0;
    }
  }
  // 輪郭のふちを少しなじませる（消した所のとなりは半分透明に）
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      if (out[p * 4 + 3] === 0) continue;
      if (out[(p - 1) * 4 + 3] === 0 || out[(p + 1) * 4 + 3] === 0 || out[(p - w) * 4 + 3] === 0 || out[(p + w) * 4 + 3] === 0) {
        if (near(p * 4)) out[p * 4 + 3] = 90;
      }
    }
  }
  return new ImageData(out, w, h);
}

// 透明でない部分だけを切り出し、大きすぎる画像は縮める
function cropAndShrink(img) {
  const { width: w, height: h, data } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 20) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) { x0 = 0; y0 = 0; x1 = w - 1; y1 = h - 1; }
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const full = document.createElement('canvas');
  full.width = w; full.height = h;
  full.getContext('2d').putImageData(img, 0, 0);
  const k = Math.min(1, 900 / ch, 900 / cw);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(cw * k));
  c.height = Math.max(1, Math.round(ch * k));
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(full, x0, y0, cw, ch, 0, 0, c.width, c.height);
  return c;
}

function rebuild() {
  if (!source) return;
  if (editing) {
    // 既存のキャラは、保存してある画像をそのまま使う
    const c = document.createElement('canvas');
    c.width = source.width; c.height = source.height;
    c.getContext('2d').putImageData(source, 0, 0);
    processed = c;
  } else {
    const img = $('removeBg').checked ? removeBackground(source, +$('tol').value) : source;
    processed = cropAndShrink(img);
    points = []; // 切り抜き方が変わると座標も変わるので、やり直し
  }
  draw();
}

// ---------- 表示 ----------
function draw() {
  fitStage();
  sctx.clearRect(0, 0, stage.width, stage.height);
  if (!processed) return;
  const s = Math.min((stage.width - 20) / processed.width, (stage.height - 20) / processed.height);
  view = { s, ox: (stage.width - processed.width * s) / 2, oy: (stage.height - processed.height * s) / 2 };
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(processed, view.ox, view.oy, processed.width * s, processed.height * s);
  const toScreen = ([x, y]) => [view.ox + x * s, view.oy + y * s];
  const rx = +$('eyeSize').value;
  sctx.lineWidth = 2 * devicePixelRatio;
  points.forEach((p, i) => {
    const [X, Y] = toScreen(p);
    sctx.beginPath();
    if (i < 2) {
      sctx.strokeStyle = '#e5484d';
      sctx.ellipse(X, Y, rx * s, rx * 0.87 * s, 0, 0, Math.PI * 2);
    } else {
      sctx.strokeStyle = '#2f6fd6';
      sctx.ellipse(X, Y, Math.max(4, rx * 0.3 * s), Math.max(3, rx * 0.2 * s), 0, 0, Math.PI * 2);
    }
    sctx.stroke();
  });
  $('step').textContent = t(STEPS[Math.min(points.length, 3)]);
  $('save').disabled = points.length < 3;
}

stage.addEventListener('click', (e) => {
  if (!processed || points.length >= 3) return;
  const r = stage.getBoundingClientRect();
  const X = (e.clientX - r.left) * devicePixelRatio;
  const Y = (e.clientY - r.top) * devicePixelRatio;
  const x = (X - view.ox) / view.s;
  const y = (Y - view.oy) / view.s;
  if (x < 0 || y < 0 || x > processed.width || y > processed.height) return;
  points.push([Math.round(x), Math.round(y)]);
  // 両目が決まったら、目と目の間の長さから丸の大きさをおすすめの値にする
  if (points.length === 2 && !editing) {
    const d = Math.abs(points[1][0] - points[0][0]);
    $('eyeSize').max = Math.max(20, Math.round(d * 0.6));
    $('eyeSize').value = Math.max(4, Math.round(d * 0.26));
  }
  draw();
});

$('redo').onclick = () => { points = []; draw(); };
$('eyeSize').oninput = draw;
$('removeBg').onchange = rebuild;
$('holes').onchange = rebuild;
$('tol').onchange = rebuild;
window.addEventListener('resize', draw);

// ---------- 保存 ----------
async function save(withFace) {
  if (!processed) return;
  const blob = await new Promise((res) => processed.toBlob(res, 'image/png'));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const rx = +$('eyeSize').value;
  const cfg = { label: $('name').value.trim() || t('setup.defaultName') };
  if (withFace && points.length >= 3) {
    cfg.eyes = [points[0], points[1]].sort((a, b) => a[0] - b[0]);
    cfg.eyeRx = rx;
    cfg.eyeRy = Math.max(3, Math.round(rx * 0.87));
    cfg.mouth = points[2];
    cfg.lash = '#3a2f3d';
  }
  window.setup.save({ key: editing ? editing.key : null, png: bytes, cfg });
}
$('save').onclick = () => save(true);
$('saveSway').onclick = () => save(false);
$('cancel').onclick = () => window.setup.cancel();

// ---------- 言語 ----------
function setTitle() {
  $('title').dataset.i18n = editing ? 'setup.title.edit' : 'setup.title.add';
  $('title').textContent = t($('title').dataset.i18n);
}
window.i18n.onChange((pack) => {
  applyI18n(pack);
  setTitle();
  if (processed) $('step').textContent = t(STEPS[Math.min(points.length, 3)]);
});

// ---------- 読み込み ----------
window.setup.onLoad(async (job) => {
  editing = job.key ? job : null;
  setTitle();
  $('name').value = job.label || '';
  const blob = new Blob([job.bytes]);
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d');
  g.drawImage(bmp, 0, 0);
  source = g.getImageData(0, 0, c.width, c.height);
  // 透明な部分がほとんどない画像なら、背景を消すのを最初からオンにする
  let clear = 0;
  for (let i = 3; i < source.data.length; i += 4 * 7) if (source.data[i] < 250) clear++;
  opaque = clear < (source.data.length / 4 / 7) * 0.02;
  $('removeBg').checked = opaque && !editing;
  {
    const d = source.data;
    const i = 0; // 左上の色を見る
    const sat = Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);
    $('holes').checked = opaque && !editing && sat > 40;
  }
  $('bgrow').classList.toggle('hidden', !!editing);
  if (editing && editing.cfg.eyes) {
    points = [editing.cfg.eyes[0], editing.cfg.eyes[1], editing.cfg.mouth];
    $('eyeSize').max = Math.max(20, Math.round(Math.abs(points[1][0] - points[0][0]) * 0.6));
    $('eyeSize').value = editing.cfg.eyeRx;
  } else {
    points = [];
  }
  rebuild();
});
