// 打印布局统计：砖数、坡度分布。用法：npm run stats [-- key=value ...]
import { buildLayout, defaultParams } from '../src/layout.ts';

const overrides = Object.fromEntries(
  process.argv.slice(2).map((kv) => {
    const [k, v] = kv.split('=');
    return [k, Number(v)];
  }),
);
const cam = { height: 1.2, pitchDeg: 60, fovYDeg: 55, aspect: 16 / 9 };
const layout = buildLayout({ ...defaultParams, ...overrides }, cam, 6 - cam.height);
const s = layout.stats;
console.log(
  `bricks ${s.count} | clusters ${layout.clusters.length} | branches ${layout.branches.length}\n` +
    `|g|<0.15: ${(s.flat * 100).toFixed(1)}% (目标 65-70)   |g|>0.6: ${(s.steep * 100).toFixed(1)}% (目标 20-30)\n` +
    `gMax ${s.gMax.toFixed(2)}   h ∈ [${s.hMin.toFixed(2)}, ${s.hMax.toFixed(2)}]   scarps ${s.scarps}`,
);

{
  const v = Array.from(layout.soft).filter((_, i) => i % 2 === 0).sort((a, b) => a - b);
  const q = (f) => v[Math.floor(f * (v.length - 1))].toFixed(2);
  console.log(`soft  p25 ${q(0.25)}  p50 ${q(0.5)}  p75 ${q(0.75)}  p90 ${q(0.9)}  p97 ${q(0.97)}  max ${q(1)}`);
}
