// 扫高度场参数看坡度分布：node scripts/scan.mjs
import { buildLayout, defaultParams } from '../src/layout.ts';
const cam = { height: 1.2, pitchDeg: 60, fovYDeg: 55, aspect: 16 / 9 };
for (const scarpReturn of [3, 5, 9]) for (const scarpCore of [0.3, 0.45]) for (const scarpLength of [0.5, 0.8]) for (const scarpSpacing of [1.7, 2.4]) {
  const s = buildLayout({ ...defaultParams, scarpReturn, scarpCore, scarpLength, scarpSpacing }, cam, 4.8).stats;
  console.log(`ret=${scarpReturn} core=${scarpCore} len=${scarpLength} sp=${scarpSpacing}  flat ${(s.flat*100).toFixed(1)}  steep ${(s.steep*100).toFixed(1)}  h [${s.hMin.toFixed(2)}, ${s.hMax.toFixed(2)}]  n=${s.scarps}`);
}
