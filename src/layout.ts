// 布局数据的生成：格子、枝条、叶簇、起伏曲面、厚度场。
// 不依赖 three.js，固定随机种子，同样的参数永远得到同样的树冠。
// 坐标约定：基准面是水平面 y = y0，这里只处理面内坐标 (x, z)。

export interface CameraSpec {
  height: number;
  pitchDeg: number;
  fovYDeg: number;
  aspect: number;
}

export interface LayoutParams {
  seed: number;
  /** 正三角形砖的边长（米） */
  side: number;
  /** 叶簇半径范围 */
  clusterR: [number, number];
  /** 散边宽度，单位：砖（边长） */
  fringeBricks: number;
  /** 阶梯：沿基准方向切成几级 */
  stairLevels: number;
  /** 阶梯：走向的扭曲幅度（米） */
  stairWarp: number;
  /** 阶梯：坎最窄时占一级台阶长度的比例 */
  riserMin: number;
  /** 阶梯：薄度（1 − 噪声厚度）在这个区间内，坎从摊开过渡到最窄 */
  steepThin: [number, number];
  /** 叶簇鼓包的高度（米，归一化之前） */
  bumpAmp: number;
  /** 厚度场噪声频率（周期/米） */
  thickFreq: number;
  /** 枝条阴影的衰减距离（米）：暗色离开枝条多远就退掉 */
  branchShadow: number;
  /** 随机倾斜的最大角度（度） */
  randTiltDeg: number;
}

export const defaultParams: LayoutParams = {
  seed: 20261111,
  side: 0.37,
  clusterR: [1.0, 1.8],
  fringeBricks: 3,
  stairLevels: 3.5,
  stairWarp: 0.9,
  riserMin: 0.25,
  steepThin: [0.35, 0.6],
  bumpAmp: 0.0,
  thickFreq: 0.55,
  branchShadow: 0.5,
  randTiltDeg: 8,
};

export interface BranchPoint {
  x: number;
  z: number;
  /** 半宽 */
  w: number;
}
export type Polyline = BranchPoint[];

export interface Cluster {
  x: number;
  z: number;
  r: number;
}

export interface LayoutStats {
  count: number;
  /** |g| < 0.15 的砖的比例（目标 65%～70%） */
  flat: number;
  /** |g| > 0.6 的砖的比例（目标 20%～30%） */
  steep: number;
  /** 归一化后的最大 |g| */
  gMax: number;
  /** 归一化后的 h 的最大值（米 / tanα） */
  hMax: number;
}

export interface Layout {
  count: number;
  side: number;
  /** 每砖 4 个数：x, z, 朝向(+1 正放 / -1 倒放), 防闪烁的法向微偏移 */
  cell: Float32Array;
  /** 每砖 3 个数：h, ∂h/∂x, ∂h/∂z（同一个 h 的梯度） */
  surf: Float32Array;
  /** 每砖 4 个数：随机倾斜向量 x, z；噪声厚度 0..1；枝条阴影 0..1 */
  rand: Float32Array;
  /** 每砖 2 个数：明度抖动、色相抖动，均在 -1..1 */
  jitter: Float32Array;
  branches: Polyline[];
  clusters: Cluster[];
  /** 厚度场的贴图（双通道，0..255：噪声厚度、枝条阴影），覆盖基准面内 [minX,maxX]×[minZ,maxZ] */
  thickTex: { data: Uint8Array; size: number; minX: number; minZ: number; maxX: number; maxZ: number };
  stats: LayoutStats;
}

// ---------- 随机与噪声 ----------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Noise2 = (x: number, y: number) => number;

/** 二维 Perlin 噪声，输出大致在 -1..1。 */
function makeNoise(rand: () => number): Noise2 {
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = p[i];
    p[i] = p[j];
    p[j] = t;
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const grad = (h: number, x: number, y: number) => {
    const a = h * (Math.PI / 128);
    return Math.cos(a) * x + Math.sin(a) * y;
  };
  return (x, y) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const X = xi & 255;
    const Y = yi & 255;
    const u = fade(xf);
    const v = fade(yf);
    const aa = perm[perm[X] + Y];
    const ba = perm[perm[X + 1] + Y];
    const ab = perm[perm[X] + Y + 1];
    const bb = perm[perm[X + 1] + Y + 1];
    const x1 = grad(aa, xf, yf) + u * (grad(ba, xf - 1, yf) - grad(aa, xf, yf));
    const x2 = grad(ab, xf, yf - 1) + u * (grad(bb, xf - 1, yf - 1) - grad(ab, xf, yf - 1));
    return (x1 + v * (x2 - x1)) * 1.41;
  };
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

// ---------- 镜头（只用来确定树冠摆在哪里） ----------

