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
  /** 陡坎：候选点的薄度下限（越高陡坎越少） */
  scarpThin: number;
  /** 陡坎：彼此的最小间距（米） */
  scarpSpacing: number;
  /** 陡坎：离树冠边界至少多远（米） */
  scarpInset: number;
  /** 陡坎：半宽（米），正中心坡最陡 */
  scarpCore: number;
  /** 陡坎：沿走向的半长（米） */
  scarpLength: number;
  /** 陡坎：高度差收回 0 的距离，是半宽的几倍（越大远处越平） */
  scarpReturn: number;
  /** 叶簇鼓包的高度（米，归一化之前） */
  bumpAmp: number;
  /** 厚度场噪声频率（周期/米） */
  thickFreq: number;
  /** 枝条阴影的衰减距离（米）：暗色离开主干和一级枝多远就退掉 */
  branchShadow: number;
  /** 随机倾斜的最大角度（度） */
  randTiltDeg: number;
  /** 枝梢的墨色往两侧叶丛里渗多远（米） */
  tipBleed: number;
  /** 离主干和一级枝多远算“空当中间”（米） */
  gapReach: number;
  /** 空当中间比枝条旁边薄多少（厚度场 0..1 上的幅度） */
  gapThin: number;
  /** 主干：每根是 [起点 NDC x, y, 终点 NDC x, y, 根部半宽（米）] */
  mains: [number, number, number, number, number][];
  /** 指定的大枝：从第 trunk 根主干的 at 处（沿长度的比例）岔出，伸向屏幕上的 to 点；w 是相对母枝的粗细 */
  limbs: { trunk: number; at: number; to: [number, number]; w: number }[];
  /** 天空留白的边界：屏幕上从 A 到 B 的一条线（NDC），左下一侧是天空 */
  skyLine: [number, number, number, number];
  /** 只生成镜头视锥内的砖，外加这么多余量（NDC） */
  frameMargin: number;
}

export const defaultParams: LayoutParams = {
  seed: 20261111,
  side: 0.37 * (2 / 3),
  clusterR: [1.0, 1.8],
  fringeBricks: 6,
  scarpThin: 0.68,
  scarpSpacing: 1.3,
  scarpInset: 0.5,
  scarpCore: 0.2,
  scarpLength: 0.45,
  scarpReturn: 2,
  bumpAmp: 0.0,
  thickFreq: 1.1,
  branchShadow: 0.3,
  randTiltDeg: 8,
  tipBleed: 0.14,
  gapReach: 0.8,
  gapThin: 0,
  mains: [
    [1.25, 1.15, -0.85, 0.62, 0.15],
    [1.3, 0.7, -0.36, -0.3, 0.16],
    [1.3, 0.3, 0.15, -0.7, 0.14],
  ],
  limbs: [
    // 从最上面那根主干往左上角伸一根大枝
    { trunk: 0, at: 0.42, to: [-1.08, 0.98], w: 0.7 },
  ],
  skyLine: [-1.0, 0.38, 0.22, -1.0],
  frameMargin: 0.3,
};

