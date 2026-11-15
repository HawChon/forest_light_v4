// 全部着色器。颜色一律按显示用的 sRGB 数值直接写，不做线性空间转换和色调映射。

export const brickVert = /* glsl */ `
attribute vec4 aCell;   // x, z, 朝向, 法向微偏移
attribute vec3 aSurf;   // h, dh/dx, dh/dz
attribute vec4 aRand;   // 随机倾斜 x, z；厚度；备用
attribute vec2 aJit;    // 明度抖动、色相抖动
attribute vec2 aSoft;   // 柔度 0..1；枝梢程度 0..1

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

// ---- 风：全部由位置和时间直接算，不存状态 ----
uniform vec4 uGust[2];    // 这阵风已经吹了多久（秒）、风向 x、风向 z、强度（0 = 空槽）
uniform vec4 uGustQ[2];   // 画面最上风处在风向上的位置、1/波速、持续段时长、噪声种子
uniform float uWindAmt;   // 整体缩放（用户的“风”滑杆 × 铺平）
uniform float uVirt;      // 明暗波：满强度时虚拟倾斜的正切
uniform float uIdle;      // 无风时微动的正切
uniform float uBendPow;   // 摆幅随柔度上升得多陡（越大，摆得开的砖越少）
uniform float uScatter;   // 软砖的倾斜方向往两侧偏开多少

float wHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float wNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(wHash(i), wHash(i + vec2(1, 0)), f.x),
             mix(wHash(i + vec2(0, 1)), wHash(i + vec2(1, 1)), f.x), f.y);
}

// 一块砖的时间线。tau：波前到达后过了多久。返回 (几何用, 明暗用)，1 = 满倾角。
//   到达：约 0.4 秒推到最大，过冲一成（欠阻尼的阶跃响应）
//   持续：回落到六成并抖动，柔度大的抖得厉害
//   松开：衰减的余弦，一两下回弹后回正（约 1.8 秒）
vec2 gustEnv(float tau, float hold, float soft, float freq, float phase) {
  if (tau <= 0.0) return vec2(0.0);
  float rise = 1.0 - exp(-5.76 * tau) * cos(7.85 * tau);
  float level = mix(1.0, 0.6, smoothstep(0.4, 1.3, tau));
  float w = 6.2832 * freq * tau + phase;
  float fl = 0.6 * sin(w) + 0.4 * sin(w * 2.31 + 1.7);
  float u = tau - (0.4 + hold);
  float rel = u > 0.0 ? exp(-2.5 * u) * cos(6.5 * u) : 1.0;
  float flGate = smoothstep(0.3, 0.9, tau) * (u > 0.0 ? exp(-2.5 * u) : 1.0);
  float e = rise * level * rel;
  return vec2(e + (0.12 + 0.45 * soft) * fl * flGate, e + 0.07 * fl * flGate);
}

varying vec4 vBrick;
varying vec3 vJit;
varying vec2 vPlane;
varying vec4 vShadeOff;   // 两层叶影各自的整块偏移（每块砖一个值）
varying vec2 vCenter;     // 砖心的面内坐标
varying vec2 vDirSoft;    // 带方向的明暗、柔度

void main() {
  vCenter = aCell.xy;
  // 倾斜向量 t = 曲面 + 随机（风在 M2 加在这里）
  // 乱度随坡度变化：平坦处几乎不动（0.2），陡坡上把倾斜方向散开。
  // 那 0.2 的底数随拱度一起归零：哪怕不到 1° 的随机倾斜，斜着看也会露出发丝缝。
  float slopeMag = uArch * length(aSurf.yz);
  float base = 0.2 * smoothstep(0.0, 0.14, uArch);   // 拱度约 8° 起才有完整的底数
  vec2 t = -uArch * aSurf.yz + uChaos * aRand.xy * (base + uChaosSlope * slopeMag);

  // ---- 风 ----
  // wG：砖真正转动的量，乘柔度。硬砖不超过 3°，最软的摆到 40°。
  // wV：虚拟倾斜，不乘柔度，只交给明暗和叶影的平移，不参与几何。
  float soft = aSoft.x;
  float bend = 0.14 * soft + 0.56 * pow(soft, uBendPow);          // 弧度：8° × 柔度 + 32° × 柔度^n
  float freq = 1.6 * (1.0 + 0.2 * aJit.x);                        // 每块砖的抖动频率、相位各差两成
  float phase = 3.1416 * aJit.y;
  vec2 wG = vec2(0.0), wV = vec2(0.0);
  vec2 rnd = aRand.xy / max(length(aRand.xy), 1e-5);              // 每块砖一个固定的随机方向
  for (int i = 0; i < 2; i++) {
    vec4 g = uGust[i], q = uGustQ[i];
    if (g.w <= 0.0) continue;
    vec2 d = g.yz;
    // 到达时刻 = 在风向上的位置 ÷ 波速 + 枝梢滞后（≤ 0.4 秒）+ 低频噪声（±0.3 秒）
    float arrive = (dot(aCell.xy, d) - q.x) * q.y + 0.4 * aSoft.y
                 + 0.6 * (wNoise(aCell.xy * 0.3 + q.w) - 0.5);
    vec2 e = gustEnv(g.x - arrive, q.z, soft, freq, phase + q.w);
    // 软的砖不是齐刷刷地倒：各自往风向两侧偏开一些（越软偏得越多）。
    // 相邻的砖朝向不同，缝才张得开；齐倒的话整片像百叶窗，从下往上看反而合上了。
    vec2 dg = normalize(d + uScatter * soft * rnd);
    wG += dg * tan(clamp(g.w * bend * e.x, -1.2, 1.2));
    wV += d * g.w * uVirt * e.y;
  }
  // 无风时的缓慢微动：几何上乘柔度，硬砖只有明暗上的微动
  {
    vec2 ph = 6.2832 * vec2(wNoise(aCell.xy * 0.22 + 3.1), wNoise(aCell.xy * 0.22 + 17.3));
    vec2 idle = uIdle * vec2(sin(uTime * 0.55 + ph.x), sin(uTime * 0.41 + ph.y));
    wG += idle * soft;
    wV += idle;
  }
  wG *= uWindAmt;
  wV *= uWindAmt;
  // 明暗用的倾斜：真实和虚拟取大的一个，不叠加
  vec2 tShade = t + (dot(wG, wG) > dot(wV, wV) ? wG : wV);
  t += wG;
  t *= min(1.0, 1.73 / max(length(t), 1e-4));   // 总倾角封顶 60°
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
  vec3 center = vec3(aCell.x, uY0 + uArch * aSurf.x, aCell.y);
  vec3 world = center + v + vec3(0.0, aCell.w, 0.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);

  // ---- 取色：一块砖一个颜色，全部由实例属性决定 ----
  float tilt = 1.0 - ni.y;                       // 1 - cos(alpha)，正好是缝宽占比
  vec4 cc = projectionMatrix * viewMatrix * vec4(center, 1.0);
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
    vec3 ns = normalize(vec3(tShade.x, 1.0, tShade.y));
    float k = dot(ns.xz, normalize(uSunDir.xz)) / 0.139;   // 0.139 = sin 8°
    vDirSoft = vec2(uDirGain * 1.4 * k / sqrt(1.0 + k * k), aSoft.x);
  }
  vJit = vec3(aJit, aRand.w);                    // 第三个分量：枝条阴影
  // 片元在基准面内的位置（砖未转动时），用来连续采样厚度场
  vPlane = aCell.xy + position.xz * aCell.z * uScale;

  // 叶影的整块偏移：砖心抬高后的位置沿太阳方向投到上方两个虚拟平面（高 0.7、1.6 米），
  // 再加一项与倾斜向量成正比的滑动。砖内的高度差不参与投影，所以图案不会被拉长。
  vec2 slope = uSunDir.xz / max(uSunDir.y, 0.2);
  float lift = center.y - uY0;
  vec2 slide = uShadeTilt * tShade;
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
varying vec4 vBrick;    // 单砖的：薄度、其余各项之和、倾角提亮、朝阳
varying vec3 vJit;      // 明度抖动、色相抖动、枝条阴影
varying vec2 vPlane;
varying vec4 vShadeOff;
varying vec2 vCenter;
varying vec2 vDirSoft;
uniform float uClump;   // 另一套亮团的强度
uniform float uSide;    // 砖的边长
uniform float uShade;   // 上层叶影的明暗幅度
uniform float uTime;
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
  vec2 drift = uTime * vec2(0.012, -0.007);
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
  col *= 1.0 + vDirSoft.x * vec3(1.1, 1.0, 0.55); // 朝太阳倾：略亮略暖；背过去：略暗略冷

  // 纸纹：各向同性的细颗粒（1 像素和 2 像素两层），很淡
  vec2 px = floor(gl_FragCoord.xy);
  float g = 0.6 * hash(px) + 0.4 * hash(floor(px * 0.5) + 71.0);
  col *= 1.0 + uGrain * (g - 0.5);

  gl_FragColor = vec4(col * (1.0 - uMask), 1.0);
  if (uDebug > 2.5) gl_FragColor = vec4(vec3(vDirSoft.y), 1.0);
  else if (uDebug > 1.5) gl_FragColor = vec4(1.0, 0.0, 1.0, 1.0);
  else if (uDebug > 0.5) gl_FragColor = thinAmt > 0.5 ? vec4(1.0, 0.0, 1.0, 1.0) : vec4(0.0, 0.0, 0.0, 1.0);
}
`;

