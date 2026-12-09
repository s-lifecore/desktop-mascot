// デスクトップマスコット：画面側
// 立ち絵（PNG）を描き、その上にまぶた・口を描き足して動かす
'use strict';

const canvas = document.getElementById('c');
const realCtx = canvas.getContext('2d');
// 省電力：描かないフレームは、1×1 の見えないキャンバスに描かせて、本物の画面は書き換えない
const skipCtx = new OffscreenCanvas(1, 1).getContext('2d');
let ctx = realCtx;
const nowEl = document.getElementById('now');

let W = 0, H = 0, dpr = 1;
function resize() {
  dpr = window.devicePixelRatio || 1;
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.style.width = W + 'px';
  canvas.style.height = H + 'px';
}
resize();
window.addEventListener('resize', resize);

// ---------- 小さな道具 ----------
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
// バネ：目標値に、少し遅れて・行き過ぎながら近づく（動きを人間っぽくする要）
const spring = () => ({ x: 0, v: 0 });
function step(s, target, k, damping) {
  s.v += (target - s.x) * k;
  s.v *= damping;
  s.x += s.v;
  return s.x;
}
const toArrayBuffer = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);

// ---------- キャラクター ----------
let config = {};
let cur = null; // { name, cfg, img, alpha, skin, scale }

async function prepareCharacter(name, bytes) {
  const cfg = config[name];
  const blob = new Blob([bytes], { type: 'image/png' });
  const img = await createImageBitmap(blob);
  // 当たり判定用の透明度と、まぶたを塗る肌の色を画像から取る
  const off = new OffscreenCanvas(img.width, img.height);
  const o = off.getContext('2d');
  o.drawImage(img, 0, 0);
  const data = o.getImageData(0, 0, img.width, img.height).data;
  const alpha = new Uint8Array(img.width * img.height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
  // 目の位置が設定されていない子（目を閉じている・ウインク・横向きなど）は、まばたきと口パクなし
  let skin = null;
  if (cfg.eyes) {
    const [[x1, y1], [x2, y2]] = cfg.eyes;
    const sx = Math.round((x1 + x2) / 2);
    const sy = Math.round((y1 + y2) / 2);
    const p = (sy * img.width + sx) * 4;
    skin = `rgb(${data[p]},${data[p + 1]},${data[p + 2]})`;
  }
  return { name, cfg, img, alpha, skin };
}

// ---------- 2D・3Dモデル ----------
// 立ち絵の子は canvas#c に描く。モデルの子は、種類ごとに専用の canvas に描く（WebGL のため）
const modelCanvases = { vrm: document.getElementById('vrm'), live2d: document.getElementById('l2d') };
const views = {};
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('読み込めません: ' + src));
    document.head.appendChild(s);
  });
}
async function getView(kind) {
  if (views[kind]) return views[kind];
  if (kind === 'vrm') {
    if (!window.MascotVRM) await loadScript('./vendor/vrm-view.js');
    views.vrm = window.MascotVRM.createVrmView(modelCanvases.vrm);
  } else {
    // Live2D は、取り込んでおいた Cubism Core を先に読み込む
    if (!window.Live2DCubismCore) await loadScript('mascot://core/live2dcubismcore.min.js');
    if (!window.MascotLive2D) await loadScript('./vendor/live2d-view.js');
    views.live2d = window.MascotLive2D.createLive2dView(modelCanvases.live2d, dpr);
  }
  return views[kind];
}
function showModelCanvas(kind) {
  for (const [k, c] of Object.entries(modelCanvases)) c.style.display = k === kind ? 'block' : 'none';
  for (const [k, v] of Object.entries(views)) if (k !== kind) v.dispose();
}

let loadingName = null;
// 前の子の絵は、もう描かないので手放す（ImageBitmap は手放さないと、切り替えるたびにメモリに残りやすい）
function releaseImage(c) {
  if (c && c.img && typeof c.img.close === 'function') c.img.close();
}
async function setCharacter(name) {
  const cfg = config[name];
  if (!cfg) return;
  loadingName = name;
  if (cfg.type === 'vrm' || cfg.type === 'live2d') {
    try {
      const view = await getView(cfg.type);
      await view.load('mascot://custom/' + cfg.file.split('/').map(encodeURIComponent).join('/'));
      if (loadingName !== name) return;
      showModelCanvas(cfg.type);
      releaseImage(cur);
      cur = { name, cfg, model: true, view };
    } catch (err) {
      console.error('モデルを読み込めませんでした:', err);
      flash(t(cfg.type === 'live2d' ? 'msg.modelFailedLive2d' : 'msg.modelFailedVrm'));
      return;
    }
  } else {
    const bytes = await window.desk.getCharacterImage(name);
    if (!bytes || loadingName !== name) return; // 連続で切り替えたときは最後の1回だけ反映
    const next = await prepareCharacter(name, bytes);
    if (loadingName !== name) {
      next.img.close(); // 間に合わなかった方は、使わないのですぐ手放す
      return;
    }
    showModelCanvas(null);
    const prev = cur;
    cur = next;
    if (prev !== next) releaseImage(prev);
  }
  window.desk.characterShown(name);
  hop(); // 切り替えたら軽く跳ねる
}

