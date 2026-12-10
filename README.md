# Light Through the Leaves · 树隙之光

An animated web page that looks up into a tree canopy. Against the light, a canopy tiled with equilateral-triangle tiles is pushed open by the wind, and light leaks through the gaps between the tiles.

The idea fits in one sentence: **a plane tiling covers the plane exactly, and the moment it leaves the plane, light has to leak through.** Equilateral triangles tile a plane with no gaps. As soon as a tile rotates, or the whole surface bulges, it can no longer cover its original cell. The light that leaks through is not a hole cut out. It is the same tile, facing a different way.

**Live:** deployed at [lab.starea.ai](https://lab.starea.ai)

> The full write-up (the maths, how the look was tuned, what was tried and dropped) is in [`Komorebi - Report (EN).pdf`](<Komorebi - Report (EN).pdf>). This README covers how to watch it, how to run it, and where things live in the code.

## What you are looking at

- You are sitting under a tree, turned sideways, looking up.
- About 3,800 equilateral-triangle tiles form the canopy. Three jointed, zigzagging main branches reach in from the upper right. The lower-left corner is left to the sky and the sun.
- There are only four things in the scene: tiles, branch silhouettes, sky and light.
- Everything is procedurally generated. There are no models and no texture assets.

## How to watch it

The piece starts moving as soon as the page opens; you don't need to do anything. Gusts sweep across the canopy following the **real-time wind speed in Espoo, Finland**, opening and closing the gaps in patches. In a strong gust the whole tree bends down and springs back.

On the default page:

- **Drag a box** with the left mouse button to open the analysis layer inside it. The cell each tile originally occupied is drawn as thin lines, so the difference between tile and cell is the gap. Tiles turned edge-on to your eye are outlined in orange.
- **Click** once to clear the boxes.
- **Sweep the pointer across the outer branch tips** to stir up a small gust there.

### URL options

| URL | What you see |
| --- | --- |
| no parameter | The scene only, no controls |
| `?test` | A compact English panel for trying things out |
| `?debug` | The full debug panel (in Chinese), with every parameter adjustable. Also the default when running the dev server |

If both are present, `?test` wins.

### Things to try in `?test`

Each of these corresponds to one step of the maths:

| Action | What you see |
| --- | --- |
| **Flatten / Release** | The whole canopy merges into one opaque ceiling. The light and dark shading stays, but every gap disappears |
| **Arch** (raise it) | The canopy bulges into an undulating surface. Steep areas split open in patches, gentle areas stay closed |
| **Breeze now / Strong gust now** | A patch of tiles rotates open and closes again together, and the light flickers |

The panel also has Chaos, Bloom, Analysis layer, Auto wind, Weather (Live / Calm / Breeze / Windy, with the measured Espoo wind shown underneath) and Render resolution.

## Running it locally

Requires **Node 22** (pinned in `.node-version`; Vite 8 needs Node ≥ 20.19).

```powershell
npm install
```

```powershell
npm run dev
```

The dev server runs at <http://localhost:5183> and opens with the debug panel.

```powershell
npm run build
```

Type-checks and builds a static site into `dist/`. `npm run preview` serves the build.

```powershell
npm run stats
```

Prints layout statistics (tile count, slope distribution). You can override layout parameters, e.g. `npm run stats -- side=0.3`.

### Deployment

GitHub → Cloudflare Pages. Build command `npm run build`, output directory `dist`.

The lockfile was generated with npm 10.9.2 on purpose. A lockfile from npm 11 makes `npm ci` on Cloudflare's npm 10 fail as "out of sync" (it is missing entries for the optional `@emnapi/*` dependencies). If you regenerate it, use npm 10.

## Code structure

Stack: Vite + TypeScript + three.js, with lil-gui for the panels. No framework, a single full-screen `<canvas>`.

> **A heads-up:** this was built under deadline, and most of the logic is still packed into a few large files, especially `src/main.ts`. It works, but it isn't organized the way it should be. Splitting it into proper modules is planned for a later cleanup.

| File | What it does |
| --- | --- |
| `index.html` | A single full-screen canvas |
| `src/layout.ts` | All layout data: the triangle grid, branches, canopy region, height field and thickness field. Does not depend on three.js. Uses a fixed random seed (`20261111`), so the tree is the same on every load |
| `src/shaders.ts` | All GLSL: tiles, branches, sky, the final composite (light rays, grain, vignette), dust and the analysis-layer grid lines |
| `src/main.ts` | Everything else: rendering pipeline, wind, weather, interaction, panels, performance control, and the dev-only screenshot tools |
| `scripts/stats.mjs` | `npm run stats`, prints layout statistics |
| `scripts/scan.mjs` | Sweeps height-field parameters and prints the slope distribution for each combination (`node scripts/scan.mjs`) |
| `vite.config.ts` | Dev server on port 5183, plus a dev-only middleware that saves milestone screenshots posted by the page into `screenshots/` |
| `screenshots/` | Milestone screenshots from development |
| `Materials/Reference.jpg` | The photo reference used to tune colours and branches |

### Finding your way around `src/main.ts`

Until it is split up, `main.ts` is divided by banner comments of the form `// ---------- name ----------`. Search for these (they are in Chinese):

| Banner | Contents |
| --- | --- |
| `常量：镜头、色板` | Camera, canopy height, palette, the `params` object |
| `场景时钟` | Scene clock that pauses when the tab is hidden; time wrap every 3600 s |
| `渲染器、镜头` | Renderer, camera, sun position |
| `天空` / `砖块` / `枝条剪影` / `微尘` | Sky, tiles (including the box-select analysis layer state), branch silhouettes, dust |
| `后期：选择性辉光` | Two-pass selective bloom and final composite |
| `风` | Gust slots, wind direction, whole-tree droop |
| `鼠标划过起风` | Pointer-stirred gusts at the branch tips |
| `框选解析层` | Drag-to-select analysis layer |
| `风的节奏` | Automatic breeze / strong-gust scheduling |
| `天气驱动风` | Espoo weather from Open-Meteo (every 15 min, no API key), three tiers |
| `性能` | 60 fps cap, internal resolution cap of about 2560×1440 |
| `铺平 / 释放` | The Flatten / Release animation |
| `调试面板` / `精简面板` | The `?debug` and `?test` panels |
| `里程碑截图（仅开发时）` | Dev-only milestone screenshots and leak measurements |
