// 全部着色器。颜色一律按显示用的 sRGB 数值直接写，不做线性空间转换和色调映射。

/** 同时最多几阵风。下坠和风止后的晃动拖得长，四个槽在自动起风时经常被挤满 */
export const GUST_SLOTS = 6;
/** 鼠标划过时最多记住几个采样点 */
export const STIR_SLOTS = 16;

// 风的共用部分：阵风槽位，以及枝叶一起下坠的高度场。砖和枝条两个着色器都包含这一段，
// 所以同一个位置、同一时刻，枝条和砖下沉得一样多，读起来是一体的。
export const windChunk = /* glsl */ `
// 同时最多 GUST_SLOTS 阵。每阵：已经吹了多久（秒，负数 = 空槽）、强度、风向 x、风向 z；
// 以及这个风向上画面最上风处的位置、1/波速
uniform vec4 uGust[${GUST_SLOTS}];
uniform vec2 uGustS[${GUST_SLOTS}];
uniform float uWindAmt;   // 整体缩放（“风”× 铺平）

// ---- 下坠：只动竖直方向。整片树冠绕主干入口往下倾一个角度：下沉量随离入口的距离线性增加，
// 全树同一时刻、同一节奏（不按位置传导），所以枝条读起来是硬的 ----
uniform vec4 uDroopRoot;  // 主干入口 x、z；1/最远距离；入口处的幅度占比
uniform vec4 uDroopA;     // 下沉幅度（米）、比叶子晚（秒）、受风保持（秒）、支点离入口多远（占最远距离）
uniform vec4 uDroopB;     // 慢压时间常数、抬回时间常数（秒）、小晃动频率（Hz）、小晃动幅度（占比）
uniform vec4 uDroopC;     // 快探时长（秒）、快探幅度（占总下沉）、顿的时长（秒）、未用
uniform vec4 uDroopD;     // 枝梢多弯：最远处多出的比例、弯曲集中程度（指数）、末段持平的起点（1 = 不持平）、未用
uniform vec4 uDroopE;     // 未用、未用、风止后小晃动的衰减时间（秒）、未用

float droopShape(vec2 p) {
  // 支点放在主干进画面的地方附近：支点以内不动，以外线性增加
  float d = min(length(p - uDroopRoot.xy) * uDroopRoot.z, 1.2);
  d = max(d - uDroopA.w, 0.0) / (1.0 - uDroopA.w);
  // 线性为主，越往外多弯一点：倍率 1 + k·(d/p)^n，到末段持平的起点 p 为止，之后整段一样高
  float x = min(d, uDroopD.z);
  float bend = 1.0 + uDroopD.x * pow(clamp(x / uDroopD.z, 0.0, 1.2), uDroopD.y);
  return mix(uDroopRoot.w, 1.0, x * bend);
}
// 临界阻尼的阶跃响应：平滑到达，不过冲
float critStep(float s, float tau) {
  if (s <= 0.0) return 0.0;
  float x = s / tau;
  return 1.0 - (1.0 + x) * exp(-x);
}
// 风到后第 s 秒压下去多少（0..1）：快探 → 顿 → 慢压
float droopPress(float s) {
  float P = uDroopC.y, tp = uDroopC.x, t2 = uDroopC.x + uDroopC.z;
  if (s < tp) return P * smoothstep(0.0, tp, s);
  if (s < t2) return P;
  return P + (1.0 - P) * critStep(s - t2, uDroopB.x);
}
// 此刻整棵树压下去多少（按强度加权，未乘形状和幅度）。与位置无关
float droopAmt() {
  float sum = 0.0, sway = 0.0;
  float t2 = uDroopC.x + uDroopC.z;
  for (int i = 0; i < ${GUST_SLOTS}; i++) {
    vec4 g = uGust[i];
    if (g.x < 0.0) continue;
    // 以风到主干入口的时刻为准（入口在画面外上风处时按 0 算）
    float arrive = max((dot(uDroopRoot.xy, g.zw) - uGustS[i].x) * uGustS[i].y, 0.0);
    float s = g.x - arrive - uDroopA.y;
    if (s <= 0.0) continue;
    // 受风期间一直压着，风止后抬回；一阵风只下去、起来一次
    float hold = t2 + uDroopA.z * (0.5 + 0.5 * min(g.y, 1.5));
    // 抬回时慢压的趋势不立刻停，乘上一个从 1 平滑降到 0 的因子：风止那一刻不会刹一下
    float e = droopPress(s) * (1.0 - critStep(s - hold, uDroopB.y));
    sum += g.y * e;
    // 压在低处时的小晃动：很慢，跟着慢压那一段长出来。风止后不另起新的摆动，
    // 就是这一个晃动顺着当前方向接着摆，幅度慢慢衰减（位置和速度都是连续的）
    float wHold = clamp((droopPress(hold) - uDroopC.y) / max(1.0 - uDroopC.y, 1e-3), 0.0, 1.0);
    // 衰减包络 (1 + x)·e^(−x)：起步时斜率为零，风止那一刻不会顿一下
    float w = s > hold ? wHold * (1.0 - critStep(s - hold, uDroopE.z))
                       : clamp((e - uDroopC.y) / max(1.0 - uDroopC.y, 1e-3), 0.0, 1.0);
    sway += g.y * w * sin(6.2832 * uDroopB.z * max(s - t2, 0.0));
  }
  return (sum / (1.0 + 0.35 * sum) + uDroopB.w * sway) * uWindAmt;
}
// 这个位置往下沉多少（米，正数 = 往下）
float droopAt(vec2 p) {
  return uDroopA.x * droopShape(p) * droopAmt();
}
`;

