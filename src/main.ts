import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import GUI from 'lil-gui';
import { buildLayout, defaultParams, planeToNdc, type CameraSpec, type Polyline } from './layout.ts';
import * as S from './shaders.ts';
const { GUST_SLOTS } = S;

// ---------- 常量：镜头、色板 ----------

// 可用 ?pitch=75&fov=50 临时改镜头做对比
const query = new URLSearchParams(location.search);
const CAM: CameraSpec = {
  height: 1.2,
  pitchDeg: Number(query.get('pitch') ?? 60),
  fovYDeg: Number(query.get('fov') ?? 55),
  aspect: 16 / 9,
};
const CANOPY_Y = 6;
const BRANCH_Y = CANOPY_Y - 0.12; // 枝条在砖块下方，离镜头更近

const PALETTE = {
  sunCore: '#FFFDF2',
  skyNear: '#F4F1CF',
  skyFar: '#DFECE0',
  // 最暗 → 透亮，全程暖黄绿。“厚”和“最暗”两档只出现在枝条两侧
  brick: ['#4A6A33', '#68893F', '#8CAD52', '#AFC865', '#D3E08A'],
  warm: '#D3E08A',
  thinnest: '#EEF2C2', // “极薄”：只给叶影亮处且有明显倾角的砖
  branch: '#30422C',
  /** 枝梢往砖里渗的墨色（× 1.6），沿用原来枝条的颜色，不跟着枝条换 */
  branchBleed: '#16261C',
  branchDeep: '#223120',
  branchLightA: '#3E5636',
  branchLightB: '#4B653E',
  glowTint: '#FFF1C4',
};