export const flatVert = /* glsl */ `
attribute float aFade;
varying float vFade;
varying vec2 vPos;
void main() {
  vFade = aFade;
  vPos = position.xz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// 枝条剪影。收尖的末梢往树冠里化开：不是均匀变淡，
// 而是被噪声一块块啃掉（一层按小三角格子取值，一层连续）。
export const flatFrag = /* glsl */ `
uniform vec3 uColor;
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

void main() {
  float n = 0.55 * triHash(vPos, uSide * 0.5) + 0.45 * vnoise(vPos / uSide * 3.1);
  float f = vFade * uTipFade;
  // f = 0 处完全不透；越往梢上，噪声低的地方先被啃掉，最后只剩零星几点
  float a = smoothstep(0.0, 0.22, n + 0.5 - 1.25 * f) * (1.0 - 0.35 * f);
  gl_FragColor = vec4(uColor * (1.0 - uMask), a);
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
float rayPattern(vec2 d, float time) {
  float a = atan(d.y, d.x);
  float n = 0.6 * rayNoise(a * 7.0 + time * 0.021) + 0.4 * rayNoise(a * 17.0 - time * 0.034 + 9.0);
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
uniform float uTime;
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
    float beams = 0.25 + 0.75 * rayPattern(dSun, uTime);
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
attribute vec2 aStart;    // 脱落处的面内坐标
uniform float uTime, uY0, uAspect;
uniform vec2 uSun;
varying float vAlpha;
varying float vGlow;
${rayChunk}
void main() {
  float period = 15.0 + 16.0 * aSeed.x;
  float life = uTime / period + aSeed.y;
  float ph = fract(life);
  float cyc = floor(life);
  // 每一轮换一个落点偏移
  vec2 jit = vec2(rayHash(cyc + aSeed.z * 31.0), rayHash(cyc * 1.7 + aSeed.w * 57.0)) - 0.5;
  float fall = 1.3 + 1.5 * aSeed.z;
  vec2 driftDir = normalize(vec2(-0.8, 0.35) + (aSeed.xy - 0.5));
  vec2 side = vec2(-driftDir.y, driftDir.x);
  vec2 xz = aStart + 0.7 * jit + driftDir * (0.9 * ph) + side * 0.16 * sin(ph * 9.0 + aSeed.w * 6.28);
  vec3 center = vec3(xz.x, uY0 - 0.15 - fall * ph * (0.6 + 0.4 * ph), xz.y);

  // 绕一根固定的斜轴慢转
  vec3 k = normalize(vec3(aSeed.x - 0.5, 0.35, aSeed.w - 0.5));
  float ang = uTime * (0.35 + 0.9 * aSeed.y) + aSeed.z * 6.28;
  float size = 0.28 + 0.3 * aSeed.w;
  vec3 v = position * size;
  v = v * cos(ang) + cross(k, v) * sin(ang) + k * dot(k, v) * (1.0 - cos(ang));
  vec3 n = vec3(0.0, 1.0, 0.0);
  n = n * cos(ang) + cross(k, n) * sin(ang) + k * dot(k, n) * (1.0 - cos(ang));

  gl_Position = projectionMatrix * viewMatrix * vec4(center + v, 1.0);
  vec4 cc = projectionMatrix * viewMatrix * vec4(center, 1.0);
  vec2 d = (cc.xy / cc.w - uSun) * vec2(uAspect, 1.0);
  // 离太阳近、又正好在一道光里的最亮；片子转到侧对镜头时暗下去
  vGlow = exp(-dot(d, d) / 2.2) * (0.3 + 0.7 * rayPattern(d, uTime)) * (0.45 + 0.55 * abs(n.y));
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