// 解析层的显示范围：调试面板里的全局开关，加上鼠标拖出的两个框（新框渐入时旧框渐出）。
// 按砖心在屏幕上的位置判断，一块砖要么整块显示、要么整块不显示。
export const boxChunk = /* glsl */ `
uniform float uAnalysis;  // 全局开关（0..1，带渐变）
uniform vec4 uBox[2];     // 框的 NDC 范围：minX, minY, maxX, maxY
uniform vec2 uBoxA;       // 两个框各自的强度（0..1，带渐变）
float analysisAt(vec2 ndc) {
  float a = uAnalysis;
  for (int i = 0; i < 2; i++) {
    vec4 b = uBox[i];
    float w = i == 0 ? uBoxA.x : uBoxA.y;
    if (all(greaterThanEqual(ndc, b.xy)) && all(lessThanEqual(ndc, b.zw))) a = max(a, w);
  }
  return a;
}
`;

export const brickVert = /* glsl */ `
attribute vec4 aCell;   // x, z, 朝向, 法向微偏移
attribute vec3 aSurf;   // h, dh/dx, dh/dz
attribute vec4 aRand;   // 随机倾斜 x, z；厚度；备用
attribute vec2 aJit;    // 明度抖动、色相抖动
attribute vec2 aSoft;   // 柔度 0..1；枝梢程度 0..1
attribute vec3 aBary;   // 三角形的重心坐标（解析层描边用）

uniform float uArch;    // a = tan(alpha_max)
uniform float uChaos;   // c_rand
uniform float uChaosSlope; // 随机倾斜随坡度放大的系数
uniform float uY0;
uniform float uScale;   // 砖放大约 0.5%，盖住共面时的发丝缝
uniform float uAspect;
uniform vec2 uSun;      // 太阳的屏幕位置 (NDC)
uniform float uTiltGain, uSunGain, uJitGain;

uniform vec3 uSunDir;     // 指向太阳的世界方向（y > 0）
uniform float uShadeTilt; // 砖只转动不抬高时，叶影随倾斜向量滑动的系数（米）
uniform float uDirGain;   // 带方向的明暗：倾 8° 时的幅度
uniform float uTime;

// ---- 风：一阵风扫过，波到之处每块砖晃几下、慢慢静下来。全部由位置和时间直接算 ----
${windChunk}
uniform float uTipLag;    // 枝梢滞后（秒）
uniform float uDroopBricks; // 1 = 砖跟着下坠；0 = 只动枝条（对照用）
uniform vec3 uSwing;      // 摆动频率（Hz）、衰减时间（秒）、起振时间（秒）
// 鼠标划过起风：每个采样点 = 树冠面上的 x、z、已经过了多久（负数 = 空）、强度；以及划过的方向
uniform vec4 uStir[${STIR_SLOTS}];
uniform vec2 uStirDir[${STIR_SLOTS}];
uniform vec2 uStirShape;  // 1/半径²、离采样点每米晚多少秒起振
uniform float uStirFade;  // 风来时鼠标起风淡出（1 → 0）
uniform float uGeo;       // 几何增益：最软的砖的最大摆角（弧度）
uniform float uSoftMin;   // 柔度下限
uniform float uGeoRand;   // 几何随机度
uniform float uLum;       // 明暗增益
uniform float uLumRand;   // 明暗随机度
uniform float uSlide;     // 叶影滑动增益（米）

float wHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// 一块砖的响应。s：波到达之后过了多久。先被推过去（平滑起振），再按同一个频率来回摆、指数衰减。
float swing(float s, float freq) {
  if (s <= 0.0) return 0.0;
  return smoothstep(0.0, uSwing.z, s) * cos(6.2832 * freq * s) * exp(-s / uSwing.y);
}

varying vec4 vBrick;
varying vec3 vJit;
varying vec2 vPlane;
varying vec4 vShadeOff;   // 两层叶影各自的整块偏移（每块砖一个值）
varying vec2 vCenter;     // 砖心的面内坐标
varying vec2 vDirSoft;    // 带方向的明暗、柔度
varying float vWindLum;   // 风带来的明暗
varying vec3 vBary;
varying float vKappa;     // 砖在视线下的宽度比 |κ|
varying float vAnalysis;  // 这块砖的解析层强度：全局开关和框选取大
${boxChunk}

void main() {
  vCenter = aCell.xy;
  vBary = aBary;
  // 倾斜向量 t = 曲面 + 随机（风在 M2 加在这里）
  // 乱度随坡度变化：平坦处几乎不动（0.2），陡坡上把倾斜方向散开。
  // 那 0.2 的底数随拱度一起归零：哪怕不到 1° 的随机倾斜，斜着看也会露出发丝缝。
  float slopeMag = uArch * length(aSurf.yz);
  float base = 0.2 * smoothstep(0.0, 0.14, uArch);   // 拱度约 8° 起才有完整的底数
  vec2 t = -uArch * aSurf.yz + uChaos * aRand.xy * (base + uChaosSlope * slopeMag);

  // ---- 风 ----
  // 到达时刻 = 在风向上的位置 ÷ 波速 + 枝梢滞后。所有砖同一个频率，只差一成。
  // 每阵风各有方向和强度；响应按方向叠成一个向量，明暗用不带方向的和
  float freq = uSwing.x * (1.0 + 0.1 * aJit.y);
  vec2 windVec = vec2(0.0);
  float resp = 0.0;
  for (int i = 0; i < ${GUST_SLOTS}; i++) {
    vec4 g = uGust[i];
    if (g.x < 0.0) continue;
    float arrive = (dot(aCell.xy, g.zw) - uGustS[i].x) * uGustS[i].y + uTipLag * aSoft.y;
    float r = swing(g.x - arrive, freq) * g.y;
    windVec += g.zw * r;
    resp += r;
  }
  // 鼠标划过：采样点附近的砖顺着划过的方向被拨一下，同样晃几下再静下来
  for (int i = 0; i < ${STIR_SLOTS}; i++) {
    vec4 st = uStir[i];
    if (st.z < 0.0) continue;
    vec2 dp = aCell.xy - st.xy;
    float d2 = dot(dp, dp);
    float fall = exp(-d2 * uStirShape.x);
    if (fall < 0.01) continue;
    float r = swing(st.z - sqrt(d2) * uStirShape.y - 0.5 * uTipLag * aSoft.y, freq) * st.w * fall * uStirFade;
    windVec += uStirDir[i] * r;
    resp += r;
  }
  windVec *= uWindAmt;
  resp *= uWindAmt;
  // 这一个响应同时驱动三样东西，各有各的增益。
  // 1) 几何转动 = 响应 × 柔度（有下限）× 几何增益 × 每块砖固定的随机系数（有的开得大，有的几乎不动）
  float h1 = wHash(aCell.xy * 7.13 + 1.7), h2 = wHash(aCell.xy * 3.71 + 9.2);
  float softE = mix(uSoftMin, 1.0, aSoft.x);
  float geoK = mix(1.0, 2.2 * h1 * h1, uGeoRand);
  {
    vec2 w = windVec * (softE * geoK * uGeo);
    float m = length(w);
    if (m > 1e-5) t += w / m * tan(min(m, 1.2));
  }
  // 下坠：和拱度同一个规则，下沉量加到抬高上，它的坡度加到倾斜上，所以不会因此出缝
  float droop = 0.0;
  if (uDroopBricks > 0.5) {
    const float E = 0.08;
    float k = uDroopA.x * droopAmt();
    droop = k * droopShape(aCell.xy);
    vec2 gd = k * vec2(droopShape(aCell.xy + vec2(E, 0.0)) - droopShape(aCell.xy - vec2(E, 0.0)),
                       droopShape(aCell.xy + vec2(0.0, E)) - droopShape(aCell.xy - vec2(0.0, E))) / (2.0 * E);
    t += gd;   // 高度 = −droop，倾斜 = −∇高度 = ∇droop
  }
  t *= min(1.0, 1.73 / max(length(t), 1e-4));   // 总倾角封顶 60°
  // 2) 明暗 = 响应 × 明暗增益 × 每块砖固定的随机系数（大多为正、大小不一，约一成半为负）。不乘柔度
  float lumK = mix(1.0, (h2 - 0.15) * 2.1, uLumRand);
  float windLum = resp * uLum * lumK;
  // 3) 叶影平移 = 响应 × 滑动增益。不乘柔度
  vec2 windSlide = windVec * uSlide;

  vec3 ni = normalize(vec3(t.x, 1.0, t.y));

  // 把 n=(0,1,0) 转到 ni 的旋转（Rodrigues），转轴 n × ni
  vec3 v = vec3(position.x, 0.0, position.z) * aCell.z * uScale;
  vec3 axis = vec3(ni.z, 0.0, -ni.x);
  float s = length(axis);
  if (s > 1e-6) {
    vec3 k = axis / s;
    v = v * ni.y + cross(k, v) * s + k * dot(k, v) * (1.0 - ni.y);
  }

  // 重心的面内坐标不变，只沿法向抬高到曲面上
  vec3 center = vec3(aCell.x, uY0 + uArch * aSurf.x - droop, aCell.y);
  vec3 world = center + v + vec3(0.0, aCell.w, 0.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  {
    // κ = (nᵢ·e)/(n·e)，e 从镜头指向砖心，n = (0,1,0)
    vec3 e = normalize(center - cameraPosition);
    vKappa = abs(dot(ni, e) / max(abs(e.y), 1e-3));
  }

  // ---- 取色：一块砖一个颜色，全部由实例属性决定 ----
  float tilt = 1.0 - ni.y;                       // 1 - cos(alpha)，正好是缝宽占比
  vec4 cc = projectionMatrix * viewMatrix * vec4(center, 1.0);
  vAnalysis = analysisAt(cc.xy / cc.w);
  vec2 dv = (cc.xy / cc.w - uSun) * vec2(uAspect, 1.0);
  float sun = exp(-dot(dv, dv) / 3.2);           // 横跨全画面的宽缓过渡

  float thin = 1.0 - aRand.z;                    // 噪声厚度
  float lit = smoothstep(0.0, 0.2, tilt);        // 一倾就亮，约 37° 封顶
  float rest = uTiltGain * lit
             + uSunGain * (sun - 0.35)
             + uJitGain * aJit.x;
  vBrick = vec4(thin, rest, lit, sun);
  // 带方向的明暗：法向往太阳那边倒就亮一点，背过去就暗一点。
  // 倾 8° 时正好是 uDirGain，再大就慢慢封顶在 1.4 倍，不让陡坡上的砖因此一边倒。
  {
    vec2 sunH = normalize(uSunDir.xz);
    float k = dot(ni.xz, sunH) / 0.139;                    // 0.139 = sin 8°
    vDirSoft = vec2(uDirGain * 1.4 * k / sqrt(1.0 + k * k), aSoft.x);
    vWindLum = windLum;
  }
  vJit = vec3(aJit, aRand.w);                    // 第三个分量：枝条阴影
  // 片元在基准面内的位置（砖未转动时），用来连续采样厚度场
  vPlane = aCell.xy + position.xz * aCell.z * uScale;

  // 叶影的整块偏移：砖心抬高后的位置沿太阳方向投到上方两个虚拟平面（高 0.7、1.6 米），
  // 再加一项与倾斜向量成正比的滑动。砖内的高度差不参与投影，所以图案不会被拉长。
  vec2 slope = uSunDir.xz / max(uSunDir.y, 0.2);
  float lift = center.y - uY0;
  vec2 slide = uShadeTilt * t + windSlide;
  vShadeOff = vec4((0.7 - lift) * slope + slide, (1.6 - lift) * slope + slide);
}
`;