/** 直接取 sRGB 数值，不经过 three 的颜色管理。 */
function rgb(hex: string): THREE.Vector3 {
  const n = parseInt(hex.slice(1), 16);
  return new THREE.Vector3(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

const params = {
  archDeg: 35,
  chaos: 0.5,
  bloom: true,
  bloomStrength: 0.3,
  /** 光芒强度（屏幕空间，跟辉光一起开关） */
  rays: 0.22,
  /** 微尘的不透明度，0 = 关 */
  dust: 0.9,
  /** 胶片颗粒、暗角 */
  film: 0.035,
  vignette: 0.16,
  /** 太阳缓慢漂移的幅度（NDC） */
  sunDrift: 0.03,
  /** 风的整体缩放（以后是用户的“风”滑杆）。接节奏时的档位：微风 0.1～0.3，大风 0.9～1.3 */
  wind: 1,
  /** 波扫过画面要多久（秒） */
  waveSweep: 5.2,
  /** 枝梢比枝干晚多少（秒） */
  tipLag: 0.5,
  /** 枝叶一起下坠（整树同步、随离入口距离线性）：大风（强度 1）时最远处沉多少（米）、整体平移占比、比叶子晚（秒）、受风保持（秒） */
  droopM: 0.65,
  droopRoot: 0,
  /** 支点离主干起点多远（占最远距离）。0.08 ≈ 主干进画面的地方 */
  droopPivot: 0.08,
  droopLag: 0.5,
  droopHold: 2.5,
  /** 快探：时长（秒）、幅度（占总下沉）；之后顿多久（秒） */
  droopProbeT: 0.8,
  droopProbe: 0.2,
  droopPause: 0.2,
  /** 慢压、抬回的时间常数（秒）；小晃动频率（Hz）和幅度（占下沉量的比例） */
  droopDown: 1.7,
  droopUp: 1.5,
  droopSwayHz: 0.4,
  droopSway: 0.15,
  /** 枝梢多弯：最远处比线性多出的比例（0.5 → 根部 1、中部 1.1、边缘 1.5）、指数；末段持平的起点（1 = 不持平，0.83 = 最后六分之一持平） */
  droopTip: 1.28,
  droopTipPow: 2.3,
  droopFlat: 1,
  /** 风止后小晃动顺着摆下去的衰减时间（秒） */
  droopAfterDecay: 4.9,
  /** 摆动频率（Hz）、衰减时间（秒）、起振时间（秒） */
  swingHz: 1.1,
  swingDecay: 2.8,
  swingRise: 0.7,
  /** 几何增益：最软的砖的最大摆角（度） */
  geoDeg: 25,
  /** 明暗增益（0.15 = 15%） */
  lumGain: 0.225,
  /** 截图时把时间定住，保证每次出图一致 */
  frozenTime: null as number | null,
};

// ---------- 场景时钟：页面不可见时停住，回来接着走 ----------

let pausedMs = 0;
/** 场景时间（秒）。阵风、铺平、下坠、鼠标起风全用它，所以切走再回来不会跳 */
const clockNow = () => (performance.now() - pausedMs) / 1000;
/** 着色器里的时间按这个周期回绕，免得单精度浮点数跑久了失准（JS 这边一直用双精度） */
const TIME_WRAP = 3600;

// ---------- 渲染器、镜头 ----------

const canvas = document.getElementById('stage') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
renderer.autoClear = true;

const camera = new THREE.PerspectiveCamera(CAM.fovYDeg, CAM.aspect, 0.5, 60);
camera.position.set(0, CAM.height, 0);
{
  const p = THREE.MathUtils.degToRad(CAM.pitchDeg);
  camera.lookAt(0, CAM.height + Math.sin(p), -Math.cos(p));
}
const scene = new THREE.Scene();
// 太阳的两个候选位置：画面外一点（默认）、留白里面
const SUN_OUT: [number, number] = [-0.92, -1.08];
const SUN_IN: [number, number] = [-0.7, -0.58];
/** 太阳的基准位置；实际位置 = 基准 + 缓慢漂移，每帧在 render() 里算 */
const sunBase = new THREE.Vector2(...SUN_OUT);
const sunNdc = new THREE.Vector2(...SUN_OUT);
const shared = {
  uMask: { value: 0 },
  uSun: { value: sunNdc },
  uAspect: { value: CAM.aspect },
  uWrap: { value: TIME_WRAP },
  uRayPh: { value: new THREE.Vector2() },
  uDrift: { value: new THREE.Vector2() },
};

// ---------- 天空 ----------

{
  const mat = new THREE.ShaderMaterial({
    vertexShader: S.skyVert,
    fragmentShader: S.skyFrag,
    uniforms: {
      ...shared,
      uCore: { value: rgb(PALETTE.sunCore) },
      uNear: { value: rgb(PALETTE.skyNear) },
      uFar: { value: rgb(PALETTE.skyFar) },
    },
    depthTest: false,
    depthWrite: false,
  });
  const sky = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  scene.add(sky);
}

// ---------- 砖块 ----------

// 可用 ?side=0.37 临时改砖的边长做对比。厚度场和高度场的尺度按米定，不跟着砖变
const SIDE = Number(query.get('side') ?? defaultParams.side);
const layout = buildLayout({ ...defaultParams, side: SIDE }, CAM, CANOPY_Y - CAM.height);
if (import.meta.env.DEV) console.info('[layout]', layout.stats);

const brickUniforms = {
  ...shared,
  uArch: { value: 0 },
  uChaos: { value: 1 },
  uChaosSlope: { value: 10 },
  uY0: { value: CANOPY_Y },
  uScale: { value: 1.005 },
  uC0: { value: rgb(PALETTE.brick[0]) },
  uC1: { value: rgb(PALETTE.brick[1]) },
  uC2: { value: rgb(PALETTE.brick[2]) },
  uC3: { value: rgb(PALETTE.brick[3]) },
  uC4: { value: rgb(PALETTE.brick[4]) },
  uWarm: { value: rgb(PALETTE.warm) },
  uTiltGain: { value: 0.45 },
  uWash: { value: 0.25 },
  uGrain: { value: 0.025 },
  uShade: { value: 0.09 },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSide: { value: SIDE },
  uShadeTilt: { value: 0.25 },
  uTime: { value: 0 },
  uDebug: { value: 0 },
  uC5: { value: rgb(PALETTE.thinnest) },
  uThick: { value: null as THREE.Texture | null },
  uThickRect: { value: new THREE.Vector4() },
  uSunGain: { value: 0.14 },
  uBleed: { value: 0.3 },
  uShadeThin: { value: 1.2 },
  uClump: { value: 1.0 },
  uThickLo: { value: 0.28 },
  uThickHi: { value: 1.0 },
  uThickContrast: { value: 0.25 },
  uBranchCol: { value: rgb(PALETTE.branchBleed) },
  uJitGain: { value: 0.15 },
  uGust: { value: Array.from({ length: GUST_SLOTS }, () => new THREE.Vector4(-1, 0, 1, 0)) },
  uGustS: { value: Array.from({ length: GUST_SLOTS }, () => new THREE.Vector2(0, 1)) },
  uTipLag: { value: 0.5 },
  uStir: { value: Array.from({ length: S.STIR_SLOTS }, () => new THREE.Vector4(0, 0, -1, 0)) },
  uStirDir: { value: Array.from({ length: S.STIR_SLOTS }, () => new THREE.Vector2(1, 0)) },
  uStirShape: { value: new THREE.Vector2(1, 0.25) },
  uStirFade: { value: 1 },
  uWindAmt: { value: 1 },
  uDroopRoot: { value: new THREE.Vector4() },
  uDroopA: { value: new THREE.Vector4() },
  uDroopB: { value: new THREE.Vector4() },
  uDroopC: { value: new THREE.Vector4() },
  uDroopD: { value: new THREE.Vector4() },
  uDroopE: { value: new THREE.Vector4() },
  uDroopBricks: { value: 1 },
  uSwing: { value: new THREE.Vector3() },
  uGeo: { value: 0 },
  uSoftMin: { value: 0.75 },
  uGeoRand: { value: 0.82 },
  uLum: { value: 0 },
  uLumRand: { value: 0.6 },
  uSlide: { value: 0.01 },
  uDirGain: { value: 0.08 },
  uAnalysis: { value: 0 },
  uKappaEdge: { value: 1 },
  uBox: { value: [new THREE.Vector4(), new THREE.Vector4()] },
  uBoxA: { value: new THREE.Vector2() },
};

// 解析层：开关带渐入渐出
let gridMesh: THREE.LineSegments | null = null;
const ANALYSIS = { on: false, fadeIn: 0.8, fadeOut: 0.6, gridAlpha: 0.32 };
let analysisLast = clockNow();
/** 鼠标框出的两个范围（NDC）。新框渐入时旧框渐出；点一下全部渐出 */
const boxes = [
  { rect: new THREE.Vector4(), a: 0, on: false },
  { rect: new THREE.Vector4(), a: 0, on: false },
];
let boxCur = 0;
const fadeTo = (v: number, on: boolean, dt: number) =>
  on ? Math.min(1, v + dt / ANALYSIS.fadeIn) : Math.max(0, v - dt / ANALYSIS.fadeOut);
function stepAnalysis(now: number) {
  const dt = Math.min(0.1, now - analysisLast);
  analysisLast = now;
  const u = brickUniforms.uAnalysis;
  u.value = fadeTo(u.value, ANALYSIS.on, dt);
  boxes.forEach((b, i) => {
    b.a = fadeTo(b.a, b.on, dt);
    brickUniforms.uBox.value[i].copy(b.rect);
  });
  brickUniforms.uBoxA.value.set(boxes[0].a, boxes[1].a);
}
const analysisVisible = () => brickUniforms.uAnalysis.value > 0 || boxes.some((b) => b.a > 0);

{
  const t = layout.thickTex;
  const tex = new THREE.DataTexture(t.data, t.size, t.size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  brickUniforms.uThick.value = tex;
  brickUniforms.uThickRect.value.set(t.minX, t.minZ, 1 / (t.maxX - t.minX), 1 / (t.maxZ - t.minZ));

  const s = layout.side;
  const rowH = (s * Math.sqrt(3)) / 2;
  const geo = new THREE.BufferGeometry();
  // 正放的三角形，重心在原点；倒放的由实例的朝向 -1 翻过去
  geo.setAttribute(
    'position',
    new THREE.BufferAttribute(
      new Float32Array([-s / 2, 0, -rowH / 3, s / 2, 0, -rowH / 3, 0, 0, (2 * rowH) / 3]),
      3,
    ),
  );
  geo.setAttribute('aBary', new THREE.BufferAttribute(new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), 3));
  const aCell = new THREE.InstancedBufferAttribute(layout.cell, 4);
  const aSurf = new THREE.InstancedBufferAttribute(layout.surf, 3);
  geo.setAttribute('aCell', aCell);
  geo.setAttribute('aSurf', aSurf);
  geo.setAttribute('aRand', new THREE.InstancedBufferAttribute(layout.rand, 4));
  geo.setAttribute('aJit', new THREE.InstancedBufferAttribute(layout.jitter, 2));
  geo.setAttribute('aSoft', new THREE.InstancedBufferAttribute(layout.soft, 2));
  const mat = new THREE.ShaderMaterial({
    vertexShader: S.brickVert,
    fragmentShader: S.brickFrag,
    uniforms: brickUniforms,
    side: THREE.DoubleSide,
  });
  const bricks = new THREE.InstancedMesh(geo, mat, layout.count);
  bricks.frustumCulled = false;
  scene.add(bricks);

  // 解析层的格子线：同一个三角形的三条边，和砖共用实例属性
  const p = geo.getAttribute('position').array as Float32Array;
  const e = [0, 1, 1, 2, 2, 0].flatMap((k) => [p[k * 3], p[k * 3 + 1], p[k * 3 + 2]]);
  const gGeo = new THREE.InstancedBufferGeometry();
  gGeo.setAttribute('position', new THREE.Float32BufferAttribute(e, 3));
  gGeo.setAttribute('aCell', aCell);
  gGeo.setAttribute('aSurf', aSurf);
  gGeo.instanceCount = layout.count;
  gridMesh = new THREE.LineSegments(
    gGeo,
    new THREE.ShaderMaterial({
      vertexShader: S.gridVert,
      fragmentShader: S.gridFrag,
      // 抬高、下坠、渐变全部和砖共用同一组 uniform 对象
      uniforms: { ...brickUniforms, uGridAlpha: { value: ANALYSIS.gridAlpha } },
      transparent: true,
      depthTest: false,
      depthWrite: false,
    }),
  );
  gridMesh.frustumCulled = false;
  gridMesh.renderOrder = 5;   // 在砖之上、枝条剪影之下
  gridMesh.visible = false;
  scene.add(gridMesh);
}

// ---------- 枝条剪影 ----------

let branchMesh: THREE.Mesh | null = null;
const branchUniforms = {
  ...shared,
  uColor: { value: rgb(PALETTE.branch) },
  uSide: { value: SIDE },
  uTipFade: { value: 1 },
  uDeep: { value: rgb(PALETTE.branchDeep) },
  uLightA: { value: rgb(PALETTE.branchLightA) },
  uLightB: { value: rgb(PALETTE.branchLightB) },
  uMottle: { value: 0.29 },
  uMottleScale: { value: 0.13 },
  uMottleW: { value: new THREE.Vector2(0.02, 0.06) },
  // 深块、亮斑外圈、亮斑内圈的阈值（深块设 0 = 不要深块）
  uMottleCut: { value: new THREE.Vector3(0.42, 0.68, 0.7) },
  uMottleWarp: { value: 0.7 },
  uFacet: { value: 1 },
  uFacetScale: { value: 1 },
  uFacetLine: { value: 0.45 },
  // 下坠和砖共用同一组 uniform 对象
  uGust: brickUniforms.uGust,
  uGustS: brickUniforms.uGustS,
  uWindAmt: brickUniforms.uWindAmt,
  uDroopRoot: brickUniforms.uDroopRoot,
  uDroopA: brickUniforms.uDroopA,
  uDroopB: brickUniforms.uDroopB,
  uDroopC: brickUniforms.uDroopC,
  uDroopD: brickUniforms.uDroopD,
  uDroopE: brickUniforms.uDroopE,
};

/**
 * 枝条的剪影：每一节是一个直边的梯形（各用自己的法向，不做平滑），
 * 折点上补一个小八边形把缺口填上。轮廓全是直线和棱角。
 */
function ribbonGeometry(branches: Polyline[], y: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const fade: number[] = [];
  const width: number[] = [];
  const idx: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[], fa: number, fb: number, wa: number, wb: number) => {
    const k = pos.length / 3;
    fade.push(fa, fa, fb, fb);
    width.push(wa, wa, wb, wb);
    pos.push(a[0], y, a[1], b[0], y, b[1], c[0], y, c[1], d[0], y, d[1]);
    idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
  };
  for (const pl of branches) {
    for (let i = 0; i < pl.length - 1; i++) {
      const a = pl[i], b = pl[i + 1];
      const tx = b.x - a.x, tz = b.z - a.z;
      const l = Math.hypot(tx, tz) || 1;
      const nx = -tz / l, nz = tx / l;
      quad(
        [a.x + nx * a.w, a.z + nz * a.w], [a.x - nx * a.w, a.z - nz * a.w],
        [b.x + nx * b.w, b.z + nz * b.w], [b.x - nx * b.w, b.z - nz * b.w],
        a.f ?? 0, b.f ?? 0, a.w, b.w,
      );
      if (i > 0) {
        // 折点：八边形，转一个和这一节有关的角度，免得各处的棱角一个样
        const k = pos.length / 3;
        const rot = Math.atan2(tz, tx) + Math.PI / 8;
        pos.push(a.x, y, a.z);
        for (let q = 0; q < 9; q++) fade.push(a.f ?? 0);
        for (let q = 0; q < 9; q++) width.push(a.w);
        for (let q = 0; q < 8; q++) {
          const ang = rot + (q * Math.PI) / 4;
          pos.push(a.x + Math.cos(ang) * a.w, y, a.z + Math.sin(ang) * a.w);
        }
        for (let q = 0; q < 8; q++) idx.push(k, k + 1 + q, k + 1 + ((q + 1) % 8));
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aFade', new THREE.Float32BufferAttribute(fade, 1));
  geo.setAttribute('aWidth', new THREE.Float32BufferAttribute(width, 1));
  geo.setIndex(idx);
  return geo;
}

{
  const mat = new THREE.ShaderMaterial({
    vertexShader: S.flatVert,
    fragmentShader: S.flatFrag,
    uniforms: branchUniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    // 枝条离镜头更近，永远画在砖块前面：高度场有升有降之后，
    // 下沉的砖可能低于枝条所在的平面，不能让它们盖住枝条
    depthTest: false,
  });
  branchMesh = new THREE.Mesh(ribbonGeometry(layout.branches, BRANCH_Y), mat);
  branchMesh.renderOrder = 10;
  branchMesh.frustumCulled = false;
  scene.add(branchMesh);
}

// ---------- 微尘 ----------
// 少量和砖同形的小三角片，从树冠靠留白的边缘零星脱落。

const dustUniforms = {
  ...shared,
  uTime: { value: 0 },
  uY0: { value: CANOPY_Y },
  uDust: { value: 1 },
  uLeaf: { value: rgb(PALETTE.brick[3]) },
  uCore: { value: rgb(PALETTE.sunCore) },
  uGust: brickUniforms.uGust,
  uWindAmt: brickUniforms.uWindAmt,
};
let dustMesh: THREE.InstancedMesh | null = null;
{
  const BASE = 52;        // 平时就有的
  const DUST = BASE * (1 + GUST_SLOTS);  // 再给每个风槽各留一份：起风后抖下来，数量翻倍
  // 脱落处：屏幕上离留白边界线不远的砖
  const [lx0, ly0, lx1, ly1] = defaultParams.skyLine;
  const ll = Math.hypot(lx1 - lx0, ly1 - ly0);
  const edge: number[] = [];
  for (let i = 0; i < layout.count; i++) {
    const [nx, ny] = planeToNdc(CAM, CANOPY_Y - CAM.height, layout.cell[i * 4], layout.cell[i * 4 + 1]);
    const d = Math.abs((nx - lx0) * (ly1 - ly0) - (ny - ly0) * (lx1 - lx0)) / ll;
    if (d < 0.22 && Math.abs(nx) < 1 && Math.abs(ny) < 1) edge.push(i);
  }
  let seed = 977;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const start = new Float32Array(DUST * 3);
  const seeds = new Float32Array(DUST * 4);
  for (let i = 0; i < DUST; i++) {
    const b = edge[Math.floor(rnd() * edge.length)] ?? 0;
    start[i * 3] = layout.cell[b * 4];
    start[i * 3 + 1] = layout.cell[b * 4 + 1];
    start[i * 3 + 2] = Math.floor(i / BASE);
    for (let k = 0; k < 4; k++) seeds[i * 4 + k] = rnd();
  }
  const s = layout.side;
  const rowH = (s * Math.sqrt(3)) / 2;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-s / 2, 0, -rowH / 3, s / 2, 0, -rowH / 3, 0, 0, (2 * rowH) / 3]), 3),
  );
  geo.setAttribute('aStart', new THREE.InstancedBufferAttribute(start, 3));
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  const mat = new THREE.ShaderMaterial({
    vertexShader: S.dustVert,
    fragmentShader: S.dustFrag,
    uniforms: dustUniforms,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    depthTest: false, // 微尘在树冠和枝条下方，离镜头最近
  });
  dustMesh = new THREE.InstancedMesh(geo, mat, DUST);
  dustMesh.frustumCulled = false;
  dustMesh.renderOrder = 20;
  scene.add(dustMesh);
}

