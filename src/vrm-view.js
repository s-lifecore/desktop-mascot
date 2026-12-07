// 3Dモデル（VRM）を表示して動かす部品。
// esbuild で vendor/vrm-view.js にまとめ、画面側から window.MascotVRM として使う。
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';

export function createVrmView(canvas) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    preserveDrawingBuffer: true, // クリック判定で、描いた絵の透明度を読むため
  });
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(18, 1, 0.05, 50);
  scene.add(new THREE.AmbientLight(0xffffff, 1.1));
  const light = new THREE.DirectionalLight(0xffffff, 1.5);
  light.position.set(0.4, 1.2, 1.6);
  scene.add(light);

  const root = new THREE.Group(); // 揺れ・跳ね・拡大縮小をこのグループにかける
  scene.add(root);
  const lookTarget = new THREE.Object3D();
  scene.add(lookTarget);

  let vrm = null;
  let height = 1.5;
  let width = 0.6;
  let bones = {};
  let w = 1, h = 1;

  async function load(url) {
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));
    const gltf = await loader.loadAsync(url);
    const v = gltf.userData.vrm;
    if (!v) throw new Error('VRM のファイルではありません');
    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    if (VRMUtils.combineSkeletons) VRMUtils.combineSkeletons(gltf.scene);
    VRMUtils.rotateVRM0(v); // 古い形式（VRM0）のモデルも正面を向かせる
    if (vrm) {
      root.remove(vrm.scene);
      VRMUtils.deepDispose(vrm.scene);
    }
    vrm = v;
    root.add(v.scene);
    v.scene.traverse((o) => (o.frustumCulled = false));

    const hb = v.humanoid;
    const bone = (n) => hb.getNormalizedBoneNode(n);
    bones = {
      hips: bone('hips'),
      spine: bone('spine'),
      chest: bone('chest') || bone('upperChest'),
      neck: bone('neck'),
      head: bone('head'),
      lUpper: bone('leftUpperArm'),
      rUpper: bone('rightUpperArm'),
      lLower: bone('leftLowerArm'),
      rLower: bone('rightLowerArm'),
    };
    // Tポーズのままだと不自然なので、腕を下ろしてから大きさを測る（広げた腕の幅で小さく映らないように）
    if (bones.lUpper) bones.lUpper.rotation.z = -1.15;
    if (bones.rUpper) bones.rUpper.rotation.z = 1.15;
    v.update(0);
    v.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(v.scene);
    height = Math.max(0.3, box.max.y - Math.min(0, box.min.y));
    width = Math.max(0.2, box.max.x - box.min.x);
    if (v.lookAt) v.lookAt.target = lookTarget;
    return { height, width };
  }

  const ex = (name, value) => {
    const em = vrm && vrm.expressionManager;
    if (em && em.getExpression(name)) em.setValue(name, value);
  };

  // s: 画面側で計算した動きの値
  function update(s, dt) {
    if (!vrm) return;
    if (s.w !== w || s.h !== h) {
      w = s.w;
      h = s.h;
      renderer.setPixelRatio(s.dpr);
      renderer.setSize(w, h, false);
    }
    // 全身が入るようにカメラを置く（足元は画面の下端の少し上）
    const fov = (camera.fov * Math.PI) / 180;
    camera.aspect = w / h;
    // 縦は全身＋少し余白。横に広いモデル（スカート・羽など）も入るようにする
    const visH = Math.max(height * 1.06, (width * 1.1 * h) / w);
    const dist = visH / 2 / Math.tan(fov / 2);
    const padBottom = (s.footPad / h) * visH;
    camera.position.set(0, visH / 2 - padBottom, dist);
    camera.lookAt(0, visH / 2 - padBottom, 0);
    camera.updateProjectionMatrix();

    // 拡大縮小は足元を中心に。跳ねはピクセルを世界の長さに直す
    const perPx = visH / h;
    root.scale.setScalar(s.zoom);
    root.position.set(0, s.bounce * perPx, 0);
    root.rotation.z = (-s.sway * Math.PI) / 180;

    // 呼吸・首かしげ・腕
    if (bones.chest) bones.chest.rotation.x = s.breath * 0.015;
    if (bones.head) {
      bones.head.rotation.z = (-s.sway * Math.PI) / 180 * 0.8 + s.lean * 0.02;
      bones.head.rotation.x = s.nod * 0.12;
    }
    const armDown = 1.15 - s.pose * 0.35; // 歌うときは少し腕を上げる
    if (bones.lUpper) bones.lUpper.rotation.z = -armDown;
    if (bones.rUpper) bones.rUpper.rotation.z = armDown;
    if (bones.lLower) bones.lLower.rotation.z = -0.15 - s.pose * 0.5;
    if (bones.rLower) bones.rLower.rotation.z = 0.15 + s.pose * 0.5;

    // 視線
    lookTarget.position.set(s.look * 0.15, height * 0.9, 2);

    // 表情（モデルにある表情だけ使う）
    ex('blinkLeft', s.eyeL);
    ex('blinkRight', s.eyeR);
    ex('happy', s.happy * 0.8);
    ex('aa', s.round ? s.mouth * 0.5 : s.mouth);
    ex('oh', s.round ? s.mouth * 0.9 : 0);

    vrm.update(dt);
    renderer.render(scene, camera);
  }

  // クリック判定：その場所に絵があるか（css ピクセル）
  function hit(x, y, dpr) {
    const gl = renderer.getContext();
    const px = new Uint8Array(4);
    gl.readPixels(Math.round(x * dpr), Math.round(gl.drawingBufferHeight - y * dpr), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px[3] > 20;
  }

  // 頭の上（音符を出す位置）を画面の座標で
  function headPoint() {
    if (!vrm || !bones.head) return null;
    const p = new THREE.Vector3();
    bones.head.getWorldPosition(p);
    p.y += height * 0.12 * root.scale.y;
    p.project(camera);
    return { x: ((p.x + 1) / 2) * w, y: ((1 - p.y) / 2) * h };
  }

  function dispose() {
    if (vrm) {
      root.remove(vrm.scene);
      VRMUtils.deepDispose(vrm.scene);
      vrm = null;
    }
    renderer.clear();
  }

  return { load, update, hit, headPoint, dispose };
}

window.MascotVRM = { createVrmView };