// ---------- 音符のエフェクト（歌っている・聴いているとき） ----------
const notes = [];
let nextNote = 0;
function updateNotes(now, active, dt) {
  if (active && now > nextNote) {
    notes.push({
      x: (Math.random() - 0.5) * 0.7,
      y: 0,
      vx: (Math.random() - 0.5) * 12,
      vy: -(28 + Math.random() * 18),
      life: 0,
      max: 1.8 + Math.random() * 0.8,
      ch: Math.random() < 0.5 ? '♪' : '♫',
      hue: [200, 330, 45, 160][Math.floor(Math.random() * 4)],
    });
    nextNote = now + 450 + Math.random() * 600;
  }
  for (const n of notes) {
    n.life += dt;
    n.y += n.vy * dt;
    n.x += (n.vx * dt) / 100;
  }
  while (notes.length && notes[0].life > notes[0].max) notes.shift();
}
function drawNotes(headX, headY, width) {
  ctx.save();
  // 音符の大きさもウィンドウの大きさに合わせる
  ctx.font = `bold ${Math.round(Math.max(12, 22 * Math.min(1, W / 300)))}px "Segoe UI Symbol", "Yu Gothic UI", sans-serif`;
  ctx.textAlign = 'center';
  for (const n of notes) {
    const k = n.life / n.max;
    ctx.globalAlpha = k < 0.15 ? k / 0.15 : 1 - Math.max(0, (k - 0.6) / 0.4);
    ctx.fillStyle = `hsl(${n.hue} 70% 55%)`;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 3;
    const x = headX + n.x * width + Math.sin(n.life * 4) * 4;
    const y = headY + n.y;
    ctx.strokeText(n.ch, x, y);
    ctx.fillText(n.ch, x, y);
  }
  ctx.restore();
}