// ---------- 后期：选择性辉光 ----------
// 辉光源那一遍把砖和枝条画成纯黑，只有天空（含缝里露出的天空）发光。

const rtOpts = { type: THREE.HalfFloatType, samples: 4 };
const bloomComposer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(4, 4, rtOpts));
bloomComposer.renderToScreen = false;
bloomComposer.addPass(new RenderPass(scene, camera));
const bloomPass = new UnrealBloomPass(new THREE.Vector2(4, 4), 1.0, 1.0, 0.0);
bloomComposer.addPass(bloomPass);

const finalComposer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(4, 4, rtOpts));
finalComposer.addPass(new RenderPass(scene, camera));
const mixPass = new ShaderPass(
  new THREE.ShaderMaterial({
    vertexShader: S.mixVert,
    fragmentShader: S.mixFrag,
    uniforms: {
      ...shared,
      tDiffuse: { value: null },
      tBloom: { value: null },
      uStrength: { value: 0 },
      uTint: { value: rgb(PALETTE.glowTint) },
      uTime: { value: 0 },
      uRays: { value: 0 },
      uFilm: { value: 0 },
      uVignette: { value: 0 },
    },
  }),
  'tDiffuse',
);
finalComposer.addPass(mixPass);

// ---------- 风 ----------
// 风向：主干指向枝梢（各主干首尾连线的平均方向）。sMin、sMax：画面里的砖在风向上的范围。