export const brickFrag = /* glsl */ `
uniform float uMask;
uniform float uWash;    // 片元采样的厚度场占几成
uniform float uGrain;
uniform sampler2D uThick;
uniform vec4 uThickRect;                // minX, minZ, 1/宽, 1/高
uniform vec3 uC0, uC1, uC2, uC3, uC4;   // 最暗 → 透亮
uniform vec3 uWarm;
uniform float uJitGain;
uniform float uKappaEdge; // 按 κ 描边的强度
varying float vAnalysis;
varying vec3 vBary;
varying float vKappa;
varying vec4 vBrick;    // 单砖的：薄度、其余各项之和、倾角提亮、朝阳
varying vec3 vJit;      // 明度抖动、色相抖动、枝条阴影
varying vec2 vPlane;
varying vec4 vShadeOff;
varying vec2 vCenter;
varying vec2 vDirSoft;
varying float vWindLum;
uniform float uClump;   // 另一套亮团的强度
uniform float uSide;    // 砖的边长
uniform float uShade;   // 上层叶影的明暗幅度
uniform float uTime;
uniform vec2 uDrift;    // 叶影漂移
uniform float uDebug;   // 1：只标出“极薄”的像素；2：标出全部砖块像素
uniform vec3 uC5;       // “极薄”
uniform float uBleed;   // 枝梢渗染的浓度
uniform float uThickLo, uThickHi, uThickContrast;
uniform float uShadeThin;
uniform vec3 uBranchCol;

vec3 ramp(float t) {
  t = clamp(t, 0.0, 1.0) * 4.0;
  vec3 c = mix(uC0, uC1, clamp(t, 0.0, 1.0));
  c = mix(c, uC2, clamp(t - 1.0, 0.0, 1.0));
  c = mix(c, uC3, clamp(t - 2.0, 0.0, 1.0));
  c = mix(c, uC4, clamp(t - 3.0, 0.0, 1.0));
  return c;
}

// 各向同性的哈希（Hoskins hash12）：对整数像素坐标也不会出条纹
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

// 上层叶影：在固定于空间的三角网格里查格子，每格一个明暗值。
// 多数格子是空的（0），一部分投下影子（-1），少数漏下亮斑（+0.8）。
float triCell(vec2 p, float s, float seed) {
  float v = p.y / (s * 0.8660254);
  float u = p.x / s - 0.5 * v;
  vec2 c = floor(vec2(u, v));
  vec2 f = vec2(u, v) - c;
  float up = step(1.0, f.x + f.y);
  float h = hash(c * 0.731 + vec2(up * 0.37 + seed, seed * 1.71));
  return h < 0.36 ? -1.0 : (h > 0.82 ? 0.8 : 0.0);
}
// 四点取样，把格子边缘软化两三个像素，形状仍是清晰的三角形
// 每层先转开一个角度（不与砖的网格对齐），再用低频噪声扭一下采样坐标：
// 扭曲幅度约为格子的 8%，咬出来的是缺口而不是毛边，三角形仍认得出
float triLayer(vec2 p, float s, float seed, float angle) {
  float ca = cos(angle), sa = sin(angle);
  p = vec2(ca * p.x - sa * p.y, sa * p.x + ca * p.y);
  vec2 q = p / s * 1.7 + seed * 13.1;
  p += s * 0.16 * (vec2(vnoise(q), vnoise(q + vec2(31.7, 11.3))) - 0.5);
  vec2 dx = dFdx(p), dy = dFdy(p);
  return 0.25 * (triCell(p + 0.9 * dx + 0.35 * dy, s, seed)
               + triCell(p - 0.9 * dx - 0.35 * dy, s, seed)
               + triCell(p - 0.35 * dx + 0.9 * dy, s, seed)
               + triCell(p + 0.35 * dx - 0.9 * dy, s, seed));
}
float canopyShade() {
  // 砖内用未倾斜时的平面坐标，加上这块砖的整块偏移：
  // 拱度变化时图案在每块砖上整体滑动，不变形
  vec2 drift = uDrift;   // 时间 × (0.012, -0.007)，由 JS 用双精度算好
  vec2 p1 = vPlane + vShadeOff.xy + drift;
  vec2 p2 = vPlane + vShadeOff.zw - drift * 0.6;
  // 角度取小而互不相同、和 30°/60° 无关的值；最大一套不超过砖的 2 倍
  float sh = 0.46 * triLayer(p2 + vec2(0.13, 0.41), uSide * 1.5, 1.0, 0.192)    // 11°
           + 0.40 * triLayer(p1 + vec2(0.29, 0.07), uSide * 0.9, 2.0, 0.646)    // 37°
           + 0.30 * triLayer(p1 + vec2(0.05, 0.19), uSide * 0.5, 3.0, -0.332);  // -19°
  return sh;
}

void main() {
  // 水彩晕染：砖内的薄度 = 单砖值与连续厚度场的混合，颜色在砖内缓变并延续到邻砖
  vec3 field = texture2D(uThick, (vPlane - uThickRect.xy) * uThickRect.zw).rgb;
  float thin = mix(vBrick.x, 1.0 - field.r, uWash);
  float branch = vJit.z;   // 枝条的暗边按整块砖取：一块砖一个深浅，不做跨砖的渐变
  float lit = vBrick.z;

  // 色阶位置 T：0 最暗、0.25 厚、0.5 主体、0.75 亮、1 透亮。
  // 噪声厚度、倾角、朝阳只在“主体”以上调节（下限 0.5）；
  // 只有枝条阴影能把砖压进“厚”和“最暗”，离开枝条两三块砖就退回主体。
  // 倾角大的砖至少升到“亮”和“透亮”之间：裂开的地方砖和缝一起亮
  // 厚度场是主导项：对比拉开，厚处落到“主体”偏下，薄处一路到“透亮”
  float tk = smoothstep(0.5 - uThickContrast, 0.5 + uThickContrast, thin);
  float T = max(0.5 + 0.36 * lit, mix(uThickLo, uThickHi, tk) + vBrick.y);
  // 另一套亮团：按整块砖取值，和裂口的位置无关，把闭合处的均匀中绿打散成“亮”和“透亮”
  float bright = texture2D(uThick, (vCenter - uThickRect.xy) * uThickRect.zw).a;
  float bk = smoothstep(0.56, 0.8, bright + 0.5 * uJitGain * vJit.x);
  T = max(T, mix(T, 0.7 + 0.3 * bk + vBrick.y, uClump * step(0.001, bk)));
  T *= 1.0 - 0.9 * smoothstep(0.02, 0.8, branch) * (1.0 - 0.8 * lit);

  vec3 col = ramp(T);
  col = mix(col, uWarm, 0.25 * lit * smoothstep(0.5, 1.0, T));
  float sh = canopyShade();
  // 叶影的幅度随厚度变化：薄处调高，亮区里有清晰的三角形碎影；厚处保持原幅度
  col *= 1.0 + uShade * (1.0 + uShadeThin * tk) * sh;                      // 乘法压暗，暗部保住饱和度

  // 枝梢渗染：收尖的末梢两侧，墨色按小三角格子一块块染进砖里，越靠外越稀。
  // 染的是砖，缝里露出的天空不受影响。
  {
    vec2 q = vPlane / (uSide * 0.5);
    float tv = q.y / 0.8660254, tu = q.x - 0.5 * tv;
    vec2 tc = floor(vec2(tu, tv)), tf = vec2(tu, tv) - tc;
    float cell = hash(tc * 0.731 + vec2(step(1.0, tf.x + tf.y) * 0.37 + 5.0, 8.55));
    float keep = smoothstep(0.42, 0.5, 0.5 * cell + 0.2 * vnoise(vPlane / uSide * 2.3) + 0.6 * field.b);
    col = mix(col, uBranchCol * 1.6, uBleed * smoothstep(0.0, 0.5, field.b) * (0.4 + 0.6 * field.b) * keep);
  }

  // “极薄”：只有处在上层叶影的亮处、且自身有明显倾角（约 27° 起）的地方才到这一档，
  // 让最亮的砖接上天空。拱度和乱度为 0 时 lit = 0，这一档完全消失。
  float thinAmt = smoothstep(0.5, 0.92, lit) * smoothstep(0.04, 0.3, sh);
  col = mix(col, uC5, 0.85 * thinAmt);
  col *= 1.0 + 0.5 * uJitGain * vJit.x;
  col += vJit.y * vec3(0.018, 0.004, -0.014);    // 色相在黄绿和青绿之间轻微摆动
  col += vBrick.w * vec3(0.030, 0.022, -0.010);  // 朝太阳一侧偏暖
  col *= 1.0 + vWindLum * vec3(1.05, 1.0, 0.8);    // 风：砖一闪一闪
  col *= 1.0 + vDirSoft.x * vec3(1.1, 1.0, 0.55); // 朝太阳倾：略亮略暖；背过去：略暗略冷

  // 纸纹：各向同性的细颗粒（1 像素和 2 像素两层），很淡
  vec2 px = floor(gl_FragCoord.xy);
  float g = 0.6 * hash(px) + 0.4 * hash(floor(px * 0.5) + 71.0);
  col *= 1.0 + uGrain * (g - 0.5);

  // 解析层：按 κ 给砖描边。侧对视线（κ → 0）的砖描得最亮最暖，正对的只留一条淡边
  if (vAnalysis > 0.0) {
    vec3 b = vBary / max(fwidth(vBary), vec3(1e-5));
    float edge = 1.0 - smoothstep(0.6, 1.6, min(b.x, min(b.y, b.z)));
    float side = 1.0 - smoothstep(0.15, 0.85, vKappa);
    vec3 ec = mix(vec3(0.93, 0.96, 0.86), vec3(1.0, 0.55, 0.22), side);
    col = mix(col, ec, vAnalysis * uKappaEdge * edge * mix(0.25, 1.0, side));
  }

  gl_FragColor = vec4(col * (1.0 - uMask), 1.0);
  if (uDebug > 2.5) gl_FragColor = vec4(vec3(vDirSoft.y), 1.0);
  else if (uDebug > 1.5) gl_FragColor = vec4(1.0, 0.0, 1.0, 1.0);
  else if (uDebug > 0.5) gl_FragColor = thinAmt > 0.5 ? vec4(1.0, 0.0, 1.0, 1.0) : vec4(0.0, 0.0, 0.0, 1.0);
}
`;