// ---------- アップデートのお知らせ（右上の「！」） ----------
// 新しい版の準備ができたら、キャラの右上に「！」を出して、ときどき驚く。「！」をクリックすると更新するか聞く
const badge = { version: null, since: 0, hit: null };
let nextUpdateSurprise = 0;
window.desk.onUpdateReady((version) => {
  const first = !badge.version;
  badge.version = version;
  if (!first) return;
  const now = performance.now();
  badge.since = now;
  nextUpdateSurprise = now + 40000 + Math.random() * 40000;
  if (!sources.length) {
    hop();
    startExpr('surprise', 1600);
  }
});
function drawBadge(x, y, r, now) {
  // 出てくるときはポンと弾んで、そのあとはゆっくりふわふわ
  const e = Math.min(1, (now - badge.since) / 450);
  const pop = e < 1 ? 1 + 0.7 * Math.sin(e * Math.PI) * (1 - e) - (1 - e) * (1 - e) : 1;
  const pulse = 1 + 0.07 * Math.sin(now / 260);
  const bob = Math.sin(now / 520) * r * 0.18;
  x = clamp(x, r + 3, W - r - 3);
  y = Math.max(r + 3, y) + bob;
  const rr = r * Math.max(0, pop) * pulse;
  badge.hit = { x, y, r: r + 4 };
  if (rr <= 0.5) return;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.25)';
  ctx.shadowBlur = rr * 0.5;
  ctx.shadowOffsetY = rr * 0.12;
  ctx.fillStyle = '#ff4d5e';
  ctx.beginPath();
  ctx.arc(x, y, rr, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = Math.max(1.5, rr * 0.16);
  ctx.strokeStyle = '#fff';
  ctx.stroke();
  // 「！」は文字ではなく図形で描く（フォントによって形や位置がずれないように）
  ctx.fillStyle = '#fff';
  const bw = rr * 0.26;
  ctx.beginPath();
  ctx.roundRect(x - bw / 2, y - rr * 0.58, bw, rr * 0.72, bw / 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y + rr * 0.42, bw * 0.62, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
function badgeRadius(kSize) {
  return Math.max(8, 12 * kSize);
}

// ---------- 音（再生と口パク） ----------
const actx = new AudioContext();
let sources = [];
let analyser = null;
const wave = new Float32Array(2048);

function stop() {
  for (const s of sources) {
    try {
      s.onended = null;
      s.stop();
    } catch {}
  }
  sources = [];
  analyser = null;
  currentSong = null;
}

async function play(song) {
  stop();
  await actx.resume();
  const mainBuf = await actx.decodeAudioData(toArrayBuffer(song.data));
  const main = actx.createBufferSource();
  main.buffer = mainBuf;
  main.connect(actx.destination);

  const an = actx.createAnalyser();
  an.fftSize = 2048;
  // 解析用の経路は音を出さない（音量0で出力に繋いで、解析だけ動かす）
  const mute = actx.createGain();
  mute.gain.value = 0;
  an.connect(mute).connect(actx.destination);

  let vocal = null;
  if (song.vocal) {
    // 歌だけの音源があれば、口パクはそちらに合わせる（伴奏に口が反応しない）
    const vBuf = await actx.decodeAudioData(toArrayBuffer(song.vocal));
    vocal = actx.createBufferSource();
    vocal.buffer = vBuf;
    vocal.connect(an);
  } else {
    main.connect(an);
  }

  const when = actx.currentTime + 0.05;
  main.start(when);
  if (vocal) vocal.start(when);
  sources = vocal ? [main, vocal] : [main];
  analyser = an;
  songMeter.peak = 0.05;
  currentSong = song.name;
  main.onended = () => {
    if (sources[0] === main) {
      sources = [];
      analyser = null;
      currentSong = null;
    }
  };
}

// ---------- 音の解析（音量と拍） ----------
// 曲ごとの音量差を吸収するため、直近の最大音量を基準に 0〜1 にする。
// 拍は低音（ベース・バスドラム）が急に強くなった瞬間で見つける。
function makeMeter() {
  return { peak: 0.05, bassAvg: 0, lastBeat: 0, freq: new Uint8Array(1024) };
}
const songMeter = makeMeter();
const listenMeter = makeMeter();

function analyze(an, m, now) {
  an.getFloatTimeDomainData(wave);
  let sum = 0;
  for (let i = 0; i < wave.length; i++) sum += wave[i] * wave[i];
  const rms = Math.sqrt(sum / wave.length);
  m.peak = Math.max(rms, m.peak * 0.997, 0.02);
  const level = rms < 0.008 ? 0 : clamp((rms / m.peak - 0.3) / 0.6, 0, 1);

  an.getByteFrequencyData(m.freq);
  const binHz = actx.sampleRate / an.fftSize;
  const hi = Math.max(2, Math.round(150 / binHz));
  let bass = 0;
  for (let i = 1; i <= hi; i++) bass += m.freq[i];
  bass /= hi;
  const beat = bass > 70 && bass > m.bassAvg * 1.18 && now - m.lastBeat > 280;
  if (beat) m.lastBeat = now;
  m.bassAvg = m.bassAvg * 0.94 + bass * 0.06;

  // 歌声のあたり（300〜3000Hz）の強さの「変化」を見る。
  // 伴奏はずっと鳴っているので、音量そのものだと口が開きっぱなしになる。
  // 声が出た瞬間に強くなる分だけを取り出して、ぱくぱくさせる。
  const v0 = Math.max(1, Math.round(300 / binHz));
  const v1 = Math.min(m.freq.length - 1, Math.round(3000 / binHz));
  let vocal = 0;
  for (let i = v0; i <= v1; i++) vocal += m.freq[i];
  vocal /= v1 - v0 + 1;
  m.vFast = (m.vFast || vocal) * 0.5 + vocal * 0.5;
  m.vSlow = (m.vSlow || vocal) * 0.97 + vocal * 0.03;
  const voice = rms < 0.008 ? 0 : clamp((m.vFast - m.vSlow * 0.97) / (m.vSlow * 0.18 + 2), 0, 1);
  return { rms, level, beat, voice };
}
const SILENT = { rms: 0, level: 0, beat: false, voice: 0 };

// ---------- 一緒に聴くモード（PCの音を拾う） ----------
let listenOn = false;
let listenStream = null;
let listenAn = null;
let nowPlaying = null; // Windows から届く曲名

async function startListen() {
  if (listenOn) return;
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    // 映像はいらないのですぐ止める（音だけ使う）
    stream.getVideoTracks().forEach((t) => t.stop());
    if (stream.getAudioTracks().length === 0) throw new Error('音声トラックがありません');
    await actx.resume();
    const src = actx.createMediaStreamSource(stream);
    const an = actx.createAnalyser();
    an.fftSize = 2048;
    an.smoothingTimeConstant = 0.3;
    const mute = actx.createGain();
    mute.gain.value = 0; // 拾った音をもう一度鳴らさない（エコー防止）
    src.connect(an);
    an.connect(mute).connect(actx.destination);
    listenStream = stream;
    listenAn = an;
    listenOn = true;
    flash(t('msg.listenOn'));
  } catch (err) {
    console.error('PCの音を拾えませんでした:', err);
    flash(t('msg.listenFailed'));
    window.desk.listenFailed();
  }
}

function stopListen() {
  if (listenStream) listenStream.getTracks().forEach((t) => t.stop());
  listenStream = null;
  listenAn = null;
  if (listenOn) flash(t('msg.listenOff'));
  listenOn = false;
  // 曲名は一緒に聴くモードと関係なく出すので、ここでは消さない
}

// 頭の上の吹き出し：自分の曲 > PCで流れている曲名 > 一時メッセージ
let flashText = null;
let flashUntil = 0;
function flash(text, ms = 2500) {
  flashText = text;
  flashUntil = performance.now() + ms;
}

// ---- 時間でひとこと（言う内容とタイミングは main.js が決める） ----
// 自分の曲を歌っているあいだは曲名が出ているので、言わない
window.desk.onComment((text) => {
  if (sources.length || power.paused) return;
  hop();
  startExpr('smile', 1800);
  // 長い文は横に流れるので、そのぶん長めに出しておく（頭で2秒止まる＋流れる時間）
  flash(text, Math.max(4500, 2600 + text.length * 260));
});
let currentSong = null;
function updateLabel(now) {
  let text = null;
  if (currentSong) text = '♪ ' + currentSong;
  else if (now < flashUntil) text = flashText;
  // Windows が「再生中」と言っていれば出す。PCのスピーカーから音が出ているかは見ない
  // （スマホで流している Spotify を PC から見ているとき（Spotify Connect など）は、PCから音が出ないため）
  else if (nowPlaying && nowPlaying.status === 'Playing' && nowPlaying.title) {
    text = '♪ ' + nowPlaying.title + (nowPlaying.artist ? ' / ' + nowPlaying.artist : '');
  }
  if (text) {
    if (marquee.text !== text) setMarqueeText(text);
    nowEl.classList.add('show');
    stepMarquee(now);
  } else {
    nowEl.classList.remove('show');
  }
}

// ---- 長い曲名を横に流す ----
// 枠に収まらないときだけ、「2秒止まる → 左へ流れる → 1周して頭に戻る」をくり返す。
// 文字を2つ並べておき、ちょうど1つ分ずらしたところで頭に戻すので、つなぎ目は見えない
const MARQUEE_PAUSE = 2000; // 頭で止まっている時間（ミリ秒）
const MARQUEE_SPEED = 32; // 流れる速さ（ピクセル／秒）
const marquee = { text: null, scroll: false, cycle: 0, start: 0 };
const marqueeTrack = nowEl.querySelector('.track');
const marqueeClip = nowEl.querySelector('.clip');
function setMarqueeText(text) {
  marquee.text = text;
  marqueeTrack.style.transform = '';
  marqueeTrack.replaceChildren(document.createTextNode(text));
  // 枠のいちばん広い幅（max-width）に収まるかで決める
  const maxW = parseFloat(getComputedStyle(nowEl).maxWidth) || W * 0.92;
  const pad = 24; // 左右の padding
  const textW = marqueeTrack.getBoundingClientRect().width;
  marquee.scroll = textW > maxW - pad;
  nowEl.classList.toggle('scroll', marquee.scroll);
  if (marquee.scroll) {
    const gap = document.createElement('span');
    gap.className = 'gap';
    marqueeTrack.append(gap, document.createTextNode(text));
    marquee.cycle = textW + gap.getBoundingClientRect().width;
    marqueeClip.style.width = `${maxW - pad}px`;
  } else {
    marqueeClip.style.width = '';
  }
  marquee.start = performance.now();
}
function stepMarquee(now) {
  if (!marquee.scroll) return;
  const moveMs = (marquee.cycle / MARQUEE_SPEED) * 1000;
  const t = (now - marquee.start) % (MARQUEE_PAUSE + moveMs);
  const x = t < MARQUEE_PAUSE ? 0 : ((t - MARQUEE_PAUSE) / 1000) * MARQUEE_SPEED;
  marqueeTrack.style.transform = `translateX(${-x.toFixed(1)}px)`;
  nowEl.classList.toggle('atstart', x === 0);
}

// ---------- 動きの状態 ----------
const st = {
  pose: spring(), // 0=待機 1=歌っている
  sway: spring(),
  mouth: spring(),
  happy: spring(),
  hop: spring(),
  lean: spring(),
  kick: spring(), // 拍で跳ねる力
};
let swayDir = 1;
let musicUntil = 0;
let nextBlink = performance.now() + 1500;
let blinkStart = -1;
let doubleBlink = false;
let hopUntil = 0;
let nextFidget = performance.now() + 15000;
let fidgetTarget = 0;
let fidgetUntil = 0;
let matrix = new DOMMatrix();

function hop() {
  hopUntil = performance.now() + 380;
}

// ---------- 表示の倍率（1 = いちばん大きい） ----------
const zoom = { x: 1, target: 1, min: 0.5 };
const base = { w: 0, h: 0 }; // 決めたウィンドウの大きさ
window.desk.onSetZoom((z) => {
  zoom.min = z.minZoom;
  zoom.target = clamp(z.zoom, zoom.min, 1);
});

// ---------- 待機中の表情 ----------
// 曲が流れていないときも、ときどき表情を変える（にっこり・ウインク・鼻歌・あくび）
// クリックされたときは、にっこり笑う
let expr = null; // { type, start, end }
let nextExpr = performance.now() + 6000;
let lastActive = performance.now(); // 最後に曲が流れた・触られた時刻（あくび用）
function startExpr(type, ms) {
  const now = performance.now();
  expr = { type, start: now, end: now + ms };
}
function pickIdleExpr(now) {
  if (expr && now < expr.end) return;
  expr = null;
  // 新しい版があるあいだは、ときどき驚いて知らせる
  if (badge.version && now > nextUpdateSurprise) {
    hop();
    startExpr('surprise', 1300);
    nextUpdateSurprise = now + 45000 + Math.random() * 45000;
    return;
  }
  if (now < nextExpr) return;
  const idleLong = now - lastActive > 60000;
  const r = Math.random();
  if (idleLong && r < 0.35) startExpr('yawn', 2600);
  else if (r < 0.45) startExpr('smile', 1400 + Math.random() * 900);
  else if (r < 0.65) startExpr('wink', 650);
  else startExpr('hum', 2200 + Math.random() * 1500);
  nextExpr = now + 8000 + Math.random() * 12000;
}
// 表情ごとの、目と口の状態
function exprState(now) {
  const s = { eyeL: 0, eyeR: 0, happy: 0, mouth: 0, round: false };
  if (!expr) return s;
  const e = (now - expr.start) / (expr.end - expr.start); // 0→1
  const inout = Math.min(1, e / 0.15, (1 - e) / 0.15); // 出だしと終わりをなめらかに
  if (expr.type === 'smile') {
    s.happy = inout;
    s.mouth = 0.45 * inout;
  } else if (expr.type === 'wink') {
    s.eyeR = Math.min(1, Math.sin(e * Math.PI) * 1.6);
    s.mouth = 0.2 * inout;
  } else if (expr.type === 'hum') {
    s.mouth = (0.12 + 0.18 * Math.abs(Math.sin((now - expr.start) / 160))) * inout;
  } else if (expr.type === 'yawn') {
    const k = Math.sin(e * Math.PI);
    s.eyeL = s.eyeR = Math.min(1, k * 1.4);
    s.mouth = k;
    s.round = true;
  } else if (expr.type === 'surprise') {
    s.mouth = 0.6 * inout;
    s.round = true;
  }
  return s;
}

// まばたきの閉じ具合（0=開 1=閉）。速く閉じて、ゆっくり開く。たまに2回続ける
function blinkAmount(now) {
  if (blinkStart < 0 && now > nextBlink) {
    blinkStart = now;
    doubleBlink = Math.random() < 0.2;
  }
  if (blinkStart < 0) return 0;
  const e = now - blinkStart;
  if (e < 0) return 0;
  if (e < 70) return e / 70;
  if (e < 100) return 1;
  if (e < 240) return 1 - (e - 100) / 140;
  if (doubleBlink) {
    doubleBlink = false;
    blinkStart = now + 60;
  } else {
    blinkStart = -1;
    nextBlink = now + 2200 + Math.random() * 3800;
  }
  return 0;
}

// ---------- まぶたと口を描き足す（画像の座標で描く） ----------
// 小さく表示しているときも線や口が見えるように、少しだけ太く・大きくする
let drawScale = 1;
function boost() {
  const shown = (cur.cfg.eyeRx || 15) * drawScale; // 画面上の目の半径（px）
  return clamp(6 / shown, 1, 1.8);
}

function drawEyes(amounts, happyShape) {
  const { cfg, skin } = cur;
  if (!cfg.eyes || !skin) return;
  const rx = cfg.eyeRx;
  const ry = cfg.eyeRy;
  const u = rx / 15; // 目の大きさに合わせた単位（高画質の子は目も大きい）
  cfg.eyes.forEach(([x, y], i) => {
    const amount = Array.isArray(amounts) ? amounts[i] : amounts;
    if (amount < 0.02) return;
    // 目の範囲だけ、上から肌色で覆う（＝まぶたが下りてくる）
    const top = y - ry - 2;
    const full = 2 * ry + 4;
    const lid = top + full * (amount >= 0.97 ? 1 : amount * 0.9);
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(x, y, rx + 1.5, ry + 1.5, 0, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = skin;
    ctx.fillRect(x - rx - 3, top, 2 * rx + 6, lid - top);
    ctx.restore();
    // まぶたの線
    ctx.strokeStyle = cfg.lash;
    ctx.lineWidth = 2 * u * boost();
    ctx.lineCap = 'round';
    ctx.beginPath();
    if (amount >= 0.97) {
      if (happyShape) {
        // にっこり目（∩）
        ctx.moveTo(x - rx * 0.8, y + 3 * u);
        ctx.quadraticCurveTo(x, y - 7 * u, x + rx * 0.8, y + 3 * u);
      } else {
        // 閉じた目（‿）
        ctx.moveTo(x - rx * 0.85, y + 1 * u);
        ctx.quadraticCurveTo(x, y + 6 * u, x + rx * 0.85, y + 1 * u);
      }
    } else {
      ctx.moveTo(x - rx, lid);
      ctx.quadraticCurveTo(x, lid + 2.5 * u, x + rx, lid);
    }
    ctx.stroke();
  });
}

// open: 開き具合 0〜1。round: あくび・びっくりの丸い口
function drawMouth(open, round) {
  if (open < 0.04 || !cur.cfg.mouth) return;
  // 小さすぎて口が顔からはみ出して見えるときは描かない
  if ((cur.cfg.eyeRx || 15) * drawScale < 2.5) return;
  const [mx, my] = cur.cfg.mouth;
  const u = (cur.cfg.eyeRx || 15) / 15;
  const k = u * boost();
  const rx = (round ? 1.6 + open * 2.6 : 1.8 + open * 1.8) * k;
  const ry = (round ? 1.2 + open * 4.2 : 0.8 + open * 3.4) * k;
  ctx.beginPath();
  ctx.ellipse(mx, my + ry * 0.35, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#a8455b';
  ctx.fill();
  ctx.strokeStyle = '#5b2a33';
  ctx.lineWidth = 0.9 * k;
  ctx.stroke();
}

// ---------- 省電力 ----------
// 見えないあいだ（隠した・全画面で隠れた）は、描くのも音の解析も休む。
// 見えていても、曲がなくて動きが少ないときは、描く回数を減らす（動きの計算は毎回して、描くのだけ間引く）
const IDLE_FPS = 30; // 曲がないときに描く回数（1秒あたり）
const BATTERY_IDLE_FPS = 20; // 電池で動いているときは、もう少し減らす
const power = { paused: false, battery: false };
function setPaused(paused) {
  if (power.paused === paused) return;
  power.paused = paused;
  // PCの音を拾うのも休む（許可はそのまま。戻ったらすぐ再開できる）
  if (listenStream) listenStream.getAudioTracks().forEach((t) => (t.enabled = !paused));
  if (paused) {
    // 自分の曲が流れているときは、音を止めないように AudioContext はそのまま
    if (!sources.length) actx.suspend().catch(() => {});
  } else {
    actx.resume().catch(() => {});
    frame.last = performance.now(); // 休んでいたあいだの時間で、動きが飛ばないように
  }
}
window.desk.onPower((info) => {
  if ('battery' in info) power.battery = !!info.battery;
  if ('paused' in info) setPaused(!!info.paused);
});
document.addEventListener('visibilitychange', () => setPaused(document.hidden));

// ---------- 毎フレームの描画 ----------
function frame(now) {
  requestAnimationFrame(frame);
  if (power.paused) return;
  // 前のフレームで動きが大きかった（曲・ドラッグ・拡大縮小）なら毎回描く。そうでなければ間引く
  const gap = frame.active ? 0 : 1000 / (power.battery ? BATTERY_IDLE_FPS : IDLE_FPS);
  const draw = now - (frame.drawn || 0) >= gap - 4;
  ctx = draw ? realCtx : skipCtx;
  if (draw) frame.drawn = now;
  frame.modelDt = frame.modelDt || 0;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!cur) return;

  const t = now / 1000;
  const singing = sources.length > 0;
  // 自分の曲を流しているときはその音、一緒に聴くモードならPCの音を解析する
  const a = singing && analyser ? analyze(analyser, songMeter, now)
    : listenOn && listenAn ? analyze(listenAn, listenMeter, now)
    : SILENT;
  const level = a.level;
  // 一緒に聴くモードで音楽が鳴っているか（少し粘らせて、曲間の一瞬の無音で止まらないように）
  if (!singing && listenOn && a.rms > 0.01) musicUntil = now + 1500;
  const grooving = !singing && listenOn && now < musicUntil;
  frame.active = singing || grooving || !!drag || Math.abs(zoom.target - zoom.x) > 0.002;
  updateLabel(now);

  // 拍が来たら、跳ねる力を足して、揺れる向きを反対にする
  if (a.beat) {
    st.kick.v += 0.9;
    swayDir = -swayDir;
  }
  const kick = Math.max(0, step(st.kick, 0, 0.18, 0.7));

  const p = step(st.pose, singing ? 1 : grooving ? 0.7 : 0, 0.05, 0.8);
  const breath = Math.sin(t * lerp(1.5, 2.6, p));

  // たまに体を少し傾ける（待機中の「くせ」）
  if (!singing && !grooving && now > nextFidget) {
    fidgetTarget = (Math.random() < 0.5 ? -1 : 1) * (1.5 + Math.random() * 1.5);
    fidgetUntil = now + 1200 + Math.random() * 1200;
    nextFidget = now + 12000 + Math.random() * 20000;
  }
  const lean = step(st.lean, now < fidgetUntil ? fidgetTarget : 0, 0.03, 0.85);

  // 揺れ：待機中はほんの少し。歌うときは一定のリズム＋拍、聴いているときは拍に合わせて左右に
  const beat = singing ? Math.max(0, Math.sin(t * 4.4)) : 0;
  const swayMusic = singing ? Math.sin(t * 2.2) * 2.6 : swayDir * 2.2;
  const swayTarget = lerp(Math.sin(t * 0.8) * 0.6, swayMusic, p) + lean;
  const sway = step(st.sway, swayTarget, 0.06, 0.8);

  // 拡大縮小：目標の倍率に向かって、なめらかに近づける
  zoom.x += (zoom.target - zoom.x) * 0.22;
  if (Math.abs(zoom.target - zoom.x) < 0.0005) zoom.x = zoom.target;

  // 動きの幅（ピクセル）は、表示の大きさに合わせて縮める
  // キャラの大きさは、ウィンドウの実際の大きさではなく決めた大きさ（base）で決める
  const BW = base.w || W, BH = base.h || H;
  const kSize = Math.min(1, BW / 300) * zoom.x;

  // ジャンプ（クリック・キャラ切替）
  let hopY = 0;
  if (now < hopUntil) {
    const k = 1 - (hopUntil - now) / 380;
    hopY = Math.sin(k * Math.PI) * 16 * kSize;
  }
  const hopS = step(st.hop, now < hopUntil ? 0 : 1, 0.2, 0.6); // 着地でつぶれて戻る
  const land = (1 - clamp(hopS, 0, 1.2)) * 0.06;

  const bounce = (p * beat * 4 + p * kick * 6) * kSize + hopY;
  const squash = p * (beat + kick * 0.8);
  const sx = 1 - breath * 0.004 + land * 0.6 + squash * 0.01;
  const sy = 1 + breath * 0.008 - land - squash * 0.015;

  // 待機中の表情（曲が流れているあいだはお休み）
  if (singing || grooving) {
    lastActive = now;
    if (expr && expr.type !== 'smile') expr = null;
  } else {
    pickIdleExpr(now);
  }
  const ex = exprState(now);

  // 目：まばたき＋にっこり目（歌っていて気持ちよさそうなとき・待機中の笑顔）
  const enjoying = (singing || grooving) && level > 0.25 && Math.sin(t * 0.8) > (singing ? 0.35 : 0.5);
  const hp = step(st.happy, enjoying || ex.happy > 0.5 ? 1 : 0, 0.12, 0.6);
  const b = blinkAmount(now);
  const happyOn = hp > 0.5;

  // 口：声の大きさに合わせて開く（開くのは速く、閉じるのは少しゆっくり）
  // 曲がないときは表情に合わせて、PCの曲（一緒に聴くモード）は歌声が出た瞬間に合わせて開く
  const mouthTarget = singing ? level : grooving ? Math.min(0.85, a.voice * 1.1) : ex.mouth;
  const m = step(st.mouth, mouthTarget, mouthTarget > st.mouth.x ? 0.45 : 0.25, 0.5);

  const dt = Math.min(0.05, (now - (frame.last || now)) / 1000);
  frame.last = now;
  updateNotes(now, singing || grooving, dt);

  // ---- 2D・3Dモデルの子 ----
  if (cur.model) {
    const view = cur.view;
    // モデルは描くときにまとめて時間を進める（間引いたフレームの分も足す）
    frame.modelDt += dt;
    if (!draw) return;
    const mdt = Math.min(0.1, frame.modelDt);
    frame.modelDt = 0;
    view.update(
      {
        w: W,
        h: H,
        dpr,
        zoom: zoom.x,
        footPad: 14 * Math.min(1, BW / 300),
        topPad: 30 * Math.min(1, BW / 300),
        bounce,
        sway,
        lean,
        breath,
        pose: p,
        nod: singing ? beat * 0.6 : kick * 0.5,
        look: st.lookX ? st.lookX.x : 0,
        eyeL: happyOn ? 0 : Math.max(b, ex.eyeL),
        eyeR: happyOn ? 0 : Math.max(b, ex.eyeR),
        happy: hp,
        mouth: clamp(m, 0, 1),
        round: ex.round && !singing,
      },
      mdt
    );
    if (notes.length) {
      const head = view.headPoint() || { x: W / 2, y: H * 0.2 };
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawNotes(head.x, Math.max(30, head.y), W * 0.6 * zoom.x);
    }
    if (badge.version) {
      const head = view.headPoint() || { x: W / 2, y: H * 0.2 };
      const r = badgeRadius(kSize);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawBadge(head.x + W * 0.22 * zoom.x, head.y - r * 1.2, r, now);
    }
    return;
  }

  // ---- 立ち絵（画像）の子 ----
  // 画像をウィンドウの下端に立たせる
  const img = cur.img;
  // 上下左右の余白（ジャンプ・音符・曲名の分）もウィンドウの大きさに合わせる
  const kWin = Math.min(1, BW / 300);
  const scale = Math.min((BW - 24 * kWin) / img.width, (BH - 46 * kWin) / img.height) * zoom.x;
  const footX = W / 2;
  const footY = H - 14 * kSize;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // 足元の影（ジャンプすると小さく薄く）
  ctx.save();
  ctx.globalAlpha = 0.18 * (1 - hopY / (40 * kSize));
  ctx.fillStyle = '#000';
  ctx.beginPath();
  ctx.ellipse(footX, footY - 2 * kSize, img.width * scale * 0.32 * (1 - hopY / (60 * kSize)), 5 * kSize, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.translate(footX, footY - bounce);
  ctx.rotate((sway * Math.PI) / 180);
  ctx.scale(scale * sx, scale * sy);
  ctx.translate(-img.width / 2, -img.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0);
  matrix = ctx.getTransform();
  drawScale = scale * Math.min(sx, sy);

  drawEyes(happyOn ? 1 : [Math.max(b, ex.eyeL), Math.max(b, ex.eyeR)], happyOn);
  drawMouth(clamp(m, 0, 1), ex.round && !singing);

  // 音符：頭のあたりから浮かんで消える（目や口が動かない子でも、歌っているのが分かるように）
  if (notes.length) {
    const head = matrix.transformPoint(new DOMPoint(img.width / 2, img.height * 0.12));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawNotes(head.x / dpr, Math.max(30, head.y / dpr), img.width * scale);
  }
  // アップデートの「！」：キャラの右上
  if (badge.version) {
    const corner = matrix.transformPoint(new DOMPoint(img.width * 0.9, img.height * 0.06));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawBadge(corner.x / dpr, corner.y / dpr, badgeRadius(kSize), now);
  }
}
requestAnimationFrame(frame);

// ---------- マウス操作 ----------
// キャラの上だけクリックを受け付け、透明な部分は下のウィンドウに通す
let ignoring = true;
function onBadge(clientX, clientY) {
  const b = badge.version && badge.hit;
  return !!b && Math.hypot(clientX - b.x, clientY - b.y) <= b.r;
}
function hitTest(clientX, clientY) {
  if (!cur) return false;
  if (onBadge(clientX, clientY)) return true;
  if (cur.model) return cur.view.hit(clientX, clientY, dpr);
  const pt = matrix.inverse().transformPoint(new DOMPoint(clientX * dpr, clientY * dpr));
  const x = Math.floor(pt.x);
  const y = Math.floor(pt.y);
  if (x < 0 || y < 0 || x >= cur.img.width || y >= cur.img.height) return false;
  return cur.alpha[y * cur.img.width + x] > 16;
}
function setIgnore(v) {
  if (v !== ignoring) {
    ignoring = v;
    window.desk.setIgnore(v);
  }
}

let drag = null;
window.addEventListener('mousemove', (e) => {
  if (drag) {
    const dx = e.screenX - drag.x;
    const dy = e.screenY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 0) {
      if (Math.abs(e.screenX - drag.sx) + Math.abs(e.screenY - drag.sy) > 4) drag.moved = true;
      window.desk.moveBy(dx, dy);
      drag.x = e.screenX;
      drag.y = e.screenY;
    }
    return;
  }
  setIgnore(!hitTest(e.clientX, e.clientY));
});
window.addEventListener('mouseleave', () => {
  if (!drag) setIgnore(true);
});
window.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !hitTest(e.clientX, e.clientY)) return;
  drag = { x: e.screenX, y: e.screenY, sx: e.screenX, sy: e.screenY, moved: false, badge: onBadge(e.clientX, e.clientY) };
});
window.addEventListener('mouseup', (e) => {
  if (e.button !== 0 || !drag) return;
  const clicked = !drag.moved;
  const onB = drag.badge;
  drag = null;
  if (clicked && onB) {
    // 「！」をクリック：更新するか聞く
    window.desk.updateClick();
  } else if (clicked) {
    // クリックするとぴょんと跳ねて、にっこり笑う
    hop();
    lastActive = performance.now();
    if (!sources.length) startExpr(Math.random() < 0.25 ? 'surprise' : 'smile', 1200);
  }
  setIgnore(!hitTest(e.clientX, e.clientY));
});
// キャラの上でマウスホイール：上に回すと大きく、下に回すと小さく
window.addEventListener(
  'wheel',
  (e) => {
    if (!hitTest(e.clientX, e.clientY)) return;
    e.preventDefault();
    // 画面側ですぐ目標を変える（なめらかに追いかける）。保存はメインに任せる
    const steps = clamp(-e.deltaY / 100, -3, 3);
    zoom.target = clamp(zoom.target * Math.pow(1.06, steps), zoom.min, 1);
    window.desk.zoomChanged(zoom.target);
  },
  { passive: false }
);