const WIND = (() => {
  let x = 0, z = 0;
  layout.branches.forEach((b, i) => {
    if (layout.branchLevels[i] !== 0) return;
    const a = b[0], e = b[b.length - 1];
    const l = Math.hypot(e.x - a.x, e.z - a.z) || 1;
    x += (e.x - a.x) / l;
    z += (e.z - a.z) / l;
  });
  const l = Math.hypot(x, z) || 1;
  const dx = x / l, dz = z / l;
  let sMin = Infinity, sMax = -Infinity;
  for (let i = 0; i < layout.count; i++) {
    const p = layout.cell[i * 4] * dx + layout.cell[i * 4 + 1] * dz;
    sMin = Math.min(sMin, p);
    sMax = Math.max(sMax, p);
  }
  return { dx, dz, sMin, sMax };
})();
/** 下坠的支点：各主干入口的平均位置；最远距离按画面里的砖算 */
const DROOP_ROOT = (() => {
  let x = 0, z = 0, n = 0;
  layout.branches.forEach((b, i) => {
    if (layout.branchLevels[i] !== 0) return;
    x += b[0].x; z += b[0].z; n++;
  });
  x /= n || 1; z /= n || 1;
  let far = 0;
  for (let i = 0; i < layout.count; i++) {
    far = Math.max(far, Math.hypot(layout.cell[i * 4] - x, layout.cell[i * 4 + 1] - z));
  }
  return { x, z, far };
})();
// ---------- 鼠标划过起风 ----------
// 指针划过枝条末端时，沿途留下一串采样点（树冠面上的位置、方向、强度）。每块砖按离采样点的远近，
// 用和阵风同一个摆动响应晃几下。全部在着色器里按位置和时间算，这里只记采样点。
// 采样点一批最多 STIR_SLOTS 个；一批用完后，要等这一批全部晃完才开始记下一批，不会把还在晃的硬切掉
const STIR = {
  gain: 0.2,      // 强度（相当于一阵多大的风；几个采样点会叠在一起）
  tipLen: 0.35,   // 每根枝条最后多长算“末端”（米）
  tipReach: 0.18, // 指针离末端多近才算划过（米）
  tipOuter: 0.45, // 只认外侧的树梢：末端离主干入口至少多远（占最远距离）
  windBlock: 0.3, // 自然风的“风势”超过多少就停掉鼠标起风（风势 = 各阵强度 × 还在晃的程度之和；单独一阵微风是 0.1～0.3）
  fadeOut: 0.5,   // 风来时，正在晃的鼠标起风多快淡出（秒）
  radius: 0.55,   // 影响范围（米，高斯半径）
  speedRef: 2.5,  // 在树冠面上划多快算满强度（米/秒）
  spread: 0.25,   // 离采样点越远越晚起振（秒/米），像一圈小涟漪
  spacing: 0.22,  // 隔多远记一个采样点（米）
};
interface Stir { x: number; z: number; t0: number; amp: number; dx: number; dz: number }
const stirs: (Stir | null)[] = Array(S.STIR_SLOTS).fill(null);
let stirNext = 0;
/** 外侧树梢那一段（线段列表；主干不算），只有划过这些地方才起风 */
const TIP_SEGS: [number, number, number, number][] = [];
function buildTipSegs() {
  TIP_SEGS.length = 0;
  layout.branches.forEach((b, bi) => {
    if (layout.branchLevels[bi] === 0) return;
    const e = b[b.length - 1];
    if (Math.hypot(e.x - DROOP_ROOT.x, e.z - DROOP_ROOT.z) / DROOP_ROOT.far < STIR.tipOuter) return;
    let left = STIR.tipLen;
    for (let i = b.length - 1; i > 0 && left > 0; i--) {
      const p = b[i], q = b[i - 1];
      TIP_SEGS.push([p.x, p.z, q.x, q.z]);
      left -= Math.hypot(p.x - q.x, p.z - q.z);
    }
  });
}
buildTipSegs();
function nearTip(x: number, z: number) {
  const r2 = STIR.tipReach * STIR.tipReach;
  for (const [ax, az, bx, bz] of TIP_SEGS) {
    const ex = bx - ax, ez = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)));
    const dx = x - ax - t * ex, dz = z - az - t * ez;
    if (dx * dx + dz * dz < r2) return true;
  }
  return false;
}
let stirLast: { x: number; z: number; t: number } | null = null;
const _ray = new THREE.Raycaster();
const _plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -CANOPY_Y);
const _hit = new THREE.Vector3();
/** 自然风来时：不再记点，正在晃的淡出后清空，并且重新开一批，风止后马上就能再划 */
let stirBlocked = false;
let stirFading = false;
let stirLastT = 0;
/** 自然风的风势：每阵 = 强度 × 包络（波扫过画面和起振期间为 1，之后按摆动的衰减时间指数下降） */
function windLevel(now: number) {
  let sum = 0;
  const hold = params.waveSweep + params.tipLag + params.swingRise;
  for (const g of gusts) {
    if (!g) continue;
    const age = now - g.t0;
    if (age < 0) continue;
    sum += g.amp * (age < hold ? 1 : Math.exp(-(age - hold) / params.swingDecay));
  }
  return sum * params.wind * windFade;
}
function stepStir(now: number) {
  const dt = Math.min(0.1, Math.max(0, now - stirLastT));
  stirLastT = now;
  stirBlocked = flatten.active || windLevel(now) > STIR.windBlock;
  const u = brickUniforms.uStirFade;
  if (stirBlocked && stirs.some(Boolean)) stirFading = true;
  if (stirFading) {
    u.value *= Math.exp(-dt / STIR.fadeOut);
    if (u.value < 0.02) {
      stirs.fill(null);
      stirNext = 0;
      stirFading = false;
      u.value = 1;
    }
  }
}
const stirLife = () => params.swingRise + params.swingDecay * 3 + STIR.radius * 3 * STIR.spread;
window.addEventListener('pointermove', (e) => {
  const now = clockNow();
  _ray.setFromCamera(new THREE.Vector2((e.clientX / window.innerWidth) * 2 - 1, 1 - (e.clientY / window.innerHeight) * 2), camera);
  if (!_ray.ray.intersectPlane(_plane, _hit)) return;
  const last = stirLast;
  if (!last || now - last.t > 0.25) { stirLast = { x: _hit.x, z: _hit.z, t: now }; return; } // 停过一会儿：重新起笔
  const dx = _hit.x - last.x, dz = _hit.z - last.z, d = Math.hypot(dx, dz);
  if (d < STIR.spacing) return;
  const speed = d / Math.max(now - last.t, 1e-3);
  stirLast = { x: _hit.x, z: _hit.z, t: now };
  if (stirBlocked || drag || !nearTip(_hit.x, _hit.z)) return;
  // 这一批用完了：等全部晃完再从头记
  if (stirNext >= stirs.length) {
    if (stirs.some(Boolean)) return;
    stirNext = 0;
  }
  const amp = STIR.gain * Math.min(speed / STIR.speedRef, 1.5);
  stirs[stirNext++] = { x: _hit.x, z: _hit.z, t0: now, amp, dx: dx / d, dz: dz / d };
});

// ---------- 框选解析层：按住左键拖出方框，框到的砖显示线框；点一下清除 ----------

let drag: { x0: number; y0: number; moved: boolean } | null = null;
const DRAG_MIN = 6; // 像素：小于这个算点击
const boxEl = document.createElement('div');
boxEl.style.cssText =
  'position:fixed;pointer-events:none;display:none;border:1px solid rgba(255,253,240,0.8);' +
  'background:rgba(255,253,240,0.06);box-sizing:border-box;';
document.body.appendChild(boxEl);
const toNdc = (x: number, y: number) => [(x / window.innerWidth) * 2 - 1, 1 - (y / window.innerHeight) * 2];
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  drag = { x0: e.clientX, y0: e.clientY, moved: false };
});
canvas.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const w = Math.abs(e.clientX - drag.x0), h = Math.abs(e.clientY - drag.y0);
  if (!drag.moved && Math.max(w, h) < DRAG_MIN) return;
  drag.moved = true;
  Object.assign(boxEl.style, {
    display: 'block',
    left: `${Math.min(e.clientX, drag.x0)}px`,
    top: `${Math.min(e.clientY, drag.y0)}px`,
    width: `${w}px`,
    height: `${h}px`,
  });
});
function endDrag(e: PointerEvent) {
  if (!drag) return;
  const d = drag;
  drag = null;
  boxEl.style.display = 'none';
  if (e.type === 'pointercancel') return;
  if (!d.moved) {
    boxes.forEach((b) => (b.on = false)); // 点一下：清除
    return;
  }
  const [ax, ay] = toNdc(d.x0, d.y0), [bx, by] = toNdc(e.clientX, e.clientY);
  boxes[boxCur].on = false; // 旧框渐出
  boxCur ^= 1;
  const b = boxes[boxCur];
  b.rect.set(Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by));
  b.a = 0;
  b.on = true;
}
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

/** 铺平时风跟着归零 */
let windFade = 1;
/** 一阵风：开始时刻、强度、风向，以及这个风向上画面的范围（算到达时刻用） */
interface Gust { t0: number; amp: number; dx: number; dz: number; sMin: number; sMax: number }
/** 四个风槽；null = 空槽 */
const gusts: (Gust | null)[] = Array(GUST_SLOTS).fill(null);
/** 一阵风从起到静要多久：扫过画面 + 枝梢滞后 + 起振 + 衰减到 2% 以下 */
const gustLife = () => Math.max(
  params.waveSweep + params.tipLag + params.swingRise + params.swingDecay * 4,
  // 下坠：滞后 + 快探 + 顿 + 最长保持 + 抬回 + 余晃
  params.droopLag + params.droopProbeT + params.droopPause + params.droopHold * 1.25 +
    Math.max(params.droopUp * 6, params.droopAfterDecay * 5),
);

/** 来一阵风。offsetDeg：相对默认风向偏多少度。有空槽用空槽，没有就顶掉最早的那一阵。 */
function blow(amp = 1, offsetDeg = 0, t0 = params.frozenTime ?? clockNow()) {
  const a = Math.atan2(WIND.dz, WIND.dx) + THREE.MathUtils.degToRad(offsetDeg);
  const dx = Math.cos(a), dz = Math.sin(a);
  let sMin = Infinity, sMax = -Infinity;
  for (let i = 0; i < layout.count; i++) {
    const p = layout.cell[i * 4] * dx + layout.cell[i * 4 + 1] * dz;
    sMin = Math.min(sMin, p);
    sMax = Math.max(sMax, p);
  }
  let slot = gusts.findIndex((g) => !g);
  if (slot < 0) slot = gusts.reduce((m, g, i) => (g!.t0 < gusts[m]!.t0 ? i : m), 0);
  gusts[slot] = { t0, amp, dx, dz, sMin, sMax };
}

// ---------- 风的节奏 ----------
// 微风来得频，大风偶尔来；间隔、强度、方向（默认风向 ±20°）都随机。

const windRhythm = {
  auto: true,
  breezeMin: 6, breezeMax: 12,   // 微风间隔（秒）
  breezeLo: 0.1, breezeHi: 0.3,  // 微风强度
  bigMin: 40, bigMax: 90,        // 大风间隔（秒）
  bigLo: 0.9, bigHi: 1.3,        // 大风强度
  spread: 20,                    // 风向偏离默认方向的最大角度
  // 大风过后接一两阵余风：整片树冠都还在受风，晃动不是一下子停的
  after: true,
  afterDelay: 3.5,               // 第一阵余风在大风开始后多久（秒），再加随机 0～1.5 秒
  afterGap: 3,                   // 两阵余风之间（秒），再加随机 0～1.5 秒
  afterLo: 0.25, afterHi: 0.45,  // 余风强度：比微风略大
  nextBreeze: 0,
  nextBig: 0,
  /** 排好了但还没到点的余风 */
  pending: [] as { t: number; amp: number; off: number }[],
};
const rr = (a: number, b: number) => a + Math.random() * (b - a);