export const flatVert = /* glsl */ `
attribute float aFade;
attribute float aWidth;  // 这一处枝条的半宽（米）
varying float vFade;
varying float vWidth;
varying vec2 vPos;
${windChunk}
void main() {
  vFade = aFade;
  vWidth = aWidth;
  vPos = position.xz;   // 渐隐的噪声按原坐标取，跟着枝条走
  // 和砖吃同一个下坠量
  vec3 p = position - vec3(0.0, droopAt(position.xz), 0.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`;

// 枝条剪影。收尖的末梢往树冠里化开：不是均匀变淡，
// 而是被噪声一块块啃掉（一层按小三角格子取值，一层连续）。
export const flatFrag = /* glsl */ `
uniform vec3 uColor;      // 底色
uniform vec3 uDeep;       // 最深暗部
uniform vec3 uLightA, uLightB;  // 亮斑：外圈、内圈
uniform float uMottle;    // 斑驳强度（0 = 平涂）
uniform float uMottleScale;     // 斑块大小（米）
uniform vec2 uMottleW;    // 半宽从多少（米）开始有斑驳、到多少给满
uniform vec3 uMottleCut;  // 深、亮外圈、亮内圈 的阈值
uniform float uMottleWarp; // 斑块边缘扭曲程度
uniform float uFacet;     // 三角切面强度（0 = 不叠）
uniform float uFacetScale; // 切面格子 = 砖边长 × 这个（1 或 1/2，都和树冠的格子对齐）
uniform float uFacetLine; // 切面描边的浓度
varying float vWidth;
uniform float uMask;
uniform float uSide;
uniform float uTipFade;
varying float vFade;
varying vec2 vPos;

float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float triHash(vec2 p, float s) {
  float v = p.y / (s * 0.8660254);
  float u = p.x / s - 0.5 * v;
  vec2 c = floor(vec2(u, v));
  vec2 f = vec2(u, v) - c;
  return hash(c * 0.731 + vec2(step(1.0, f.x + f.y) * 0.37 + 5.0, 8.55));
}

// 硬边：一个像素宽的过渡，只为抗锯齿
float hardStep(float edge, float x) {
  float w = max(fwidth(x), 1e-4);
  return smoothstep(edge - w, edge + w, x);
}
// 斑驳的场：扭曲过的分形噪声。扭曲让斑块边缘不规则，像苔藓和水彩边
float mottleField(vec2 p) {
  vec2 q = p / uMottleScale;
  vec2 warp = vec2(vnoise(q * 0.7 + vec2(3.1, 7.7)), vnoise(q * 0.7 + vec2(11.3, 1.9))) - 0.5;
  q += uMottleWarp * warp;
  return 0.62 * vnoise(q) + 0.26 * vnoise(q * 2.13 + 5.2) + 0.12 * vnoise(q * 4.7 + 9.4);
}

void main() {
  float n = 0.55 * triHash(vPos, uSide * 0.5) + 0.45 * vnoise(vPos / uSide * 3.1);
  float f = vFade * uTipFade;
  // f = 0 处完全不透；越往梢上，噪声低的地方先被啃掉，最后只剩零星几点
  float a = smoothstep(0.0, 0.22, n + 0.5 - 1.25 * f) * (1.0 - 0.35 * f);

  // 斑驳：粗主干和二级分枝上最明显，越细越淡，到枝梢回到干净的底色
  float m = mottleField(vPos);
  vec3 mot = mix(uDeep, uColor, hardStep(uMottleCut.x, m));
  mot = mix(mot, uLightA, hardStep(uMottleCut.y, m));
  mot = mix(mot, uLightB, hardStep(uMottleCut.z, m));
  float k = uMottle * smoothstep(uMottleW.x, uMottleW.y, vWidth) * (1.0 - smoothstep(0.0, 0.6, vFade));

  // 三角切面：和砖块同一套三角格子（顶点在 ((i + j/2)·s, j·s·√3/2)）。
  // 只在偏亮的地方出现：每个三角形按自己重心处的斑驳值整块取色，亮斑的边缘就被三角形“啃”成折线；
  // 再加一圈很淡的描边，透出和树冠一致的拼贴折面。深色块保持不规则的原样。
  if (uFacet > 0.0) {
    float s = uSide * uFacetScale;
    float tv = vPos.y / (s * 0.8660254);
    float tu = vPos.x / s - 0.5 * tv;
    vec2 c = floor(vec2(tu, tv)), fr = vec2(tu, tv) - c;
    float up = step(1.0, fr.x + fr.y);
    vec2 g = c + mix(vec2(1.0 / 3.0), vec2(2.0 / 3.0), up);          // 重心（格子坐标）
    vec2 gc = vec2((g.x + 0.5 * g.y) * s, g.y * s * 0.8660254);       // 重心（米）
    float mc = mottleField(gc);
    vec3 facet = mix(uDeep, uColor, step(uMottleCut.x, mc));
    facet = mix(facet, uLightA, step(uMottleCut.y, mc));
    facet = mix(facet, uLightB, step(uMottleCut.z, mc));
    // 每个面再有一点自己的明暗，像折面朝向不同
    facet *= 1.0 + 0.10 * (hash(c * 1.37 + up * 4.1 + 2.3) - 0.5);
    // 偏亮的地方才显现：按像素和按重心的斑驳值都要过“亮斑外圈”附近
    float lit = smoothstep(uMottleCut.y - 0.1, uMottleCut.y, max(m, mc));
    // 描边：到三条边的最近距离（格子坐标）换成像素
    float e = min(min(fr.x, fr.y), abs(1.0 - fr.x - fr.y));
    float line = 1.0 - smoothstep(0.5, 1.5, e / max(fwidth(tu) + fwidth(tv), 1e-5));
    vec3 fcol = mix(facet, uLightB * 1.12, uFacetLine * line);
    mot = mix(mot, fcol, uFacet * lit);
  }
  vec3 col = mix(uColor, mot, k);

  gl_FragColor = vec4(col * (1.0 - uMask), a);
}
`;

