/**
 * 色板与时段。正午 = 原来那套绿；其他时段不另挑颜色，只按固定规则从
 * 正午的绿和用户给的色卡推出来（全部在 OKLab 里算，感知上均匀）。
 */

export interface Palette {
  sunCore: string;
  skyNear: string;
  skyFar: string;
  /** 最暗 → 透亮 */
  brick: [string, string, string, string, string];
  warm: string;
  thinnest: string;
  branch: string;
  glowTint: string;
}

export const NOON: Palette = {
  sunCore: '#FFFDF2',
  skyNear: '#F4F1CF',
  skyFar: '#DFECE0',
  // 最暗 → 透亮，全程暖黄绿。“厚”和“最暗”两档只出现在枝条两侧
  brick: ['#4A6A33', '#68893F', '#8CAD52', '#AFC865', '#D3E08A'],
  warm: '#D3E08A',
  thinnest: '#EEF2C2', // “极薄”：只给叶影亮处且有明显倾角的砖
  branch: '#16261C',
  glowTint: '#FFF1C4',
};

/** 用户给的色卡 */
export const SWATCH = {
  /** 蓝调：浅、中、深 */
  blue: ['#B0C4D8', '#99AAD0', '#4A5878'] as const,
  /** 日落（只用于两套之间的过渡） */
  sunset: '#E8C9A8',
};

// ---------- OKLab ----------

type Lab = [number, number, number];
const toLin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function hexToLab(hex: string): Lab {
  const n = parseInt(hex.slice(1), 16);
  const r = toLin(((n >> 16) & 255) / 255), g = toLin(((n >> 8) & 255) / 255), b = toLin((n & 255) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function labToHex([L, A, B]: Lab): string {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return '#' + rgb.map((c) => Math.round(Math.min(1, Math.max(0, toSrgb(c))) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}

const mixLab = (a: Lab, b: Lab, t: number): Lab => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const mixHex = (a: string, b: string, t: number) => labToHex(mixLab(hexToLab(a), hexToLab(b), t));

function mapPalette(p: Palette, f: (hex: string, key: string) => string): Palette {
  return {
    sunCore: f(p.sunCore, 'sunCore'),
    skyNear: f(p.skyNear, 'skyNear'),
    skyFar: f(p.skyFar, 'skyFar'),
    brick: p.brick.map((c, i) => f(c, `brick${i}`)) as Palette['brick'],
    warm: f(p.warm, 'warm'),
    thinnest: f(p.thinnest, 'thinnest'),
    branch: f(p.branch, 'branch'),
    glowTint: f(p.glowTint, 'glowTint'),
  };
}

/** 两套色板逐项在 OKLab 里插值（时段之间的过渡用） */
export const mixPalette = (a: Palette, b: Palette, t: number): Palette => {
  const flatB = mapPalette(b, (c) => c);
  const pick = (k: string) => (k.startsWith('brick') ? flatB.brick[+k.slice(5)] : (flatB as unknown as Record<string, string>)[k]);
  return mapPalette(a, (c, k) => mixHex(c, pick(k), t));
};

// ---------- 推导规则 ----------

/**
 * 蓝调。
 * - 天空：浅色 → 太阳附近，中色 → 远处；太阳核心、辉光色调 = 浅色往白里提，提的量和正午时“核心比天空亮多少”一样。
 * - 砖：明度按正午时“最暗砖 ↔ 远处天空”这段区间，等比例挪到“深色 ↔ 中色”这段；
 *   色相和彩度先按明度在 深 → 中 → 浅 这条线上找到对应的蓝，再和原来的绿按 t 混合
 *   （t = 0 还是绿，t = 1 全蓝）。
 * - 枝条：明度保持正午时“枝条 ÷ 最暗砖”的比例，色相取深色。
 */
export function deriveBlue(t: number): Palette {
  const [Lb, Mb, Db] = SWATCH.blue.map(hexToLab);
  const g0 = hexToLab(NOON.brick[0]), gFar = hexToLab(NOON.skyFar);
  // 正午的明度区间 [最暗砖, 远处天空] → 蓝调的 [深, 中]
  const remapL = (L: number) => Db[0] + ((L - g0[0]) / (gFar[0] - g0[0])) * (Mb[0] - Db[0]);
  // 明度对应的那一点蓝（深 → 中 → 浅 折线，超出两端就沿用端点的色相彩度）
  const blueAt = (L: number): Lab => {
    const pts = [Db, Mb, Lb];
    if (L <= pts[0][0]) return [L, pts[0][1], pts[0][2]];
    for (let i = 0; i < 2; i++) {
      const a = pts[i], b = pts[i + 1];
      if (L <= b[0]) {
        const k = (L - a[0]) / (b[0] - a[0]);
        return [L, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
      }
    }
    return [L, Lb[1], Lb[2]];
  };
  const leaf = (hex: string) => {
    const g = hexToLab(hex);
    const L = remapL(g[0]);
    const bl = blueAt(L);
    return labToHex([L, g[1] + (bl[1] - g[1]) * t, g[2] + (bl[2] - g[2]) * t]);
  };
  // 核心比天空亮多少：按正午时 核心 与 太阳附近天空 的明度差
  const lift = (base: Lab, ref: string): string => {
    const d = hexToLab(ref)[0] - hexToLab(NOON.skyNear)[0];
    const k = d / Math.max(1e-3, 1 - hexToLab(NOON.skyNear)[0]); // 正午时往白里提了这么多（占剩余余量）
    return labToHex(mixLab(base, [1, 0, 0], k));
  };
  const gb = hexToLab(NOON.branch);
  return {
    sunCore: lift(Lb, NOON.sunCore),
    skyNear: SWATCH.blue[0],
    skyFar: SWATCH.blue[1],
    brick: NOON.brick.map(leaf) as Palette['brick'],
    warm: leaf(NOON.warm),
    thinnest: leaf(NOON.thinnest),
    branch: labToHex([Db[0] * (gb[0] / g0[0]), Db[1] * (gb[0] / g0[0]), Db[2] * (gb[0] / g0[0])]),
    glowTint: lift(Lb, NOON.glowTint),
  };
}

/**
 * 日落：只给了一个颜色，所以只动“光”的那几项。
 * 太阳附近的天空、辉光色调 = 日落色；远处天空、核心、砖、极薄、偏暖 = 正午的颜色往日落色里混 t。
 */
export function deriveSunset(t: number): Palette {
  const s = SWATCH.sunset;
  return mapPalette(NOON, (c, k) => (k === 'skyNear' || k === 'glowTint' ? s : k === 'branch' ? c : mixHex(c, s, t)));
}

/** 夜晚（暗蓝调）：在蓝调基础上整体压暗，明度乘 k；彩度跟着同比例收一点，免得暗处发艳 */
export function deriveNight(blue: Palette, k: number): Palette {
  return mapPalette(blue, (c) => {
    const [L, A, B] = hexToLab(c);
    const cK = 0.5 + 0.5 * k;
    return labToHex([L * k, A * cK, B * cK]);
  });
}