window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  window.desk.showMenu();
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') stop();
});

// ---------- メインプロセスとのやりとり ----------
window.desk.onPlay((song) => play(song).catch((err) => console.error('再生できません:', err)));
window.desk.onStop(stop);
// 言語を切り替えたら、吹き出しの文言も切り替える（t() は i18n-renderer.js）
window.i18n.onChange((pack) => applyI18n(pack));

// ダブルクリック：自分で流している曲なら止める。そうでなければ、PCで流れている曲（Spotify・YouTube など）の再生・一時停止を切り替える
window.addEventListener('dblclick', (e) => {
  if (e.button !== 0 || !hitTest(e.clientX, e.clientY) || onBadge(e.clientX, e.clientY)) return;
  if (sources.length) {
    stop();
    flash(t('msg.stopped'));
  } else {
    window.desk.media('toggle');
  }
});
// キャラが変わるときは設定を読み直す（自分のキャラを追加・直したときに、新しい設定を使うため）
window.desk.onSetCharacter(async (name) => {
  try {
    config = (await window.desk.getCharacters()).config;
  } catch {}
  setCharacter(name);
});
window.desk.onNowPlaying((info) => {
  nowPlaying = info;
});

(async () => {
  const res = await window.desk.getCharacters();
  config = res.config;
  zoom.x = zoom.target = res.zoom || 1;
  if (res.base) { base.w = res.base.w; base.h = res.base.h; }
  zoom.min = res.minZoom || 0.5;
  await setCharacter(res.current);
  window.desk.ready();
})();
