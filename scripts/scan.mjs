// 扫参数：node scripts/scan.mjs
import { buildLayout, defaultParams } from '../src/layout.ts';
const cam = { height: 1.2, pitchDeg: 60, fovYDeg: 55, aspect: 16 / 9 };
for (const L of [3, 4]) for (const rm of [0.1, 0.15, 0.25]) for (const st of [[0.35, 0.6], [0.5, 0.75]]) {
  const s = buildLayout({ ...defaultParams, stairLevels: L, riserMin: rm, steepThin: st }, cam, 4.8).stats;
  console.log(`L=${L} riserMin=${rm} thin=${st}  flat ${(s.flat*100).toFixed(1)}  steep ${(s.steep*100).toFixed(1)}  gMax ${s.gMax.toFixed(2)} hMax ${s.hMax.toFixed(2)}`);
}
