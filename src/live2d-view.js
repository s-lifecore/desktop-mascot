// 2Dモデル（Live2D Cubism 3/4）を表示して動かす部品。
// esbuild で vendor/live2d-view.js にまとめ、画面側から window.MascotLive2D として使う。
// Live2D 社の「Cubism Core」（live2dcubismcore.min.js）を先に読み込んでおく必要がある。
import * as PIXI from 'pixi.js';
import { install as installUnsafeEval } from '@pixi/unsafe-eval';
import { Live2DModel } from 'pixi-live2d-display/cubism4';

// アプリの安全設定（eval を使わせない）のままで PIXI を動かすための部品
installUnsafeEval(PIXI);

window.PIXI = PIXI;
Live2DModel.registerTicker(PIXI.Ticker);

export function createLive2dView(canvas, dpr) {
  const app = new PIXI.Application({
    view: canvas,
    backgroundAlpha: 0,
    autoStart: false,
    antialias: true,
    resolution: dpr,
    autoDensity: false,
    preserveDrawingBuffer: true, // クリック判定で、描いた絵の透明度を読むため
  });

  let model = null;
  let baseW = 1, baseH = 1;
  let w = 0, h = 0;
  const p = { mouth: 0, form: 0, eyeL: 1, eyeR: 1, smile: 0, angleX: 0, angleZ: 0, body: 0 };

  async function load(url) {
    const m = await Live2DModel.from(url, { autoInteract: false, autoUpdate: false });
    if (model) {
      app.stage.removeChild(model);
      // テクスチャも一緒に消さないと、モデルを替えるたびに GPU のメモリにたまる
      model.destroy({ children: true, texture: true, baseTexture: true });
    }
    model = m;
    m.anchor.set(0.5, 1); // 足元（下のまん中）を基準にする
    app.stage.addChild(m);
    baseW = m.width / m.scale.x;
    baseH = m.height / m.scale.y;
    // モデル自身の動き（まばたき・モーション）のあとで、口や目の値を上書きする
    m.internalModel.on('beforeModelUpdate', () => {
      const cm = m.internalModel.coreModel;
      const set = (id, v) => {
        try {
          cm.setParameterValueById(id, v);
        } catch {}
      };
      set('ParamMouthOpenY', p.mouth);
      set('ParamMouthForm', p.form);
      set('ParamEyeLOpen', p.eyeL);
      set('ParamEyeROpen', p.eyeR);
      set('ParamEyeLSmile', p.smile);
      set('ParamEyeRSmile', p.smile);
      set('ParamAngleX', p.angleX);
      set('ParamAngleZ', p.angleZ);
      set('ParamBodyAngleX', p.body);
    });
    return { width: baseW, height: baseH };
  }

  function update(s, dt) {
    if (!model) return;
    if (s.w !== w || s.h !== h) {
      w = s.w;
      h = s.h;
      app.renderer.resize(w, h);
    }
    const k = Math.min((w * 0.94) / baseW, (h - s.footPad - s.topPad) / baseH) * s.zoom;
    model.scale.set(k);
    model.position.set(w / 2, h - s.footPad - s.bounce);
    model.rotation = (s.sway * Math.PI) / 180 * 0.5;

    // 目：開き具合（1=開いている）。にっこりのときは目を細める
    p.eyeL = Math.max(0, 1 - Math.max(s.eyeL, s.happy));
    p.eyeR = Math.max(0, 1 - Math.max(s.eyeR, s.happy));
    p.smile = s.happy;
    p.mouth = s.round ? s.mouth * 0.9 : s.mouth;
    p.form = s.round ? -0.5 : 0.3 + s.happy * 0.7;
    p.angleX = s.look * 6;
    p.angleZ = -s.sway * 3 + s.lean * 2;
    p.body = -s.sway * 2;

    model.update(dt * 1000);
    app.render();
  }

  function hit(x, y, d) {
    const gl = app.renderer.gl;
    const px = new Uint8Array(4);
    gl.readPixels(Math.round(x * d), Math.round(gl.drawingBufferHeight - y * d), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px[3] > 20;
  }

  function headPoint() {
    if (!model) return null;
    const b = model.getBounds();
    return { x: b.x + b.width / 2, y: b.y + b.height * 0.05 };
  }

  function dispose() {
    if (model) {
      app.stage.removeChild(model);
      model.destroy({ children: true, texture: true, baseTexture: true });
      model = null;
    }
    app.render();
  }

  return { load, update, hit, headPoint, dispose };
}

window.MascotLive2D = { createLive2dView };