/** 屏幕 NDC 坐标 (-1..1) 对应的视线，与高度差为 dy 的水平面的交点。 */
export function ndcToPlane(cam: CameraSpec, dy: number, nx: number, ny: number): [number, number] {
  const p = (cam.pitchDeg * Math.PI) / 180;
  const tv = Math.tan((cam.fovYDeg * Math.PI) / 360);
  const th = tv * cam.aspect;
  // 前 f = (0, sin p, -cos p)，右 r = (1, 0, 0)，上 u = (0, cos p, sin p)
  const dx = nx * th;
  const dyy = Math.sin(p) + ny * tv * Math.cos(p);
  const dz = -Math.cos(p) + ny * tv * Math.sin(p);
  const t = dy / dyy;
  return [dx * t, dz * t];
}

// ---------- 枝条 ----------

function growBranches(rand: () => number, start: [number, number], end: [number, number]): Polyline[] {
  const out: Polyline[] = [];
  const grow = (x: number, z: number, ang: number, len: number, w0: number, level: number) => {
    const n = Math.max(8, Math.round(len / 0.2));
    const step = len / n;
    const bend = (rand() - 0.5) * 0.7;
    const pts: Polyline = [];
    const angs: number[] = [];
    let a = ang;
    let wob = 0;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      // 粗细：整体收细，叠一点起伏；末级收成细枝
      const taper = level === 2 ? 1 - 0.93 * t : 1 - 0.62 * t;
      const w = w0 * taper * (1 + 0.1 * Math.sin(t * 9 + level * 2.1));
      pts.push({ x, z, w });
      angs.push(a);
      wob = wob * 0.7 + (rand() - 0.5) * 0.09;
      // 弯曲 + 抖动，再轻轻拉回原方向，免得整根枝条拐跑
      a += bend / n + wob + (ang + bend * t - a) * 0.12;
      x += Math.cos(a) * step;
      z += Math.sin(a) * step;
    }
    out.push(pts);
    if (level >= 2) return;
    const kids = level === 0 ? 3 : 2;
    let sideSign = rand() < 0.5 ? 1 : -1;
    for (let k = 0; k < kids; k++) {
      const t = 0.22 + ((k + 0.25 + rand() * 0.5) / kids) * 0.62;
      const i = Math.min(n - 1, Math.round(t * n));
      const p = pts[i];
      const ca = angs[i] + sideSign * (0.5 + rand() * 0.4);
      const cl = len * (0.42 + rand() * 0.16) * (level === 0 ? 1 : 0.9);
      grow(p.x, p.z, ca, cl, p.w * 0.62, level + 1);
      sideSign = -sideSign;
    }
  };
  const ang = Math.atan2(end[1] - start[1], end[0] - start[0]);
  const len = Math.hypot(end[0] - start[0], end[1] - start[1]);
  grow(start[0], start[1], ang, len, 0.2, 0);
  return out;
}