// ---------- 天气驱动风：按 Espoo 的实测风速分三档，只改起风的间隔 ----------

type Tier = 'calm' | 'breeze' | 'windy';
/** 各档的起风间隔（秒）。微风档 = 原来的节奏；无风：微风频率砍三分之一、大风砍半；大风天：大风来得勤 */
const TIERS: Record<Tier, { breezeMin: number; breezeMax: number; bigMin: number; bigMax: number }> = {
  calm: { breezeMin: 9, breezeMax: 18, bigMin: 80, bigMax: 180 },
  breeze: { breezeMin: 6, breezeMax: 12, bigMin: 40, bigMax: 90 },
  windy: { breezeMin: 6, breezeMax: 12, bigMin: 32, bigMax: 60 },
};
const TIER_NAME: Record<Tier, string> = { calm: '无风', breeze: '微风', windy: '大风' };
const WEATHER = {
  /** auto = 按实测；其余 = 手动指定（调试用） */
  mode: 'auto' as 'auto' | Tier,
  lat: 60.2055,
  lon: 24.6559,
  calmBelow: 3,    // 平均风速低于这个（m/s）算无风
  windyAbove: 8,   // 平均风速到这个（m/s）算大风
  gustWindy: 14,   // 或者阵风到这个（m/s）也算大风
  refreshMin: 15,  // 多久取一次（分钟）
  speed: NaN,
  gust: NaN,
  tier: 'breeze' as Tier,
  status: '还没取到，按微风',
};
function tierFromWeather(): Tier {
  const w = WEATHER;
  if (!Number.isFinite(w.speed)) return 'breeze'; // 取不到就按微风
  if (w.speed >= w.windyAbove || w.gust >= w.gustWindy) return 'windy';
  if (w.speed < w.calmBelow) return 'calm';
  return 'breeze';
}
/** 换档时才改间隔，所以调试面板里手动拖的值在下一次换档前一直有效 */
function applyTier() {
  const t = WEATHER.mode === 'auto' ? tierFromWeather() : WEATHER.mode;
  if (t === WEATHER.tier) return;
  WEATHER.tier = t;
  Object.assign(windRhythm, TIERS[t]);
  // 已经排好的下一阵如果比新档的最长间隔还远，拉回来
  const now = clockNow();
  if (windRhythm.nextBig) windRhythm.nextBig = Math.min(windRhythm.nextBig, now + TIERS[t].bigMax);
  if (windRhythm.nextBreeze) windRhythm.nextBreeze = Math.min(windRhythm.nextBreeze, now + TIERS[t].breezeMax);
}
async function fetchWeather() {
  const w = WEATHER;
  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${w.lat}&longitude=${w.lon}` +
      '&current=wind_speed_10m,wind_gusts_10m&wind_speed_unit=ms';
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    w.speed = j.current.wind_speed_10m;
    w.gust = j.current.wind_gusts_10m;
    w.status = `${w.speed.toFixed(1)} m/s，阵风 ${w.gust.toFixed(1)} m/s（${j.current.time}）`;
  } catch (e) {
    w.status = `取不到（${(e as Error).message}），沿用上一次`;
  }
  applyTier();
  if (import.meta.env.DEV) console.info(`[天气] ${w.status} → ${TIER_NAME[w.tier]}`);
}
fetchWeather();
setInterval(fetchWeather, WEATHER.refreshMin * 60 * 1000);
function breeze(t0?: number) {
  blow(rr(windRhythm.breezeLo, windRhythm.breezeHi), rr(-windRhythm.spread, windRhythm.spread), t0);
}
function bigGust(t0 = params.frozenTime ?? clockNow()) {
  const w = windRhythm;
  const off = rr(-w.spread, w.spread);
  blow(rr(w.bigLo, w.bigHi), off, t0);
  if (!w.after) return;
  // 余风跟着大风的方向走（只偏一点），一阵或两阵，一阵比一阵小
  const n = Math.random() < 0.5 ? 1 : 2;
  let t = t0 + w.afterDelay + rr(0, 1.5);
  let amp = rr(w.afterLo, w.afterHi);
  for (let i = 0; i < n; i++) {
    w.pending.push({ t, amp, off: off + rr(-8, 8) });
    t += w.afterGap + rr(0, 1.5);
    amp *= 0.7;
  }
  // 余风吹完之前不来普通微风
  w.nextBreeze = Math.max(w.nextBreeze, t + rr(w.breezeMin, w.breezeMax) * 0.5);
}
/** 每帧调一次（只在动画循环里，截图不走这里）。铺平期间不起风。 */
function stepWind(now: number) {
  const w = windRhythm;
  if (!w.nextBreeze) {
    // 打开页面后不久先来一阵微风，第一阵大风在半分钟左右
    w.nextBreeze = now + rr(2, 4);
    w.nextBig = now + rr(25, 40);
  }
  // 余风：手动点的大风也会带，所以不受“自动起风”开关管
  for (let i = w.pending.length - 1; i >= 0; i--) {
    const p = w.pending[i];
    if (now < p.t) continue;
    w.pending.splice(i, 1);
    if (!flatten.active) blow(p.amp, p.off, p.t);
  }
  if (!w.auto || flatten.active) return;
  if (now >= w.nextBig) {
    bigGust(now);
    w.nextBig = now + rr(w.bigMin, w.bigMax);
  } else if (now >= w.nextBreeze) {
    breeze(now);
    w.nextBreeze = now + rr(w.breezeMin, w.breezeMax);
  }
}

function setSize(w: number, h: number, pixelRatio: number) {
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(w, h, false);
  bloomComposer.setPixelRatio(pixelRatio);
  bloomComposer.setSize(w, h);
  finalComposer.setPixelRatio(pixelRatio);
  finalComposer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  shared.uAspect.value = w / h;
}

function render() {
  brickUniforms.uArch.value = Math.tan(THREE.MathUtils.degToRad(params.archDeg));
  brickUniforms.uChaos.value = params.chaos;
  const time = params.frozenTime ?? clockNow();
  // 太阳在基准位置附近缓慢漂移（两个不成整数比的周期，约两三分钟一圈）
  sunNdc.set(
    sunBase.x + params.sunDrift * Math.sin(time * 0.043),
    sunBase.y + params.sunDrift * 0.6 * Math.sin(time * 0.029),
  );
  // 太阳的世界方向：屏幕上太阳位置对应的那条视线
  camera.updateMatrixWorld();
  brickUniforms.uSunDir.value
    .set(sunNdc.x, sunNdc.y, 0.5)
    .unproject(camera)
    .sub(camera.position)
    .normalize();
  {
    // 阵风：每帧只把“已经吹了多久”传进去，砖的状态全在着色器里按位置和时间算
    const life = gustLife();
    for (let i = 0; i < GUST_SLOTS; i++) {
      const g = gusts[i];
      const age = g ? time - g.t0 : -1;
      if (g && age > life && params.frozenTime === null) gusts[i] = null;
      const live = g && age >= 0 && age <= life;
      brickUniforms.uGust.value[i].set(live ? age : -1, g?.amp ?? 0, g?.dx ?? 1, g?.dz ?? 0);
      if (g) brickUniforms.uGustS.value[i].set(g.sMin, params.waveSweep / (g.sMax - g.sMin));
    }
    brickUniforms.uTipLag.value = params.tipLag;
    // 鼠标划过留下的采样点
    const sLife = stirLife();
    for (let i = 0; i < stirs.length; i++) {
      const st = stirs[i];
      const age = st ? time - st.t0 : -1;
      if (st && age > sLife && params.frozenTime === null) stirs[i] = null;
      const live = st && age >= 0 && age <= sLife;
      brickUniforms.uStir.value[i].set(st?.x ?? 0, st?.z ?? 0, live ? age : -1, st?.amp ?? 0);
      brickUniforms.uStirDir.value[i].set(st?.dx ?? 1, st?.dz ?? 0);
    }
    brickUniforms.uStirShape.value.set(1 / (STIR.radius * STIR.radius), STIR.spread);
    brickUniforms.uDroopRoot.value.set(DROOP_ROOT.x, DROOP_ROOT.z, 1 / DROOP_ROOT.far, params.droopRoot);
    brickUniforms.uDroopA.value.set(params.droopM, params.droopLag, params.droopHold, params.droopPivot);
    brickUniforms.uDroopC.value.set(params.droopProbeT, params.droopProbe, params.droopPause, 0);
    brickUniforms.uDroopD.value.set(params.droopTip, params.droopTipPow, params.droopFlat, 0);
    brickUniforms.uDroopE.value.set(0, 0, params.droopAfterDecay, 0);
    brickUniforms.uDroopB.value.set(params.droopDown, params.droopUp, params.droopSwayHz, params.droopSway);
    brickUniforms.uWindAmt.value = params.wind * windFade;
    brickUniforms.uSwing.value.set(params.swingHz, params.swingDecay, params.swingRise);
    brickUniforms.uGeo.value = THREE.MathUtils.degToRad(params.geoDeg);
    brickUniforms.uLum.value = params.lumGain;
  }
  const tw = time % TIME_WRAP;
  brickUniforms.uTime.value = tw;
  dustUniforms.uTime.value = tw;
  shared.uRayPh.value.set(time * 0.021, time * 0.034);
  shared.uDrift.value.set(time * 0.012, -time * 0.007);
  dustUniforms.uDust.value = params.dust;
  if (gridMesh) {
    gridMesh.visible = analysisVisible() && brickUniforms.uDebug.value === 0;
    (gridMesh.material as THREE.ShaderMaterial).uniforms.uGridAlpha.value = ANALYSIS.gridAlpha;
  }
  if (dustMesh) dustMesh.visible = params.dust > 0 && brickUniforms.uDebug.value === 0;
  const mu = mixPass.uniforms;
  mu.uTime.value = tw;
  // 调试着色（数像素用）时不加颗粒和暗角
  const plain = brickUniforms.uDebug.value !== 0;
  mu.uFilm.value = plain ? 0 : params.film;
  mu.uVignette.value = plain ? 0 : params.vignette;
  // 光芒用的是辉光源那一遍的结果，所以跟辉光一起开关：检查几何时两样都关掉
  mu.uRays.value = params.bloom ? params.rays : 0;
  if (params.bloom) {
    shared.uMask.value = 1;
    bloomComposer.render();
    shared.uMask.value = 0;
    mixPass.uniforms.tBloom.value = bloomComposer.readBuffer.texture;
    mixPass.uniforms.uStrength.value = params.bloomStrength;
  } else {
    mixPass.uniforms.uStrength.value = 0;
  }
  finalComposer.render();
}

// ---------- 性能：限帧率、渲染像素封顶 ----------

const PERF = {
  /** 最高帧率。画面里最快的是每秒一次左右的晃动，60 帧足够 */
  fps: 60,
  /** 内部渲染最多这么多像素（约 2560×1440），超过就按比例降，再由浏览器拉伸到全屏 */
  maxPixels: 2560 * 1440,
};
function fit() {
  const w = window.innerWidth, h = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio, 2);
  const px = w * h * dpr * dpr;
  if (px > PERF.maxPixels) dpr *= Math.sqrt(PERF.maxPixels / px);
  setSize(w, h, dpr);
}
window.addEventListener('resize', fit);
fit();

// ---------- 铺平 / 释放 ----------
// 把拱度和乱度一起缓动到 0，停一会儿，再缓动回原值（M2 加上风以后，风也一起）。

const flatten = { active: false, t0: 0, arch: 0, chaos: 0 };
const FLAT_DOWN = 1.6, FLAT_HOLD = 1.6, FLAT_UP = 2.2;
const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

function startFlatten() {
  if (flatten.active) return;
  Object.assign(flatten, { active: true, t0: clockNow(), arch: params.archDeg, chaos: params.chaos });
}
function stepFlatten() {
  if (!flatten.active) return;
  const t = clockNow() - flatten.t0;
  let k: number; // 1 = 原值，0 = 铺平
  if (t < FLAT_DOWN) k = 1 - ease(t / FLAT_DOWN);
  else if (t < FLAT_DOWN + FLAT_HOLD) k = 0;
  else if (t < FLAT_DOWN + FLAT_HOLD + FLAT_UP) k = ease((t - FLAT_DOWN - FLAT_HOLD) / FLAT_UP);
  else {
    k = 1;
    flatten.active = false;
  }
  params.archDeg = flatten.arch * k;
  params.chaos = flatten.chaos * k;
  windFade = k;
}
let lastFrameMs = -Infinity;
function frame(t: number) {
  // 限帧率：没到间隔就跳过这一次刷新。留 1 毫秒余量，免得 60Hz 屏上因为抖动掉到 30 帧
  const interval = 1000 / PERF.fps;
  if (t - lastFrameMs < interval - 1) return;
  // 对齐到间隔的整数倍，帧间隔不会越拖越长
  lastFrameMs = Math.max(lastFrameMs + interval, t - interval);
  const now = clockNow();
  stepFlatten();
  stepWind(now);
  stepStir(now);
  stepAnalysis(now);
  render();
}
renderer.setAnimationLoop(frame);

// 页面不可见时停掉渲染，场景时钟也停住
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = performance.now();
    renderer.setAnimationLoop(null);
  } else {
    if (hiddenAt) pausedMs += performance.now() - hiddenAt;
    hiddenAt = 0;
    renderer.setAnimationLoop(frame);
  }
});

const sunCtl = {
  inside: false,
  apply() { sunBase.set(...(sunCtl.inside ? SUN_IN : SUN_OUT)); },
};

// ---------- 调试面板：只在开发时或网址带 ?debug 时出现 ----------

// ?test：给别人试玩的精简面板（优先于完整面板，开发时也一样）
const TEST = query.has('test');
const DEBUG = !TEST && (import.meta.env.DEV || query.has('debug'));
const gui = new GUI({ title: '调试' });
gui.add({ go: startFlatten }, 'go').name('铺平 / 释放');
{
  const f = gui.addFolder('性能');
  f.add(PERF, 'fps', [30, 60, 120, 240]).name('最高帧率');
  f.add(PERF, 'maxPixels', { '1080p': 1920 * 1080, '1440p': 2560 * 1440, '4K': 3840 * 2160 }).name('渲染像素封顶').onChange(fit);
  const info = { get size() { const c = renderer.domElement; return `${c.width}×${c.height}`; } };
  f.add(info, 'size').name('实际渲染尺寸').listen().disable();
  f.close();
}
{
  const f = gui.addFolder('解析层');
  f.add(ANALYSIS, 'on').name('解析层');
  f.add(ANALYSIS, 'gridAlpha', 0, 1, 0.01).name('格子线浓度');
  f.add(brickUniforms.uKappaEdge, 'value', 0, 1, 0.01).name('按 κ 描边');
  f.add(ANALYSIS, 'fadeIn', 0.1, 3, 0.05).name('渐入（秒）');
  f.add(ANALYSIS, 'fadeOut', 0.1, 3, 0.05).name('渐出（秒）');
}
{
  const f = gui.addFolder('鼠标划过起风');
  f.add(STIR, 'gain', 0, 2, 0.01).name('强度');
  f.add(STIR, 'radius', 0.1, 2, 0.01).name('范围 (米)');
  f.add(STIR, 'windBlock', 0, 1, 0.01).name('风势超过多少就停掉鼠标起风');
  f.add(STIR, 'fadeOut', 0.1, 3, 0.05).name('风来时淡出 (秒)');
  f.add(STIR, 'tipReach', 0.05, 1, 0.01).name('离树梢多近才算划过 (米)');
  f.add(STIR, 'tipLen', 0.1, 1.5, 0.01).name('枝条最后多长算树梢 (米)').onChange(buildTipSegs);
  f.add(STIR, 'tipOuter', 0, 0.9, 0.01).name('只认外侧（离入口占比）').onChange(buildTipSegs);
  f.add(STIR, 'speedRef', 0.3, 10, 0.1).name('划多快算满强度 (米/秒)');
  f.add(STIR, 'spread', 0, 1.5, 0.01).name('向外扩散的滞后 (秒/米)');
  f.close();
}
{
  const f = gui.addFolder('风');
  f.add(windRhythm, 'auto').name('自动起风');
  const wf = f.addFolder('天气（Espoo）');
  wf.add(WEATHER, 'mode', { 按实测: 'auto', 无风: 'calm', 微风: 'breeze', 大风: 'windy' }).name('档位').onChange(applyTier);
  wf.add(WEATHER, 'status').name('实测').listen().disable();
  wf.add({ get t() { return TIER_NAME[WEATHER.tier]; } }, 't').name('当前档').listen().disable();
  wf.add(WEATHER, 'calmBelow', 0, 10, 0.5).name('低于此算无风 (m/s)').onChange(applyTier);
  wf.add(WEATHER, 'windyAbove', 2, 20, 0.5).name('到此算大风 (m/s)').onChange(applyTier);
  wf.add(WEATHER, 'gustWindy', 5, 30, 0.5).name('阵风到此也算大风 (m/s)').onChange(applyTier);
  wf.add({ go: fetchWeather }, 'go').name('重新取一次');
  f.add({ go: () => breeze() }, 'go').name('来一阵微风');
  f.add({ go: () => bigGust() }, 'go').name('来一阵大风');
  f.add(windRhythm, 'breezeMin', 1, 30, 0.5).name('微风间隔：最短 (秒)').listen();
  f.add(windRhythm, 'breezeMax', 1, 30, 0.5).name('微风间隔：最长 (秒)').listen();
  f.add(windRhythm, 'bigMin', 10, 180, 1).name('大风间隔：最短 (秒)').listen();
  f.add(windRhythm, 'bigMax', 10, 180, 1).name('大风间隔：最长 (秒)').listen();
  f.add(windRhythm, 'after').name('大风后接余风');
  f.add(windRhythm, 'afterDelay', 0.5, 10, 0.1).name('余风：大风后多久 (秒)');
  f.add(windRhythm, 'afterGap', 0.5, 10, 0.1).name('余风：两阵间隔 (秒)');
  f.add(windRhythm, 'afterHi', 0, 1, 0.01).name('余风：最大强度');
  f.add(params, 'waveSweep', 1, 6, 0.1).name('波速：扫过画面 (秒)');
  f.add(params, 'swingHz', 0.3, 2, 0.01).name('摆动频率 (Hz)');
  f.add(params, 'swingDecay', 0.5, 5, 0.05).name('衰减时间 (秒)');
  f.add(params, 'geoDeg', 0, 40, 0.5).name('几何增益：软处最大 (°)');
  f.add(params, 'lumGain', 0, 0.3, 0.005).name('明暗增益');
  f.add(brickUniforms.uLumRand, 'value', 0, 1, 0.01).name('明暗随机度');
  f.add(brickUniforms.uSlide, 'value', 0, 0.5, 0.005).name('叶影滑动增益 (米)');
  f.add(brickUniforms.uSoftMin, 'value', 0, 1, 0.01).name('柔度下限');
  f.add(brickUniforms.uGeoRand, 'value', 0, 1, 0.01).name('几何随机度');
  f.add(params, 'tipLag', 0, 1, 0.01).name('枝梢滞后 (秒)');
  f.add(params, 'swingRise', 0.05, 1, 0.01).name('起振时间 (秒)');
  f.add(params, 'wind', 0, 1.5, 0.01).name('风（整体）');
  const d = f.addFolder('枝叶下坠');
  d.add(params, 'droopM', 0, 1, 0.01).name('下沉幅度：最远处 (米)');
  d.add(params, 'droopPivot', 0, 0.4, 0.01).name('支点位置（0 = 主干起点）');
  d.add(params, 'droopRoot', 0, 0.5, 0.01).name('整体平移（占比）');
  d.add(params, 'droopLag', 0, 2, 0.05).name('比叶子晚 (秒)');
  d.add(params, 'droopProbeT', 0.05, 1, 0.01).name('快探时长 (秒)');
  d.add(params, 'droopProbe', 0, 1, 0.01).name('快探幅度（占总下沉）');
  d.add(params, 'droopPause', 0, 1, 0.01).name('顿 (秒)');
  d.add(params, 'droopDown', 0.1, 3, 0.05).name('慢压快慢 (秒)');
  d.add(params, 'droopUp', 0.1, 4, 0.05).name('抬回快慢 (秒)');
  d.add(params, 'droopHold', 0, 8, 0.1).name('受风保持 (秒)');
  d.add(params, 'droopSwayHz', 0.1, 1.5, 0.01).name('小晃动频率 (Hz)');
  d.add(params, 'droopSway', 0, 0.5, 0.01).name('小晃动幅度（占比）');
  d.add(params, 'droopTip', 0, 1.5, 0.01).name('枝梢多弯（边缘多出的比例）');
  d.add(params, 'droopTipPow', 1, 6, 0.1).name('多弯集中在梢头（指数）');
  d.add(params, 'droopFlat', 0.5, 1, 0.01).name('末段持平起点（1 = 不持平）');
  d.add(params, 'droopAfterDecay', 0.3, 8, 0.1).name('风止后小晃动衰减 (秒)');
  d.add(brickUniforms.uDroopBricks, 'value', 0, 1, 1).name('砖也跟着（0 = 只动枝条）');
}
gui.add(sunCtl, 'inside').name('太阳在留白里').onChange(sunCtl.apply);
gui.add(params, 'archDeg', 0, 60, 0.5).name('拱度 α_max (°)').listen();
gui.add(params, 'chaos', 0, 2, 0.01).name('乱度 c_rand').listen();
gui.add(brickUniforms.uChaosSlope, 'value', 0, 25, 0.5).name('乱度随坡度');
gui.add(params, 'bloom').name('辉光').listen();
gui.add(params, 'bloomStrength', 0, 2, 0.01).name('辉光强度');
gui.add(bloomPass, 'radius', 0, 1.5, 0.01).name('辉光半径');
gui.add(params, 'rays', 0, 1, 0.01).name('光芒');
gui.add(params, 'dust', 0, 1, 0.01).name('微尘');
gui.add(params, 'film', 0, 0.15, 0.005).name('胶片颗粒');
gui.add(params, 'vignette', 0, 0.5, 0.01).name('暗角');
gui.add(params, 'sunDrift', 0, 0.1, 0.005).name('太阳漂移');
gui.add(brickUniforms.uDirGain, 'value', 0, 0.2, 0.005).name('带方向的明暗');
gui.add(brickUniforms.uWash, 'value', 0, 1, 0.01).name('晕染（片元占比）');
gui.add(brickUniforms.uGrain, 'value', 0, 0.3, 0.005).name('纸纹');
gui.add(brickUniforms.uShade, 'value', 0, 0.4, 0.005).name('上层叶影');
gui.add(brickUniforms.uShadeThin, 'value', 0, 4, 0.05).name('叶影：薄处加强');
gui.add(brickUniforms.uShadeTilt, 'value', 0, 1.5, 0.01).name('叶影随倾斜滑动');
gui.add(brickUniforms.uTiltGain, 'value', 0, 1.5, 0.01).name('倾角提亮');
gui.add(brickUniforms.uJitGain, 'value', 0, 0.4, 0.01).name('单砖抖动');
gui.add(brickUniforms.uClump, 'value', 0, 1, 0.01).name('闭合处的亮团');
gui.add(brickUniforms.uThickLo, 'value', 0, 0.6, 0.01).name('厚处色阶');
gui.add(brickUniforms.uThickHi, 'value', 0.6, 1.1, 0.01).name('薄处色阶');
gui.add(brickUniforms.uThickContrast, 'value', 0.05, 0.5, 0.01).name('厚度对比（越小越硬）');
gui.add(branchUniforms.uTipFade, 'value', 0, 1, 0.01).name('枝梢化开');
{
  const f = gui.addFolder('枝条斑驳');
  const u = branchUniforms;
  f.add(u.uMottle, 'value', 0, 1, 0.01).name('斑驳强度');
  f.add(u.uMottleScale, 'value', 0.03, 0.5, 0.005).name('斑块大小 (米)');
  f.add(u.uMottleW.value, 'x', 0, 0.1, 0.002).name('半宽：从这里开始有');
  f.add(u.uMottleW.value, 'y', 0, 0.2, 0.002).name('半宽：到这里给满');
  f.add(u.uMottleWarp, 'value', 0, 3, 0.05).name('斑块边缘扭曲');
  f.add(u.uMottleCut.value, 'x', 0, 1, 0.01).name('深色块：阈值（越大越多）');
  f.add(u.uMottleCut.value, 'y', 0, 1, 0.01).name('亮斑外圈：阈值（越小越多）');
  f.add(u.uMottleCut.value, 'z', 0, 1, 0.01).name('亮斑内圈：阈值');
  f.add(u.uFacet, 'value', 0, 1, 0.01).name('三角切面');
  f.add(u.uFacetScale, 'value', { 同砖: 1, 半砖: 0.5 }).name('切面大小');
  f.add(u.uFacetLine, 'value', 0, 1, 0.01).name('切面描边');
}
gui.add(brickUniforms.uBleed, 'value', 0, 1, 0.01).name('枝梢渗染');
if (!DEBUG) gui.destroy();

// ---------- 精简面板：只在网址带 ?test 时出现 ----------
if (TEST) {
  // 给不懂中文的人试玩，文字用英文
  const t = new GUI({ title: 'Try it' });
  t.add({ go: startFlatten }, 'go').name('Flatten / Release');
  t.add(params, 'archDeg', 0, 60, 0.5).name('Arch (°)').listen();
  t.add(params, 'chaos', 0, 2, 0.01).name('Chaos').listen();
  t.add(params, 'bloom').name('Bloom').listen();
  t.add(ANALYSIS, 'on').name('Analysis layer');
  t.add(windRhythm, 'auto').name('Auto wind');
  t.add({ go: () => breeze() }, 'go').name('Breeze now');
  t.add({ go: () => bigGust() }, 'go').name('Strong gust now');
  t.add(WEATHER, 'mode', { 'Live (Espoo)': 'auto', Calm: 'calm', Breeze: 'breeze', Windy: 'windy' }).name('Weather').onChange(applyTier);
  const TIER_EN: Record<Tier, string> = { calm: 'Calm', breeze: 'Breeze', windy: 'Windy' };
  const live = {
    get measured() {
      const w = WEATHER;
      return Number.isFinite(w.speed)
        ? `${w.speed.toFixed(1)} m/s, gusts ${w.gust.toFixed(1)} m/s`
        : 'not available yet';
    },
    get tier() { return TIER_EN[WEATHER.tier]; },
  };
  t.add(live, 'measured').name('Measured in Espoo').listen().disable();
  t.add(live, 'tier').name('Current level').listen().disable();
  t.add(PERF, 'maxPixels', { '1080p': 1920 * 1080, '1440p': 2560 * 1440, '4K': 3840 * 2160 }).name('Render resolution').onChange(fit);
}

// ---------- 里程碑截图（仅开发时） ----------
// 输出一张 2×2：上排 参考图 | 本作，下排是各自的灰度版。存进 screenshots/。

interface ShotStats { p01: number; p50: number; p99: number }

const SHOT_W = 1600, SHOT_H = 900;

/** 按给定参数渲染一帧 1600×900，拷到 2D 画布上。 */
/** 截图用的时间（秒）。阵风的开始时刻是真实时间，所以里程碑截图里默认无风 */
const shotCtl = { time: 0 };

function renderFrame(archDeg: number, chaos: number, bloom: boolean, debug = 0, sun: [number, number] = SUN_OUT) {
  const saved = { ...params };
  const savedSun = sunBase.clone();
  sunBase.set(...sun);
  Object.assign(params, { archDeg, chaos, bloom, frozenTime: shotCtl.time });
  brickUniforms.uDebug.value = debug;
  setSize(SHOT_W, SHOT_H, 1);
  render();
  const c = document.createElement('canvas');
  c.width = SHOT_W;
  c.height = SHOT_H;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(renderer.domElement, 0, 0);
  brickUniforms.uDebug.value = 0;
  sunBase.copy(savedSun);
  Object.assign(params, saved);
  fit();
  return { canvas: c, ctx };
}

async function save(name: string, canvas: OffscreenCanvas) {
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  await fetch(`/__shot?name=${encodeURIComponent(name.replace(/\.png$/, ''))}`, { method: 'POST', body: blob });
}

/** 局部放大（最近邻），用来检查纸纹、叶影边缘这类细节。 */
async function crop(name: string, archDeg: number, chaos: number, x: number, y: number, w: number, h: number, scale = 5) {
  const { canvas } = renderFrame(archDeg, chaos, false);
  const out = new OffscreenCanvas(w * scale, h * scale);
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(canvas, x, y, w, h, 0, 0, w * scale, h * scale);
  await save(name, out);
}

/** “极薄”一档占砖块面积的比例（按像素数）。 */
function thinFraction(archDeg: number, chaos: number): number {
  const count = (debug: number) => {
    shared.uMask.value = 0;
    const { ctx } = renderFrame(archDeg, chaos, false, debug);
    const d = ctx.getImageData(0, 0, SHOT_W, SHOT_H).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 250 && d[i + 1] < 5 && d[i + 2] > 250) n++;
    return n;
  };
  return count(1) / Math.max(1, count(2));
}

/**
 * 发丝缝检查：藏起枝条，把砖画成纯色，数树冠内部（四周 r 像素处都是砖）不是纯砖色的像素。
 * 返回 [漏光像素数, 砖块像素数]。可顺手把这一帧存成图。
 */
async function leak(archDeg: number, chaos: number, r = 6, saveAs?: string): Promise<[number, number]> {
  if (branchMesh) branchMesh.visible = false;
  const { canvas, ctx } = renderFrame(archDeg, chaos, false, 2);
  if (branchMesh) branchMesh.visible = true;
  const W = SHOT_W, H = SHOT_H;
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  const solid = (x: number, y: number) => d[(y * W + x) * 4 + 1] < 3;
  let n = 0, bricks = 0;
  for (let y = r; y < H - r; y++) {
    for (let x = r; x < W - r; x++) {
      if (solid(x, y)) { bricks++; continue; }
      if (solid(x - r, y) && solid(x + r, y) && solid(x, y - r) && solid(x, y + r)) {
        n++;
        const i = (y * W + x) * 4;
        d[i] = 0; d[i + 1] = 255; d[i + 2] = 0;
      }
    }
  }
  if (saveAs) {
    ctx.putImageData(img, 0, 0);
    const out = new OffscreenCanvas(W, H);
    out.getContext('2d')!.drawImage(canvas, 0, 0);
    await save(saveAs, out);
  }
  return [n, bricks];
}

async function shot(name: string, archDeg: number, chaos: number, bloom: boolean, sunInside = false): Promise<ShotStats> {
  const W = SHOT_W, H = SHOT_H;
  const { canvas: ours, ctx: octx } = renderFrame(archDeg, chaos, bloom, 0, sunInside ? SUN_IN : SUN_OUT);

  // 不用 <img>.decode() 和 <canvas>.toBlob()：页面在后台时它们会一直挂着
  const ref = await createImageBitmap(await (await fetch('/Materials/reference.png')).blob());

  const cw = 1200, ch = 675;
  const out = new OffscreenCanvas(cw * 2, ch * 2);
  const ctx = out.getContext('2d')!;
  ctx.drawImage(ref, 0, 0, cw, ch);
  ctx.drawImage(ours, cw, 0, cw, ch);
  ctx.filter = 'grayscale(1)';
  ctx.drawImage(ref, 0, ch, cw, ch);
  ctx.drawImage(ours, cw, ch, cw, ch);
  ctx.filter = 'none';
  ctx.font = '20px sans-serif';
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(cw + 8, 8, 330, 30);
  ctx.fillStyle = '#fff';
  ctx.fillText(`α_max ${archDeg}°  乱度 ${chaos}  辉光 ${bloom ? '开' : '关'}`, cw + 16, 30);

  await save(name, out);

  // 灰度自检用的明度分位数
  const data = octx.getImageData(0, 0, W, H).data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 4) {
    hist[Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2])]++;
  }
  const q = (f: number) => {
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= f * W * H) return v;
    }
    return 255;
  };
  return { p01: q(0.01), p50: q(0.5), p99: q(0.99) };
}

/** 柔度图：白 = 最软。 */
/** 左：全画面缩一半；右：粗主干一带放大。看枝条用 */
async function branchShot(name: string) {
  const auto = windRhythm.auto;
  windRhythm.auto = false;
  gusts.fill(null);
  stirs.fill(null);
  const t0 = shotCtl.time;
  shotCtl.time = 40;
  const { canvas } = renderFrame(params.archDeg, params.chaos, true);
  shotCtl.time = t0;
  windRhythm.auto = auto;
  const W = 800, H = 450, cx = 820, cy = 20, cw = 560, ch = 315, k = H / ch;
  const o = new OffscreenCanvas(W + Math.round(cw * k), H);
  const g = o.getContext('2d')!;
  g.drawImage(canvas, 0, 0, SHOT_W, SHOT_H, 0, 0, W, H);
  g.imageSmoothingEnabled = false;
  g.drawImage(canvas, cx, cy, cw, ch, W, 0, cw * k, H);
  await save(name, o);
}

async function softShot(name: string) {
  if (branchMesh) branchMesh.visible = false;
  const { canvas } = renderFrame(0, 0, false, 3);
  if (branchMesh) branchMesh.visible = true;
  const out = new OffscreenCanvas(SHOT_W, SHOT_H);
  out.getContext('2d')!.drawImage(canvas, 0, 0);
  await save(name, out);
}

if (import.meta.env.DEV) {
  Object.assign(window, {
    __fl: {
      params, layout, shot, crop, thinFraction, render, leak, softShot, shotCtl, renderFrame, blow, gusts, windRhythm, breeze, bigGust, brickUniforms, WIND, camera, DROOP_ROOT, STIR, stirs, PERF, ANALYSIS, boxes, clockNow, WEATHER, applyTier, branchShot, branchUniforms,
      msaa: () => [finalComposer.readBuffer.samples, finalComposer.writeBuffer.samples, renderer.capabilities.maxSamples],
    },
  });
}