export const skyVert = /* glsl */ `
varying vec2 vNdc;
void main() {
  vNdc = position.xy;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`;

export const skyFrag = /* glsl */ `
uniform vec2 uSun;
uniform float uAspect;
uniform float uMask;
uniform vec3 uCore, uNear, uFar;
varying vec2 vNdc;
void main() {
  float d = length((vNdc - uSun) * vec2(uAspect, 1.0));
  vec3 col = mix(uNear, uFar, smoothstep(0.9, 3.4, d));
  col = mix(col, uCore, exp(-d * d * 1.1));
  // 辉光源：离太阳越近越强
  float src = 0.45 + 0.55 * exp(-d * 0.55);
  gl_FragColor = vec4(mix(col, col * src, uMask), 1.0);
}
`;

// 光芒的角向图案：绕太阳一圈的低频噪声，取出几道宽窄不一的光束，缓慢游移。
// 合成和微尘共用，所以微尘飘进光束里会亮起来。
export const rayChunk = /* glsl */ `
float rayHash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
float rayNoise(float x) {
  float i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(rayHash(i), rayHash(i + 1.0), f);
}
// d：从太阳指向该点的屏幕向量（已按宽高比校正）
// ph：两层光芒各自转了多少，由 JS 用双精度算好（时间 × 0.021、× 0.034），不随时间回绕跳变
float rayPattern(vec2 d, vec2 ph) {
  float a = atan(d.y, d.x);
  float n = 0.6 * rayNoise(a * 7.0 + ph.x) + 0.4 * rayNoise(a * 17.0 - ph.y + 9.0);
  return smoothstep(0.38, 0.78, n);
}
`;