export interface BranchPoint {
  /** 末梢化开的程度：0 = 实，1 = 梢尖（只有收尖的枝条末段大于 0） */
  f?: number;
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
  /** 归一化后 h 的最大、最小值（米 / tanα）；均值为 0 */
  hMax: number;
  hMin: number;
  /** 陡坎的个数 */
  scarps: number;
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
  /** 每砖 2 个数：柔度 0..1（离主干和一级枝越远、叶丛越薄，越容易被风吹动）；枝梢程度 0..1（只看离主干和一级枝的距离） */
  soft: Float32Array;
  branches: Polyline[];
  /** 每根枝条的级别：0 主干，1、2 逐级分叉，3 末梢短枝 */
  branchLevels: number[];
  clusters: Cluster[];
  /** 厚度场的贴图（RGBA，0..255：噪声厚度、枝条阴影、枝梢渗染、另一套亮团），覆盖基准面内 [minX,maxX]×[minZ,maxZ] */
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

/** 高度差为 dy 的水平面上一点 (x, z) 在屏幕上的 NDC 坐标。 */
export function planeToNdc(cam: CameraSpec, dy: number, x: number, z: number): [number, number] {
  const p = (cam.pitchDeg * Math.PI) / 180;
  const tv = Math.tan((cam.fovYDeg * Math.PI) / 360);
  const depth = dy * Math.sin(p) - z * Math.cos(p);
  if (depth <= 1e-3) return [Infinity, Infinity];
  return [x / (depth * tv * cam.aspect), (dy * Math.cos(p) + z * Math.sin(p)) / (depth * tv)];
}

// ---------- 枝条 ----------

interface Trunk {
  start: [number, number];
  end: [number, number];
  w0: number;
}
interface Limb {
  trunk: number;
  at: number;
  to: [number, number];
  w: number;
}

/**
 * 枝条：一节一折的折线（不是平滑曲线）。
 * - 每隔一小段拐一个 15°～40° 的角；
 * - 分叉发生在折点上：子枝以 30°～60° 岔出，母枝往反方向略偏，分叉处略鼓；
 * - 每分一次叉细一级；末梢是带两三个折的短枝；
 * - 按级别逐层生长（先主干，再一级枝……），新的一节会避开已有的枝条，所以不交叉。
 */
function growBranches(
  rand: () => number,
  trunks: Trunk[],
  forced: Limb[],
  /** 伸进天空留白多深（米，正数表示已经越界） */
  over: (x: number, z: number) => number,
  /** 是否还在画面附近 */
  near: (x: number, z: number) => boolean,
): { branches: Polyline[]; levels: number[] } {
  const rad = (d: number) => (d * Math.PI) / 180;
  const range = (lo: number, hi: number) => lo + rand() * (hi - lo);
  const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

  const SEG: [number, number][] = [[0.5, 0.9], [0.34, 0.62], [0.22, 0.42], [0.13, 0.24]];
  const END_W = [0.5, 0.45, 0.4, 0.2];        // 末端粗细是起点的几成
  const CHILD_LEN: [number, number][] = [[0, 0], [2.8, 4.8], [1.2, 2.3], [0.4, 0.85]];
  const CHILD_W = [0, 0.66, 0.6, 0.6];       // 子枝起点粗细是母枝该处的几成
  const TWIG = 3;

  interface Seg { ax: number; az: number; bx: number; bz: number; w: number; owner: number }
  const segs: Seg[] = [];
  const distSeg = (q: Seg, x: number, z: number) => {
    const ex = q.bx - q.ax, ez = q.bz - q.az;
    const t = clamp01(((x - q.ax) * ex + (z - q.az) * ez) / (ex * ex + ez * ez || 1));
    return Math.hypot(x - q.ax - ex * t, z - q.az - ez * t);
  };
  /** 从 a 到 b 的新一节是否离所有别的枝条够远。 */
  const clear = (ax: number, az: number, bx: number, bz: number, w: number, owner: number, sx: number, sz: number, first: boolean, gap: number) => {
    for (const q of segs) {
      if (q.owner === owner) continue;
      // 刚从母枝上岔出来的头两节，不和岔出点所在的那几节母枝比
      if (first && distSeg(q, sx, sz) < 1e-4) continue;
      for (let k = 1; k <= 4; k++) {
        const t = k / 4;
        if (distSeg(q, ax + (bx - ax) * t, az + (bz - az) * t) < gap + q.w + w) return false;
      }
    }
    return true;
  };

  interface Job { x: number; z: number; dir: number; len: number; w0: number; level: number }
  const queue: Job[] = [];
  for (const t of trunks) {
    queue.push({
      x: t.start[0], z: t.start[1],
      dir: Math.atan2(t.end[1] - t.start[1], t.end[0] - t.start[0]),
      len: Math.hypot(t.end[0] - t.start[0], t.end[1] - t.start[1]),
      w0: t.w0, level: 0,
    });
  }

  const branches: Polyline[] = [];
  const levels: number[] = [];
  // 队列先进先出，子枝排在后面，所以天然是按级别一层层长
  for (let qi = 0; qi < queue.length; qi++) {
    const job = queue[qi];
    const { level } = job;
    const owner = branches.length;
    const gap = level >= TWIG ? 0.07 : level === 2 ? 0.11 : 0.16;
    const pts: Polyline = [{ x: job.x, z: job.z, w: job.w0 }];
    const mySegs: Seg[] = [];
    let { x, z, dir } = job;
    let dist = 0;
    let kink = rand() < 0.5 ? 1 : -1;
    let side = rand() < 0.5 ? 1 : -1;
    let untilFork = level === 0 ? 1 + Math.floor(rand() * 2) : 1 + Math.floor(rand() * 2);
    const widthAt = (d: number) => job.w0 * (1 - (1 - END_W[level]) * Math.min(1, d / job.len));
    let stopped = false;

    while (dist < job.len - 0.05) {
      const L = Math.min(range(...SEG[level]), Math.max(SEG[level][0] * 0.7, job.len - dist));
      let turn = 0;
      let childDir: number | null = null;
      if (pts.length > 1) {
        untilFork--;
        if (level < TWIG && untilFork <= 0) {
          // 分叉：子枝往一侧岔出，母枝往反方向略偏
          childDir = dir + side * rad(range(30, 60));
          turn = -side * rad(range(10, 22));
          side = -side;
          untilFork = 1 + Math.floor(rand() * 2);
        } else {
          // 折：大多数时候左右交替；偏离原方向太多就折回来
          if (rand() < 0.75) kink = -kink;
          const dev = wrap(dir - job.dir);
          if (Math.abs(dev) > rad(24)) kink = dev > 0 ? -1 : 1;
          turn = kink * rad(range(15, 40));
        }
      }
      const w = widthAt(dist + L);
      let ok = false;
      let nx = x, nz = z, nd = dir;
      for (const f of [1, 0.55, -0.6, -1, 1.5]) {
        nd = dir + turn * f;
        nx = x + Math.cos(nd) * L;
        nz = z + Math.sin(nd) * L;
        if (clear(x, z, nx, nz, w, owner, job.x, job.z, pts.length <= 2, gap)) { ok = true; break; }
      }
      if (!ok) { stopped = true; break; }

      if (childDir !== null) {
        const here = pts[pts.length - 1];
        const lv = level + 1;
        const remain = 1 - dist / job.len;
        queue.push({
          x, z, dir: childDir,
          len: range(...CHILD_LEN[lv]) * (lv === 1 ? 0.55 + 0.45 * remain : 1),
          w0: here.w * CHILD_W[lv], level: lv,
        });
        here.w *= 1.2; // 分叉处略鼓
      }
      mySegs.push({ ax: x, az: z, bx: nx, bz: nz, w, owner });
      x = nx; z = nz; dir = nd; dist += L;
      pts.push({ x, z, w });
      if (over(x, z) > 0.25 || (level > 0 && !near(x, z))) { stopped = true; break; }
    }

    // 只长出一节就被挡住的不要：那只是母枝上的一根刺
    if (pts.length < 3) continue;
    const tip = pts[pts.length - 1];
    if (level < TWIG && !stopped) {
      // 末端岔成两根短枝（蟹爪）
      const spread = rad(range(26, 42));
      for (const sgn of [1, -1]) {
        queue.push({ x, z, dir: dir + sgn * spread * range(0.8, 1.2), len: range(...CHILD_LEN[TWIG]), w0: tip.w * 0.8, level: TWIG });
      }
    } else {
      // 收尖：最后一节收成尖梢
      const m = pts.length - 1;
      if (m >= 3) pts[m - 2].w *= 0.85;
      if (m >= 2) pts[m - 1].w *= 0.6;
      tip.w = Math.min(tip.w, 0.006);
    }
    // 收尖的末梢往树冠里化开：沿枝条从 0（实）渐变到 1（梢尖）。
    // 末端还要岔出短枝的（没收尖）不化。
    if (tip.w <= 0.0061) {
      const acc = [0];
      for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
      const total = acc[acc.length - 1];
      const span = Math.min(total * 0.7, 0.9);
      for (let i = 0; i < pts.length; i++) pts[i].f = clamp01((acc[i] - (total - span)) / span);
    }
    // 指定的大枝：主干长完后，在它身上找最近的折点岔出去，排在所有一级枝前面先长
    if (level === 0) {
      for (const lb of forced) {
        if (lb.trunk !== qi) continue;
        let best = 1, acc = 0, bestErr = Infinity;
        for (let i = 1; i < pts.length - 1; i++) {
          acc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
          const err = Math.abs(acc / dist - lb.at);
          if (err < bestErr) { bestErr = err; best = i; }
        }
        const node = pts[best];
        queue.splice(trunks.length, 0, {
          x: node.x, z: node.z,
          dir: Math.atan2(lb.to[1] - node.z, lb.to[0] - node.x),
          len: Math.hypot(lb.to[0] - node.x, lb.to[1] - node.z),
          w0: node.w * lb.w, level: 1,
        });
        node.w *= 1.15;
      }
    }
    segs.push(...mySegs);
    branches.push(pts);
    levels.push(level);
  }
  return { branches, levels };
}

// ---------- 主流程 ----------

export function buildLayout(params: LayoutParams, cam: CameraSpec, canopyDy: number): Layout {
  const rand = mulberry32(params.seed);
  const nThick = makeNoise(rand);
  const nThick2 = makeNoise(rand);
  const nEdge = makeNoise(rand);

  // 天空留白：屏幕上的一条线映到基准面上仍是直线。sky(x,z) > 0 表示在留白一侧（米）。
  const [ax, az] = ndcToPlane(cam, canopyDy, params.skyLine[0], params.skyLine[1]);
  const [bx, bz] = ndcToPlane(cam, canopyDy, params.skyLine[2], params.skyLine[3]);
  const ll = Math.hypot(bx - ax, bz - az);
  // 法向指向留白（左下）一侧；边界线用低频噪声弯一弯，不是一刀直线
  let lnx = (bz - az) / ll, lnz = -(bx - ax) / ll;
  {
    const [sx, sz] = ndcToPlane(cam, canopyDy, -0.95, -0.95);
    if ((sx - ax) * lnx + (sz - az) * lnz < 0) { lnx = -lnx; lnz = -lnz; }
  }
  const sky = (x: number, z: number) =>
    (x - ax) * lnx + (z - az) * lnz + 1.0 * nEdge(x * 0.3 + 7.1, z * 0.3 - 3.7) + 0.4 * nEdge(x * 0.85 - 2.3, z * 0.85 + 5.9);

  // 1. 枝条：几根主枝从画面右上方伸入，指向左下，各分叉两级
  const trunks: Trunk[] = params.mains.map((m) => ({
    start: ndcToPlane(cam, canopyDy, m[0], m[1]),
    end: ndcToPlane(cam, canopyDy, m[2], m[3]),
    w0: m[4],
  }));
  const { branches, levels: branchLevels } = growBranches(
    rand,
    trunks,
    params.limbs.map((l) => ({ ...l, to: ndcToPlane(cam, canopyDy, l.to[0], l.to[1]) })),
    sky,
    (x, z) => {
    const [nx, ny] = planeToNdc(cam, canopyDy, x, z);
    return Math.abs(nx) < 1.5 && Math.abs(ny) < 1.5;
  });
  // 叶簇和枝条阴影只跟主干、一级枝、二级枝走；末梢短枝不算
  const limbs = branches.filter((_, i) => branchLevels[i] < 3);
  const heavy = branches.filter((_, i) => branchLevels[i] < 2);

  // 2. 叶簇：沿枝条撒圆盘，间距略小于半径；圆心伸进留白的不要
  const clusters: Cluster[] = [];
  const [r0, r1] = params.clusterR;
  for (const pl of limbs) {
    let acc = Infinity;
    let lastR = 0;
    for (let i = 0; i < pl.length; i++) {
      if (i > 0) acc += Math.hypot(pl[i].x - pl[i - 1].x, pl[i].z - pl[i - 1].z);
      const isTip = i === pl.length - 1;
      if (acc >= lastR * 0.8 || isTip) {
        const r = r0 + rand() * (r1 - r0);
        const off = r * 0.25;
        const cx = pl[i].x + (rand() - 0.5) * off, cz = pl[i].z + (rand() - 0.5) * off;
        acc = 0;
        lastR = r;
        if (sky(cx, cz) > -0.45 * r) continue;
        clusters.push({ x: cx, z: cz, r });
      }
    }
  }

  // 树冠区域的有向距离（负数在内部）：叶簇圆盘的并集，
  // 加上离留白足够远的整片内部（枝条之间不留天窗），再减去留白。
  const region = (x: number, z: number) => {
    let d = Infinity;
    for (const c of clusters) d = Math.min(d, Math.hypot(x - c.x, z - c.z) - c.r);
    const sk = sky(x, z);
    d = Math.min(d, sk + 2.6);
    return Math.max(d, sk - 0.9);
  };

  // 主干和一级枝是“骨架”：离它们的距离决定叶丛厚薄、哪里压平、哪里能裂。
  // 返回：到骨架的距离（米）、枝条阴影（0..1）、最近那一节的方向。
  const skeleton = (x: number, z: number) => {
    let dist = Infinity, shade = 0, tx = 1, tz = 0;
    for (const pl of heavy) {
      for (let i = 0; i < pl.length - 1; i++) {
        const a = pl[i], b = pl[i + 1];
        const ex = b.x - a.x, ez = b.z - a.z;
        const t = clamp01(((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez));
        const w = a.w + (b.w - a.w) * t;
        const d = Math.max(0, Math.hypot(x - a.x - ex * t, z - a.z - ez * t) - w);
        if (d < dist) { dist = d; tx = ex; tz = ez; }
        // 深色贴着枝条最深，一两块砖之外退掉；枝条越细影子越淡
        const v = Math.exp(-d / params.branchShadow) * clamp01(0.35 + w / 0.07);
        if (v > shade) shade = v;
      }
    }
    const l = Math.hypot(tx, tz) || 1;
    return { dist, shade, tx: tx / l, tz: tz / l };
  };
  const smooth01 = (lo: number, hi: number, x: number) => {
    const t = clamp01((x - lo) / (hi - lo));
    return t * t * (3 - 2 * t);
  };

  // 厚度场分两个分量，着色时各管各的：
  //   叶丛厚度（0..1）：低频噪声成团，再叠上“离骨架越远越薄”——枝条之间的空当中间最薄
  //   枝条阴影（0..1）：只有它能把砖压到暗档
  const thickAt = (x: number, z: number): [number, number, number] => {
    const f = params.thickFreq;
    // 中等尺度的噪声为主：一团约 4～8 块砖；再叠一层更大的起伏，免得团块大小太一律
    const n = nThick(x * f, z * f) + 0.3 * nThick2(x * f * 0.45, z * f * 0.45);
    const sk = skeleton(x, z);
    const open = smooth01(0.2, params.gapReach, sk.dist);   // 0 贴着骨架，1 在空当中间
    const thick = clamp01(0.5 + 0.7 * n + params.gapThin * (0.45 - open));   // 离骨架的距离只是轻微的偏向
    return [thick, sk.shade, open];
  };

  // 3. 起伏曲面 h = 一组局部陡坎 + 叶簇鼓包（未归一化）
  // 有升有降、均值为 0。每个陡坎穿过一个薄叶团块的中心：团块一侧略高、一侧略低，
  // 正中心坡最陡，往外高度差缓缓收回到 0。没有平顶，也没有围成环的等高线。
  const inFrame = (x: number, z: number, margin: number) => {
    const [nx, ny] = planeToNdc(cam, canopyDy, x, z);
    return Math.abs(nx) <= 1 + margin && Math.abs(ny) <= 1 + margin;
  };
  interface Scarp { x: number; z: number; cos: number; sin: number; rc: number; rho: number; R: number; amp: number; bend: number }
  const scarps: Scarp[] = [];
  {
    // 候选点：树冠内部、叶丛薄且远离枝条的地方。按薄度从高到低贪心选取，彼此保持间距。
    const cands: { x: number; z: number; sc: number }[] = [];
    let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
    for (const [nx, ny] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const [x, z] = ndcToPlane(cam, canopyDy, nx, ny);
      bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x);
      bz0 = Math.min(bz0, z); bz1 = Math.max(bz1, z);
    }
    const step = 0.2;
    for (let z = bz0; z <= bz1; z += step) {
      for (let x = bx0; x <= bx1; x += step) {
        if (region(x, z) > -params.scarpInset) continue;
        if (!inFrame(x, z, 0)) continue;
        // 裂口的位置只由团块噪声决定：可以紧贴粗枝，也可以开在粗枝背后（被剪影挡住）
        const [tn] = thickAt(x, z);
        const sc = 1 - tn;
        if (sc >= params.scarpThin) cands.push({ x, z, sc });
      }
    }
    cands.sort((p, q) => q.sc - p.sc);
    for (const c of cands) {
      if (scarps.some((q) => Math.hypot(q.x - c.x, q.z - c.z) < params.scarpSpacing)) continue;
      // 每个陡坎自己的随机数由位置决定，不动主随机序列
      const r = mulberry32((Math.imul(Math.round(c.x * 50), 73856093) ^ Math.imul(Math.round(c.z * 50), 19349663) ^ params.seed) >>> 0);
      r();
      // 走向大致顺着最近的骨架枝条：裂口沿空当排成一条光的通道
      const sk = skeleton(c.x, c.z);
      const ang = Math.atan2(sk.tz, sk.tx) + Math.PI / 2 + (r() < 0.5 ? Math.PI : 0) + (r() - 0.5) * 0.9;
      const rc = params.scarpCore * (0.8 + 0.4 * r());     // 陡坎半宽：正中心坡最陡
      const rho = params.scarpLength * (0.75 + 0.5 * r()); // 沿走向的半长
      scarps.push({
        x: c.x, z: c.z, cos: Math.cos(ang), sin: Math.sin(ang),
        rc, rho, R: rc * params.scarpReturn, amp: rc, bend: (r() - 0.5) * 0.6,
      });
    }
  }
  const scarpH = (x: number, z: number) => {
    let h = 0;
    for (const q of scarps) {
      const dx = x - q.x, dz = z - q.z;
      const eta = -dx * q.sin + dz * q.cos;               // 沿陡坎走向
      const xi = dx * q.cos + dz * q.sin + q.bend * eta * eta; // 垂直走向，带一点弯
      const along = Math.exp(-Math.pow(eta / q.rho, 4));  // 走向上的范围：一团，不是一条带子
      const back = Math.exp(-(xi / q.R) * (xi / q.R));    // 高度差在远处缓缓收回 0
      h += q.amp * Math.tanh(xi / q.rc) * along * back;   // 中心坡度 = amp / rc = 1
    }
    return h;
  };
  const bumps = (x: number, z: number) => {
    let b = 0;
    for (const c of clusters) {
      const q = ((x - c.x) * (x - c.x) + (z - c.z) * (z - c.z)) / (c.r * c.r);
      if (q < 1) b = Math.max(b, (1 - q) * (1 - q));
    }
    return b * params.bumpAmp;
  };
  const hRaw = (x: number, z: number) => scarpH(x, z) + bumps(x, z);

  // 4. 格子：全局正三角形网格，区域内每格一块砖
  const s = params.side;
  const rowH = (s * Math.sqrt(3)) / 2;
  const band = params.fringeBricks * s;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  // 只铺镜头视锥覆盖的范围，外加一圈余量
  for (const [nx, ny] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const m = 1 + params.frameMargin;
    const [x, z] = ndcToPlane(cam, canopyDy, nx * m, ny * m);
    minX = Math.min(minX, x - s); maxX = Math.max(maxX, x + s);
    minZ = Math.min(minZ, z - s); maxZ = Math.max(maxZ, z + s);
  }
  const j0 = Math.floor(minZ / rowH), j1 = Math.ceil(maxZ / rowH);
  const k0 = Math.floor(minX / s) - 1, k1 = Math.ceil(maxX / s) + 1;

  // 同一张厚度场烘成贴图（R：噪声厚度，G：枝条阴影），给片元着色器在砖内连续采样
  const TEX = 448;
  // 第三个通道：枝梢渗进叶丛的墨色。只在收尖的末梢两侧一小圈，越往梢上越宽。
  const tipSegs: { a: BranchPoint; b: BranchPoint }[] = [];
  for (const pl of branches) {
    for (let i = 0; i < pl.length - 1; i++) if ((pl[i + 1].f ?? 0) > 0) tipSegs.push({ a: pl[i], b: pl[i + 1] });
  }
  const stainAt = (x: number, z: number) => {
    let best = 0;
    for (const { a, b } of tipSegs) {
      const ex = b.x - a.x, ez = b.z - a.z;
      const t = clamp01(((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez));
      const d = Math.hypot(x - a.x - ex * t, z - a.z - ez * t);
      if (d > 0.3) continue;
      const f = (a.f ?? 0) + ((b.f ?? 0) - (a.f ?? 0)) * t;
      const reach = params.tipBleed * Math.min(1, f * 2.2) + 0.01;
      const v = Math.min(1, f / 0.3) * clamp01(1 - (d - (a.w + (b.w - a.w) * t)) / reach);
      if (v > best) best = v;
    }
    return best;
  };
  // 第四个通道：和裂口无关的另一套亮团。闭合的地方也有成团的亮砖。
  const brightAt = (x: number, z: number) => {
    const f = params.thickFreq * 1.25;
    return clamp01(0.5 + 0.75 * (nEdge(x * f + 41.3, z * f - 17.9) + 0.25 * nThick2(x * f * 2.1 + 9.1, z * f * 2.1)));
  };
  const thickData = new Uint8Array(TEX * TEX * 4);
  for (let j = 0; j < TEX; j++) {
    for (let i = 0; i < TEX; i++) {
      const x = minX + ((i + 0.5) / TEX) * (maxX - minX);
      const z = minZ + ((j + 0.5) / TEX) * (maxZ - minZ);
      const [tn, tb] = thickAt(x, z);
      thickData[(j * TEX + i) * 4] = Math.round(tn * 255);
      thickData[(j * TEX + i) * 4 + 1] = Math.round(tb * 255);
      thickData[(j * TEX + i) * 4 + 2] = Math.round(stainAt(x, z) * 255);
      thickData[(j * TEX + i) * 4 + 3] = Math.round(brightAt(x, z) * 255);
    }
  }

  const cell: number[] = [];
  const surfRaw: number[] = [];
  const randOut: number[] = [];
  const jitter: number[] = [];
  const soft: number[] = [];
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

        if (!inFrame(cx, cz, params.frameMargin)) continue;
        const d = region(cx, cz);
        if (d > band * 3) continue;
        if (d > 0) {
          // 散边：保留概率从 1 降到 0，再往外只剩零星几片。它是固定轮廓，不是缝。
          const p = Math.max(0, 1 - d / band);
          const far = sky(cx, cz) > -0.5 ? 0.035 * (1 - d / (band * 3)) : 0;
          if (rKeep > Math.max(p * p * 0.8, far)) continue;
        }

        // g 是最终 h 的梯度（中心差分）
        const h = hRaw(cx, cz);
        const gx = (hRaw(cx + eps, cz) - hRaw(cx - eps, cz)) / (2 * eps);
        const gz = (hRaw(cx, cz + eps) - hRaw(cx, cz - eps)) / (2 * eps);

        const [thick, branchShade] = thickAt(cx, cz);

        const ang = rAng * Math.PI * 2;
        const mag = maxTilt * Math.sqrt(rMag);
        // 防共面闪烁的法向微偏移：只要盖过深度精度就够（0.1 毫米量级）。
        // 再大的话，斜着看时相邻两砖的高低差会露出一条发丝缝。
        cell.push(cx, cz, flip, (flip === 1 ? 0 : 0.00012) + rOff * 0.00006);
        surfRaw.push(h, gx, gz);
        randOut.push(Math.cos(ang) * mag, Math.sin(ang) * mag, thick, branchShade);
        jitter.push(rLum * 2 - 1, rHue * 2 - 1);
        // 柔度：两个因素相乘。紧贴粗枝的砖再薄也是硬的；远离粗枝但叶丛厚的只有三成
        {
          // 主干和一级枝之间只隔一米上下，所以距离这一项 0.7 米就算到头
          const far = clamp01((skeleton(cx, cz).dist - 0.1) / 0.6);
          const tip = far * far * (3 - 2 * far);
          soft.push(tip * (0.15 + 0.85 * Math.pow(1 - thick, 1.5)), tip);
        }
      }
    }
  }

  // 5. 归一化：|g| 的第 95 百分位 = 1，h 的均值 = 0（有升有降，树冠整体不位移）
  const count = cell.length / 4;
  const mags = new Float64Array(count);
  let hSum = 0;
  for (let i = 0; i < count; i++) {
    mags[i] = Math.hypot(surfRaw[i * 3 + 1], surfRaw[i * 3 + 2]);
    hSum += surfRaw[i * 3];
  }
  const sorted = Array.from(mags).sort((a, b) => a - b);
  const p95 = sorted[Math.min(count - 1, Math.floor(count * 0.95))] || 1;
  const surf = new Float32Array(count * 3);
  const hMean = hSum / Math.max(1, count);
  let flat = 0, steep = 0, gMax = 0, hMax = -Infinity, hMin = Infinity;
  for (let i = 0; i < count; i++) {
    surf[i * 3] = (surfRaw[i * 3] - hMean) / p95;
    surf[i * 3 + 1] = surfRaw[i * 3 + 1] / p95;
    surf[i * 3 + 2] = surfRaw[i * 3 + 2] / p95;
    const g = mags[i] / p95;
    if (g < 0.15) flat++;
    if (g > 0.6) steep++;
    gMax = Math.max(gMax, g);
    hMax = Math.max(hMax, surf[i * 3]);
    hMin = Math.min(hMin, surf[i * 3]);
  }

  return {
    count,
    side: s,
    cell: new Float32Array(cell),
    surf,
    rand: new Float32Array(randOut),
    jitter: new Float32Array(jitter),
    soft: new Float32Array(soft),
    branches,
    branchLevels,
    clusters,
    thickTex: { data: thickData, size: TEX, minX, minZ, maxX, maxZ },
    stats: { count, flat: flat / count, steep: steep / count, gMax, hMax, hMin, scarps: scarps.length },
  };
}
