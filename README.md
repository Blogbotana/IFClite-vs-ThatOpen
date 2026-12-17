# IFClite vs ThatOpen vs ifc-next

> Created by **GitHub Copilot** (Claude Sonnet 4.6).

Compare three client-side IFC viewers on the same file. Each run shows one live model. The comparison table and logs retain the results for all three engines.

## Running a comparison

1. Choose **Browse** and select an IFC file. The app stores the file in IndexedDB and clears previous results.
2. Select **Run IFClite**, **Run ThatOpen** or **Run ifc-next**. The timer starts after viewer initialization and stops at render readiness.
3. For independent measurements, fully restart the browser before running each other engine. Return to the same origin and browser profile. Results persist in localStorage. Use **Clear metrics** to reset them.

Detail controls affect IFClite and ThatOpen. The parallel and instancing controls apply to IFClite. ifc-next uses its own worker and tessellation defaults. Parse and conversion cover different work in each engine. Use **Open time** to compare the complete load up to rendering. A dash means the metric was unavailable. IFClite and ThatOpen also measure cache re-open and export artifacts.

## Stack

### IFClite pipeline

| Package | Role |
|---------|------|
| `@ifc-lite/parser` | STEP tokenisation, columnar entity index, spatial hierarchy, property/quantity extraction |
| `@ifc-lite/geometry` | WASM geometry processor — streams `MeshData` typed arrays |
| `@ifc-lite/renderer` | WebGPU renderer with 4× MSAA, ACES tone mapping, contact shading, separation lines |
| `@ifc-lite/export` | CSV, parquet/BOS, and JSON artifact export |

### ThatOpen pipeline

| Package | Role |
|---------|------|
| `@thatopen/components` | Core ECS world, scene, camera, fragment manager, IFC loader |
| `@thatopen/components-front` | `PostproductionRenderer` (Three.js + post-processing) |
| `@thatopen/fragments` | Fragment streaming worker and `.frag` binary format |
| `web-ifc` | WASM IFC parser used internally by ThatOpen |
| `three` | Three.js r187 — scene graph for the ThatOpen side |

### ifc-next pipeline

The official `@chuongmep/ifcnext-web` viewer uses Three.js, WebGL2 and WASM workers. The adapter disables its persistent tile cache for each cold run. It waits for conversion and for the visible tiles to be drawn. Products and tiles have their own rows because their counts have different meanings from entities and meshes. No sibling checkout or CDN is required.

### Dev/build tooling

| Package | Role |
|---------|------|
| Vite 8 + `vite-plugin-wasm` | Dev server and production bundler; WASM asset handling |
| TypeScript 7 | Type checking across all source |
| `@vitejs/plugin-react` | React fast-refresh in development |

## Getting started

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # production build to dist/
npm run preview   # preview production build locally
```

> IFClite requires WebGPU. ThatOpen and ifc-next require WebGL2. Use localhost or HTTPS. The dev and preview servers set cross-origin isolation headers for threaded WASM.

## Project structure

```
src/
  App.tsx              # Application shell, single active viewer, shared file input, per-viewer state
  types.ts             # Shared TypeScript interfaces (ViewerAdapter, ViewerState, etc.)
  lib/
    ifc-tree.ts        # Shared spatial-tree/entity-index helpers for IFClite + ThatOpen
    ifclite.ts         # IFClite ViewerAdapter — geometry streaming, renderer init, quality/select/pan controls
    ifcnext.ts         # ifc-next viewer, tile progress and render timing
    thatopen.ts        # ThatOpen ViewerAdapter — world setup, IFC→fragments pipeline + selection bridge
    file-system.ts     # OPFS persistence helpers
public/
  ifcnext/             # Viewer modules, CSS, workers and WASM copied by Vite
  thatopen-worker.mjs  # Copied from @thatopen/fragments at build time
  wasm/                # web-ifc WASM binaries (web-ifc.wasm, web-ifc-mt.wasm), copied at build time
```

## Implementation notes

- `vite-plugin-wasm` is required because `@ifc-lite/export` pulls in `parquet-wasm` assets.
- A Vite pre-transform plugin strips `sourceMappingURL` comments from `@ifc-lite/*` runtime JS to reduce noisy missing-source sourcemap warnings in dev logs.
- The dev and preview servers set `COOP: same-origin` + `COEP: credentialless` for WASM `SharedArrayBuffer` support.
- The ThatOpen worker and `web-ifc` WASM files are copied into `public/` by a Vite plugin hook in `vite.config.ts` so they are served same-origin and not blocked by COEP.
- IFClite render quality is tuned via `visualEnhancement` options on each frame: contact shading (`high`), separation lines (`high`), and edge contrast enabled. The canvas is sized at device pixel ratio (capped at 2×) for sharp edges on HiDPI displays.
- IFClite panning uses screen-space translation ("dragging a 2D snapshot" feel) rather than distance-scaled pan behavior.
- IFClite viewport picking uses `renderer.pick(...)` and passes `selectedId` into `renderer.render(...)` for in-view highlight.
- ThatOpen viewport picking uses `@thatopen/components-front` `Highlighter` and maps selected IDs to shared entity summaries.
- Spatial trees are built from a shared helper (`src/lib/ifc-tree.ts`) for consistent output across both viewers.
- The app imports each adapter on demand when its run starts.
- IFClite artifacts: `metrics.json` and `model.bos` (parquet/BOS geometry export, best-effort). CSV export was dropped when `@ifc-lite/export` removed `CSVExporter` in v2.
- ThatOpen artifacts: `<model>.frag` binary fragment buffer and `metrics.json`.
- Orbit-around-selection: IFClite raycasts the clicked surface point and calls `camera.setOrbitCenter(...)`; ThatOpen reads the selected element's bounding box (`model.getBoxes`) and calls `controls.setOrbitPoint(...)`.