export const mixFrag = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tBloom;
uniform float uStrength;
uniform vec3 uTint;
uniform vec2 uSun;        // 太阳的屏幕位置 (NDC)
uniform float uAspect;
uniform float uTime;      // 按回绕周期取余，只给胶片颗粒用
uniform vec2 uRayPh;
uniform float uRays;      // 光芒强度
uniform float uFilm;      // 胶片颗粒
uniform float uVignette;  // 暗角
varying vec2 vUv;
${rayChunk}
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec3 base = texture2D(tDiffuse, vUv).rgb;
  vec3 glow = texture2D(tBloom, vUv).rgb;
  float lum = dot(base, vec3(0.299, 0.587, 0.114));
  // 光只往暗处漫：天空本身不过曝，缝两侧的砖边被吃掉
  float room = 1.0 - lum;
  // 枝条剪影几乎不吃辉光，保住画面最暗处
  float w = room * room * (0.25 + 0.75 * smoothstep(0.06, 0.3, lum));
  vec3 col = base + glow * uTint * uStrength * w;

  vec2 ndc = vUv * 2.0 - 1.0;
  vec2 dSun = (ndc - uSun) * vec2(uAspect, 1.0);

  // 光芒：屏幕空间。从每个像素朝太阳走一段，累计路上露出的天空（辉光源那一遍的结果），
  // 所以光是从留白和缝里漏出来、背着太阳往外散的；再乘上角向图案分成几道。
  if (uRays > 0.0) {
    vec2 sunUv = uSun * 0.5 + 0.5;
    vec2 dir = vUv - sunUv;
    float jit = hash(gl_FragCoord.xy + 3.7);
    float acc = 0.0, tot = 0.0, wt = 1.0;
    for (int i = 0; i < 24; i++) {
      float f = 1.0 - 0.85 * (float(i) + jit) / 24.0;
      vec3 sm = texture2D(tBloom, sunUv + dir * f).rgb;
      acc += min(dot(sm, vec3(0.333)), 1.0) * wt;
      tot += wt;
      wt *= 0.95;
    }
    float shaft = acc / tot;
    float fall = exp(-length(dSun) * 0.75);
    float beams = 0.25 + 0.75 * rayPattern(dSun, uRayPh);
    col += uTint * uRays * shaft * beams * fall * (0.35 + 0.65 * room);
  }

  // 暗角：太阳那一角不压
  float r = length((vUv - 0.5) * vec2(uAspect, 1.0)) / length(vec2(uAspect, 1.0) * 0.5);
  float away = 1.0 - exp(-dot(dSun, dSun) * 0.5);
  col *= 1.0 - uVignette * smoothstep(0.45, 1.05, r) * away;

  // 胶片颗粒：每秒换 12 次，幅度很小，中间调最明显
  float t = floor(uTime * 12.0);
  float g = hash(gl_FragCoord.xy + vec2(t * 37.0, t * 17.0)) - 0.5;
  col += uFilm * g * (0.4 + 0.6 * (1.0 - abs(2.0 * lum - 1.0)));

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