function distToBranches(branches: Polyline[], x: number, z: number): number {
  let best = Infinity;
  for (const pl of branches) {
    for (let i = 0; i < pl.length - 1; i++) {
      const a = pl[i];
      const b = pl[i + 1];
      const ex = b.x - a.x;
      const ez = b.z - a.z;
      const t = clamp01(((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez));
      const d = Math.hypot(x - a.x - ex * t, z - a.z - ez * t) - (a.w + (b.w - a.w) * t);
      if (d < best) best = d;
    }
  }
  return Math.max(0, best);
}

// ---------- 主流程 ----------

export function buildLayout(params: LayoutParams, cam: CameraSpec, canopyDy: number): Layout {
  const rand = mulberry32(params.seed);
  const nStair = makeNoise(rand); // 扭曲阶梯走向的低频噪声
  makeNoise(rand); // 旧版用过的噪声：留着只为不打乱后面的随机序列
  const nThick = makeNoise(rand);
  const nThick2 = makeNoise(rand);

  // 1. 枝条：从画面右上方伸入，指向左下
  const start = ndcToPlane(cam, canopyDy, 1.12, 0.78);
  const end = ndcToPlane(cam, canopyDy, -0.42, -0.5);
  const branches = growBranches(rand, start, end);

  // 2. 叶簇：沿枝条撒圆盘，间距略小于半径
  const clusters: Cluster[] = [];
  const [r0, r1] = params.clusterR;
  for (const pl of branches) {
    let acc = Infinity;
    let lastR = 0;
    for (let i = 0; i < pl.length; i++) {
      if (i > 0) acc += Math.hypot(pl[i].x - pl[i - 1].x, pl[i].z - pl[i - 1].z);
      const isTip = i === pl.length - 1;
      if (acc >= lastR * 0.8 || isTip) {
        const r = r0 + rand() * (r1 - r0);
        const off = r * 0.25;
        clusters.push({ x: pl[i].x + (rand() - 0.5) * off, z: pl[i].z + (rand() - 0.5) * off, r });
        acc = 0;
        lastR = r;
      }
    }
  }

  // 3. 起伏曲面 h = 单向阶梯 + 叶簇鼓包（未归一化）
  // 沿基准方向 u（枝条根部 → 天空留白）h 只降不升，树冠外缘下垂。
  // 低频噪声扭曲坐标后切成几级平滑的阶梯：台面平缓，台面之间是坎。
  // 坎的宽度沿走向变化，由厚度场决定：叶丛薄且远离枝条处坎窄而陡，其余地方坎摊开成缓坡。
  {
    // 以前的高度场在这里消耗过一段随机数；照原样空转掉，
    // 好让散边、单砖抖动、随机倾斜和之前的版本逐砖一致，只有 h 变了。
    let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
    for (const c of clusters) {
      bx0 = Math.min(bx0, c.x - c.r); bx1 = Math.max(bx1, c.x + c.r);
      bz0 = Math.min(bz0, c.z - c.r); bz1 = Math.max(bz1, c.z + c.r);
    }
    const burn = Math.round(((bx1 - bx0) * (bz1 - bz0) * 0.3) / (0.45 * 0.95)) * 7;
    for (let i = 0; i < burn; i++) rand();
  }
  const uLen = Math.hypot(end[0] - start[0], end[1] - start[1]);
  const ux = (end[0] - start[0]) / uLen, uz = (end[1] - start[1]) / uLen;
  let cMin = Infinity, cMax = -Infinity;
  for (const c of clusters) {
    const cc = (c.x - start[0]) * ux + (c.z - start[1]) * uz;
    cMin = Math.min(cMin, cc - c.r);
    cMax = Math.max(cMax, cc + c.r);
  }
  const smooth01 = (lo: number, hi: number, x: number) => {
    const t = clamp01((x - lo) / (hi - lo));
    return t * t * (3 - 2 * t);
  };
  const stair = (x: number, z: number) => {
    // 扭曲幅度 × 噪声梯度 < 1，保证沿 u 仍然单调
    const c = (x - start[0]) * ux + (z - start[1]) * uz + params.stairWarp * nStair(x * 0.3, z * 0.3);
    const v = ((c - cMin) / (cMax - cMin)) * params.stairLevels;
    const k = Math.floor(v);
    // 陡度：只有叶丛薄、且离枝条远的地方才允许坎收窄
    const [tn, tb] = thickAt(x, z);
    const steep = smooth01(params.steepThin[0], params.steepThin[1], 1 - tn) * (1 - smooth01(0.08, 0.45, tb));
    const w = 1 + (params.riserMin - 1) * steep;          // 坎占一级台阶长度的比例
    const r = clamp01((v - k - 0.5) / w + 0.5);
    const sStep = r * r * r * (r * (r * 6 - 15) + 10);    // 两端一、二阶导数都为 0，h 处处平滑
    return -(k + sStep);
  };
  const bumps = (x: number, z: number) => {
    let b = 0;
    for (const c of clusters) {
      const q = ((x - c.x) * (x - c.x) + (z - c.z) * (z - c.z)) / (c.r * c.r);
      if (q < 1) b = Math.max(b, (1 - q) * (1 - q));
    }
    return b * params.bumpAmp;
  };
  const hRaw = (x: number, z: number) => stair(x, z) + bumps(x, z);

  // 4. 格子：全局正三角形网格，区域内每格一块砖
  const s = params.side;
  const rowH = (s * Math.sqrt(3)) / 2;
  const band = params.fringeBricks * s;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const c of clusters) {
    minX = Math.min(minX, c.x - c.r - band);
    maxX = Math.max(maxX, c.x + c.r + band);
    minZ = Math.min(minZ, c.z - c.r - band);
    maxZ = Math.max(maxZ, c.z + c.r + band);
  }
  const j0 = Math.floor(minZ / rowH), j1 = Math.ceil(maxZ / rowH);
  const k0 = Math.floor(minX / s) - 1, k1 = Math.ceil(maxX / s) + 1;

  // 厚度场分两个分量，着色时各管各的：
  //   噪声厚度（0..1）：低频噪声，只在“主体”和“透亮”之间调节
  //   枝条阴影（0..1）：贴着枝条为 1，两三块砖之外衰减到 0，只有它能把砖压到暗档
  const thickAt = (x: number, z: number): [number, number] => {
    const dB = distToBranches(branches, x, z);
    const f = params.thickFreq;
    const n = nThick(x * f, z * f) + 0.45 * nThick2(x * f * 2.3, z * f * 2.3);
    return [clamp01(0.5 + 0.62 * n), Math.exp(-dB / params.branchShadow)];
  };
  // 同一张厚度场烘成贴图（R：噪声厚度，G：枝条阴影），给片元着色器在砖内连续采样
  const TEX = 192;
  const thickData = new Uint8Array(TEX * TEX * 2);
  for (let j = 0; j < TEX; j++) {
    for (let i = 0; i < TEX; i++) {
      const x = minX + ((i + 0.5) / TEX) * (maxX - minX);
      const z = minZ + ((j + 0.5) / TEX) * (maxZ - minZ);
      const [tn, tb] = thickAt(x, z);
      thickData[(j * TEX + i) * 2] = Math.round(tn * 255);
      thickData[(j * TEX + i) * 2 + 1] = Math.round(tb * 255);
    }
  }

  const cell: number[] = [];
  const surfRaw: number[] = [];
  const randOut: number[] = [];
  const jitter: number[] = [];
  const maxTilt = Math.tan((params.randTiltDeg * Math.PI) / 180);
  const eps = 0.01;

  for (let j = j0; j <= j1; j++) {
    const zj = j * rowH;
    const x0 = (((j % 2) + 2) % 2) * (s / 2);
    for (let k = k0; k <= k1; k++) {
      for (let flip = 1; flip >= -1; flip -= 2) {
        // 正放：重心在行内 1/3 高处；倒放：2/3 高处，且右移半格
        const cx = flip === 1 ? x0 + (k + 0.5) * s : x0 + (k + 1) * s;
        const cz = flip === 1 ? zj + rowH / 3 : zj + (2 * rowH) / 3;
        // 每格固定消耗同样多的随机数，区域变了砖的随机属性也不变
        const rKeep = rand(), rAng = rand(), rMag = rand(), rLum = rand(), rHue = rand(), rOff = rand();

        let d = Infinity;
        for (const c of clusters) d = Math.min(d, Math.hypot(cx - c.x, cz - c.z) - c.r);
        if (d > band) continue;
        if (d > 0) {
          // 散边：保留概率从 1 降到 0。它是固定轮廓，不是缝。
          const p = 1 - d / band;
          if (rKeep > p * p * 0.85) continue;
        }

        // g 是最终 h 的梯度（中心差分）
        const h = hRaw(cx, cz);
        const gx = (hRaw(cx + eps, cz) - hRaw(cx - eps, cz)) / (2 * eps);
        const gz = (hRaw(cx, cz + eps) - hRaw(cx, cz - eps)) / (2 * eps);

        const [thick, branchShade] = thickAt(cx, cz);

        const ang = rAng * Math.PI * 2;
        const mag = maxTilt * Math.sqrt(rMag);
        cell.push(cx, cz, flip, (flip === 1 ? 0 : 0.0012) + rOff * 0.0008);
        surfRaw.push(h, gx, gz);
        randOut.push(Math.cos(ang) * mag, Math.sin(ang) * mag, thick, branchShade);
        jitter.push(rLum * 2 - 1, rHue * 2 - 1);
      }
    }
  }

  // 5. 归一化：|g| 的第 95 百分位 = 1，h 的最小值 = 0（砖只往上抬）
  const count = cell.length / 4;
  const mags = new Float64Array(count);
  let hMin = Infinity;
  for (let i = 0; i < count; i++) {
    mags[i] = Math.hypot(surfRaw[i * 3 + 1], surfRaw[i * 3 + 2]);
    hMin = Math.min(hMin, surfRaw[i * 3]);
  }
  const sorted = Array.from(mags).sort((a, b) => a - b);
  const p95 = sorted[Math.min(count - 1, Math.floor(count * 0.95))] || 1;
  const surf = new Float32Array(count * 3);
  let flat = 0, steep = 0, gMax = 0, hMax = 0;
  for (let i = 0; i < count; i++) {
    surf[i * 3] = (surfRaw[i * 3] - hMin) / p95;
    surf[i * 3 + 1] = surfRaw[i * 3 + 1] / p95;
    surf[i * 3 + 2] = surfRaw[i * 3 + 2] / p95;
    const g = mags[i] / p95;
    if (g < 0.15) flat++;
    if (g > 0.6) steep++;
    gMax = Math.max(gMax, g);
    hMax = Math.max(hMax, surf[i * 3]);
  }

  return {
    count,
    side: s,
    cell: new Float32Array(cell),
    surf,
    rand: new Float32Array(randOut),
    jitter: new Float32Array(jitter),
    branches,
    clusters,
    thickTex: { data: thickData, size: TEX, minX, minZ, maxX, maxZ },
    stats: { count, flat: flat / count, steep: steep / count, gMax, hMax },
  };
}