// 微尘：和砖同形的小三角片，从树冠边缘零星脱落，缓慢下落、飘动、旋转。
// 位置完全由时间和种子算出，不存状态。
export const dustVert = /* glsl */ `
attribute vec4 aSeed;
attribute vec3 aStart;    // 脱落处的面内坐标；种类（0 = 平时就有的，1～GUST_SLOTS = 第几个风槽抖下来的）
uniform float uTime, uY0, uAspect;   // uTime 按 uWrap 回绕
uniform float uWrap;
uniform vec2 uRayPh;
uniform vec4 uGust[${GUST_SLOTS}];    // 同砖：已经吹了多久（负数 = 空槽）、强度、风向
uniform float uWindAmt;   // 风的整体大小
uniform vec2 uSun;
varying float vAlpha;
varying float vGlow;
${rayChunk}
void main() {
  float ph, cyc;
  if (aStart.z < 0.5) {
    float period = 15.0 + 16.0 * aSeed.x;
    float k = floor(uWrap / period + 0.5);
    period = uWrap / k;   // 取能整除回绕周期的值，回绕时不跳
    float life = uTime / period + aSeed.y;
    ph = fract(life);
    cyc = mod(floor(life), k);   // 第几轮也跟着回绕，落点偏移不会在回绕时换掉
  } else {
    // 风抖下来的：起风后 0.3～3.8 秒之间陆续脱落（约 1.5 秒时数量翻倍），每片只活 5～9 秒，
    // 所以风止后三四秒就落完了。风小的时候只抖下来一部分。
    vec4 g = uGust[int(aStart.z + 0.5) - 1];
    float age = g.x;
    ph = (age - 0.3 - 3.5 * aSeed.y * aSeed.y) / (5.0 + 4.0 * aSeed.x);
    if (age < 0.0 || aSeed.z > g.y * uWindAmt) ph = -1.0;
    cyc = 0.0;
  }
  // 每一轮换一个落点偏移
  vec2 jit = vec2(rayHash(cyc + aSeed.z * 31.0), rayHash(cyc * 1.7 + aSeed.w * 57.0)) - 0.5;
  float fall = 1.3 + 1.5 * aSeed.z;
  vec2 driftDir = normalize(vec2(-0.8, 0.35) + (aSeed.xy - 0.5));
  vec2 side = vec2(-driftDir.y, driftDir.x);
  vec2 xz = aStart.xy + 0.7 * jit + driftDir * (0.9 * ph) + side * 0.16 * sin(ph * 9.0 + aSeed.w * 6.28);
  vec3 center = vec3(xz.x, uY0 - 0.15 - fall * ph * (0.6 + 0.4 * ph), xz.y);

  // 绕一根固定的斜轴慢转
  vec3 k = normalize(vec3(aSeed.x - 0.5, 0.35, aSeed.w - 0.5));
  float spin = 0.35 + 0.9 * aSeed.y;
  spin = 6.2831853 * floor(spin * uWrap / 6.2831853 + 0.5) / uWrap;   // 回绕周期内正好转整数圈
  float ang = uTime * spin + aSeed.z * 6.28;
  float size = 0.28 + 0.3 * aSeed.w;
  vec3 v = position * size;
  v = v * cos(ang) + cross(k, v) * sin(ang) + k * dot(k, v) * (1.0 - cos(ang));
  vec3 n = vec3(0.0, 1.0, 0.0);
  n = n * cos(ang) + cross(k, n) * sin(ang) + k * dot(k, n) * (1.0 - cos(ang));

  gl_Position = projectionMatrix * viewMatrix * vec4(center + v, 1.0);
  vec4 cc = projectionMatrix * viewMatrix * vec4(center, 1.0);
  vec2 d = (cc.xy / cc.w - uSun) * vec2(uAspect, 1.0);
  // 离太阳近、又正好在一道光里的最亮；片子转到侧对镜头时暗下去
  vGlow = exp(-dot(d, d) / 2.2) * (0.3 + 0.7 * rayPattern(d, uRayPh)) * (0.45 + 0.55 * abs(n.y));
  vAlpha = smoothstep(0.0, 0.07, ph) * (1.0 - smoothstep(0.65, 1.0, ph));
}
`;

export const dustFrag = /* glsl */ `
uniform vec3 uLeaf, uCore;
uniform float uMask;
uniform float uDust;
varying float vAlpha;
varying float vGlow;
void main() {
  vec3 col = mix(uLeaf, uCore, clamp(vGlow * 1.4, 0.0, 1.0));
  // 辉光源那一遍：只有被光照亮的那部分发光
  col = mix(col, col * vGlow * 0.8, uMask);
  gl_FragColor = vec4(col, vAlpha * uDust * (0.55 + 0.45 * vGlow));
}
`;

export const mixVert = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// 解析层：每块砖原本所在的平面格子（三角形的三条边），抬到砖心的高度，不转动。
// 和砖吃同一个抬高和下坠，所以格子和砖心始终对齐；砖和格子之间的差就是缝。
export const gridVert = /* glsl */ `
attribute vec4 aCell;
attribute vec3 aSurf;
uniform float uArch;
uniform float uY0;
uniform float uDroopBricks;
${windChunk}
${boxChunk}
varying float vAnalysis;
void main() {
  float droop = uDroopBricks > 0.5 ? uDroopA.x * droopAmt() * droopShape(aCell.xy) : 0.0;
  vec3 center = vec3(aCell.x, uY0 + uArch * aSurf.x - droop, aCell.y);
  vec3 v = vec3(position.x, 0.0, position.z) * aCell.z;
  gl_Position = projectionMatrix * viewMatrix * vec4(center + v, 1.0);
  vec4 cc = projectionMatrix * viewMatrix * vec4(center, 1.0);
  vAnalysis = analysisAt(cc.xy / cc.w);
}
`;

export const gridFrag = /* glsl */ `
uniform float uMask;
uniform float uGridAlpha;
varying float vAnalysis;
void main() {
  if (uMask > 0.5 || vAnalysis <= 0.0) discard;   // 不进辉光源
  gl_FragColor = vec4(0.95, 0.97, 0.9, vAnalysis * uGridAlpha);
}
`;
