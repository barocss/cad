#!/usr/bin/env node
/**
 * 50-Part Real-World Industrial Mechanical Corpus Gate (`@barocss/cad`).
 *
 * Exercises 50 deterministic industrial mechanical parts across 5 categories (10 each):
 *   1. CNC Machined Housings & Brackets (`cnc`)
 *   2. Turned Shafts, Flanges & Threads (`turned`)
 *   3. Sheet Metal Enclosures & Bends (`sheet`)
 *   4. Structural EN/AISC Weldment Frames (`frames`)
 *   5. Multi-Part Parametric Assemblies (`assemblies`)
 *
 * For every part, executes and scores 4 real production pipelines:
 *   1. Exact B-Rep build + `checkBrep({ strict: true })` (plus `solveAssembly` + `checkAssemblyInterference` for assemblies)
 *   2. STEP AP242 Export -> Re-Import -> `checkBrep({ strict: true })` + Volume Parity (<= 1%)
 *   3. 2D Production Drawing (`@barocss/cad-projection`: 4-view HLR SVG + Vector PDF)
 *   4. 6-Process Manufacturing DFM & Quote (`@barocss/cad-cae/dfm`: `analyzeDfm`)
 *
 * Usage:
 *   node packages/barocss-cad/scripts/audit-industrial-corpus.mjs [--json] [--external] [--category cnc|turned|sheet|frames|assemblies] [--part <id>]
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const HERE = import.meta.dirname;
const REPO = resolve(HERE, '../../..');
const { build: esbuild } = createRequire(join(REPO, 'package.json'))('esbuild');

const WORKSPACE_PACKAGES = Object.freeze([
  'barocss-cad',
  'barocss-cad-frames',
  'barocss-cad-sheet',
  'barocss-cad-parts',
  'barocss-cad-projection',
  'barocss-cad-cae',
]);

const VOLUME_PARITY_TOL = 0.01; // 1.0% max relative volume drift across STEP AP242 round-trip

function parseArgs(argv) {
  let json = false;
  let external = false;
  let category = null;
  let partId = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--external') external = true;
    else if (arg === '--category' && argv[i + 1]) category = argv[++i];
    else if (arg === '--part' && argv[i + 1]) partId = argv[++i];
  }
  return { json, external, category, partId };
}

function createWorkspaceResolverPlugin() {
  const exactExports = new Map();
  for (const dir of WORKSPACE_PACKAGES) {
    const pkgDir = join(REPO, 'packages', dir);
    const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    for (const [subpath, target] of Object.entries(pkg.exports ?? {})) {
      if (subpath.includes('*')) continue;
      const resolved =
        typeof target === 'string'
          ? target
          : target?.['barocss-source'] ?? target?.import ?? target?.default;
      if (typeof resolved === 'string') {
        const key = subpath === '.' ? pkg.name : `${pkg.name}${subpath.slice(1)}`;
        exactExports.set(key, join(pkgDir, resolved));
      }
    }
  }
  return {
    name: 'barocss-corpus-workspace-resolver',
    setup(buildApi) {
      buildApi.onResolve({ filter: /^@barocss\// }, (args) => {
        const hit = exactExports.get(args.path);
        return hit ? { path: hit } : null;
      });
    },
  };
}

async function loadWorkspaceSdk() {
  const scratchDir = mkdtempSync(join(tmpdir(), 'barocss-corpus-sdk-'));
  const bundlePath = join(scratchDir, 'sdk-bundle.mjs');
  const entrySource = [
    'export * as cad from "@barocss/cad";',
    'export * as cadApi from "@barocss/cad/api";',
    'export * as cadAssembly from "@barocss/cad/assembly";',
    'export * as cadFrames from "@barocss/cad-frames";',
    'export * as cadSheet from "@barocss/cad-sheet";',
    'export * as cadParts from "@barocss/cad-parts";',
    'export * as cadProjection from "@barocss/cad-projection";',
    'export * as cadCaeDfm from "@barocss/cad-cae/dfm";',
  ].join('\n');

  await esbuild({
    stdin: {
      contents: entrySource,
      resolveDir: REPO,
      loader: 'js',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    outfile: bundlePath,
    logLevel: 'silent',
    plugins: [createWorkspaceResolverPlugin()],
  });

  const sdk = await import(pathToFileURL(bundlePath).href);
  return {
    sdk,
    cleanup: () => rmSync(scratchDir, { recursive: true, force: true }),
  };
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function buildCorpusSpecs(sdk) {
  const { cad, cadAssembly, cadFrames } = sdk;
  const {
    booleanAnalytic,
    evaluateCadPart,
    outputOf,
    transformBrep,
  } = cad;
  const {
    createAssembly,
    definePartAnchor,
    solveAssembly,
  } = cadAssembly;
  const {
    AISC_HSS_RECT_SECTIONS,
    AISC_W_SECTIONS,
    EN_CHS_SECTIONS,
    EN_HEA_SECTIONS,
    EN_IPE_SECTIONS,
    EN_RHS_SECTIONS,
    EN_SHS_SECTIONS,
  } = cadFrames;

  const partDoc = (features, parameters = {}) => ({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters,
    features,
  });

  const evalSingle = (features, outId, parameters = {}) => {
    const snap = evaluateCadPart(partDoc(features, parameters));
    const out = outId ? outputOf(snap, outId) : snap.outputs[snap.outputs.length - 1];
    if (!out?.brep) throw new Error(`Missing B-Rep output "${outId ?? '<last>'}"`);
    return { breps: [out.brep] };
  };

  const evalMulti = (features, ids, parameters = {}) => {
    const snap = evaluateCadPart(partDoc(features, parameters));
    const breps = ids.map((id) => {
      const out = outputOf(snap, id);
      if (!out?.brep) throw new Error(`Missing B-Rep output "${id}"`);
      return out.brep;
    });
    return { breps };
  };

  const translate = (brep, dx, dy, dz) =>
    transformBrep(brep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [dx, dy, dz] });

  const boxCenteredXY = (dx, dy, dz, z0 = 0) => {
    const snap = evaluateCadPart(
      partDoc([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-dx / 2, -dy / 2], max: [dx / 2, dy / 2] },
        { id: 'b', kind: 'extrude', sketch: 'sk', height: dz },
      ]),
    );
    const b = outputOf(snap, 'b').brep;
    return z0 === 0 ? b : translate(b, 0, 0, z0);
  };

  const boxOrigin = (dx, dy, dz) => translate(boxCenteredXY(dx, dy, dz, 0), dx / 2, dy / 2, 0);

  const cylZ = (radius, height, cx = 0, cy = 0, z0 = 0) => {
    const snap = evaluateCadPart(
      partDoc([
        { id: 'sk', kind: 'sketch', profile: 'circle', center: [cx, cy], radius },
        { id: 'c', kind: 'extrude', sketch: 'sk', height },
      ]),
    );
    const b = outputOf(snap, 'c').brep;
    return z0 === 0 ? b : translate(b, 0, 0, z0);
  };

  const cylX = (radius, length, x0 = 0, cy = 0, cz = 0) => {
    const c = cylZ(radius, length, 0, 0, 0);
    // Rotate +Z -> +X: (x,y,z) -> (z, y, -x)
    return transformBrep(c, {
      matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0],
      offset: [x0, cy, cz],
    });
  };

  const cylY = (radius, length, cx = 0, y0 = 0, cz = 0) => {
    const c = cylZ(radius, length, 0, 0, 0);
    // Rotate +Z -> +Y: (x,y,z) -> (x, z, -y)
    return transformBrep(c, {
      matrix: [1, 0, 0, 0, 0, 1, 0, -1, 0],
      offset: [cx, y0, cz],
    });
  };

  const boolOp = (a, b, op) => {
    const res = booleanAnalytic(a, b, op);
    return res.brep ?? res;
  };

  const plateWithHoles = (w, d, h, holes) => {
    let body = boxCenteredXY(w, d, h, 0);
    for (const [cx, cy, r] of holes) {
      body = boolOp(body, cylZ(r, h + 6, cx, cy, -3), 'difference');
    }
    return body;
  };

  // =========================================================================
  // Category 1: CNC Machined Housings & Brackets (10 parts)
  // =========================================================================
  const cncParts = [
    {
      id: 'cnc-01-nema23-motor-mount',
      name: 'NEMA-23 Motor Mount Plate',
      category: 'cnc',
      dfmProcess: 'cnc-3axis',
      material: 'aluminum-6061',
      build: () => {
        let b = boxCenteredXY(80, 80, 10, 0);
        b = boolOp(b, cylZ(19.05, 16, 0, 0, -3), 'difference');
        for (const [x, y] of [[-23.57, -23.57], [23.57, -23.57], [23.57, 23.57], [-23.57, 23.57]]) {
          b = boolOp(b, cylZ(2.75, 16, x, y, -3), 'difference');
          b = boolOp(b, cylZ(5.0, 5, x, y, 6), 'difference');
        }
        return { breps: [b] };
      },
    },
    {
      id: 'cnc-02-ribbed-l-bracket',
      name: 'Ribbed Heavy L-Bracket',
      category: 'cnc',
      dfmProcess: 'cnc-3axis',
      material: 'aluminum-6061',
      build: () => {
        const base = boxOrigin(90, 60, 12);
        const wall = boxOrigin(12, 60, 72);
        const rib = translate(boxOrigin(50, 10, 44), 12, 25, 12);
        let b = boolOp(boolOp(base, wall, 'union'), rib, 'union');
        b = boolOp(b, cylZ(4.5, 20, 65, 16, -4), 'difference');
        b = boolOp(b, cylZ(4.5, 20, 65, 44, -4), 'difference');
        b = boolOp(b, cylX(4.5, 20, -4, 16, 52), 'difference');
        b = boolOp(b, cylX(4.5, 20, -4, 44, 52), 'difference');
        return { breps: [b] };
      },
    },
    {
      id: 'cnc-03-electronics-pocket-housing',
      name: 'CNC Pocketed Electronics Housing',
      category: 'cnc',
      dfmProcess: 'cnc-3axis',
      material: 'aluminum-6061',
      build: () => {
        let b = boxCenteredXY(120, 80, 32, 0);
        const cavity = boxCenteredXY(104, 64, 28, 6);
        b = boolOp(b, cavity, 'difference');
        for (const [x, y] of [[-42, -22], [42, -22], [42, 22], [-42, 22]]) {
          b = boolOp(b, cylZ(5, 24, x, y, 6), 'union');
          b = boolOp(b, cylZ(2.2, 20, x, y, 14), 'difference');
        }
        return { breps: [b] };
      },
    },
    {
      id: 'cnc-04-bearing-pillow-block',
      name: 'Machined Bearing Pillow Block',
      category: 'cnc',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () => {
        const foot = boxCenteredXY(110, 36, 14, 0);
        const riser = boxCenteredXY(54, 36, 36, 14);
        const hub = cylY(27, 36, 0, -18, 42);
        let b = boolOp(boolOp(foot, riser, 'union'), hub, 'union');
        b = boolOp(b, cylY(15, 48, 0, -24, 42), 'difference');
        b = boolOp(b, cylZ(5.5, 24, -40, 0, -4), 'difference');
        b = boolOp(b, cylZ(5.5, 24, 40, 0, -4), 'difference');
        return { breps: [b] };
      },
    },
    {
      id: 'cnc-05-hydraulic-manifold',
      name: 'Cross-Drilled Hydraulic Manifold Block',
      category: 'cnc',
      dfmProcess: 'cnc-3axis',
      material: 'aluminum-6061',
      build: () => {
        let b = boxCenteredXY(90, 50, 40, 0);
        b = boolOp(b, cylX(7, 100, -50, 0, 20), 'difference');
        for (const x of [-25, 0, 25]) {
          b = boolOp(b, cylZ(5, 30, x, 0, 16), 'difference');
          b = boolOp(b, cylY(4.5, 30, x, 0, 20), 'difference');
        }
        return { breps: [b] };
      },
    },
    {
      id: 'cnc-06-clevis-yoke',
      name: 'Forked Clevis Yoke Bracket',
      category: 'cnc',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () => {
        const base = boxCenteredXY(56, 44, 16, 0);
        const earL = translate(boxCenteredXY(12, 44, 42, 16), -22, 0, 0);
        const earR = translate(boxCenteredXY(12, 44, 42, 16), 22, 0, 0);
        let b = boolOp(boolOp(base, earL, 'union'), earR, 'union');
        b = boolOp(b, cylX(8, 70, -35, 0, 42), 'difference');
        b = boolOp(b, cylZ(6, 24, 0, 0, -4), 'difference');
        return { breps: [b] };
      },
    },
    {
      id: 'cnc-07-gearbox-adapter-plate',
      name: 'Stepped Servo Gearbox Adapter',
      category: 'cnc',
      dfmProcess: 'cnc-3axis',
      material: 'aluminum-6061',
      build: () => {
        const sq = boxCenteredXY(90, 90, 12, 0);
        const boss = cylZ(34, 10, 0, 0, 12);
        let b = boolOp(sq, boss, 'union');
        b = boolOp(b, cylZ(22, 28, 0, 0, -3), 'difference');
        for (const [x, y] of [[-32, -32], [32, -32], [32, 32], [-32, 32]]) {
          b = boolOp(b, cylZ(3.3, 20, x, y, -4), 'difference');
        }
        return { breps: [b] };
      },
    },
    {
      id: 'cnc-08-finned-heatsink',
      name: 'Milled 6-Fin Aluminum Heatsink',
      category: 'cnc',
      dfmProcess: 'cnc-3axis',
      material: 'aluminum-6061',
      build: () => {
        let b = boxCenteredXY(100, 60, 8, 0);
        for (let i = 0; i < 6; i++) {
          const y = -22.5 + i * 9;
          const fin = translate(boxCenteredXY(100, 3, 20, 8), 0, y, 0);
          b = boolOp(b, fin, 'union');
        }
        b = boolOp(b, cylZ(3.2, 14, -40, 0, -3), 'difference');
        b = boolOp(b, cylZ(3.2, 14, 40, 0, -3), 'difference');
        return { breps: [b] };
      },
    },
    {
      id: 'cnc-09-split-clamp-block',
      name: 'Split Shaft Clamping Block',
      category: 'cnc',
      dfmProcess: 'cnc-3axis',
      material: 'aluminum-6061',
      build: () => {
        let b = boxCenteredXY(64, 46, 22, 0);
        b = boolOp(b, cylZ(12, 30, -6, 0, -4), 'difference');
        b = boolOp(b, translate(boxCenteredXY(30, 3, 30, -4), 19, 0, 0), 'difference');
        b = boolOp(b, cylY(3.3, 56, 20, -28, 11), 'difference');
        return { breps: [b] };
      },
    },
    {
      id: 'cnc-10-gimbal-yoke-5axis',
      name: '5-Axis Sensor Gimbal Yoke',
      category: 'cnc',
      dfmProcess: 'cnc-5axis',
      material: 'aluminum-6061',
      build: () => {
        const base = boxCenteredXY(84, 40, 10, 0);
        const armL = translate(boxCenteredXY(10, 36, 48, 10), -37, 0, 0);
        const armR = translate(boxCenteredXY(10, 36, 48, 10), 37, 0, 0);
        const boss = cylZ(16, 8, 0, 0, 10);
        let b = boolOp(boolOp(boolOp(base, armL, 'union'), armR, 'union'), boss, 'union');
        b = boolOp(b, cylZ(8, 26, 0, 0, -4), 'difference');
        b = boolOp(b, cylX(6, 100, -50, 0, 44), 'difference');
        return { breps: [b] };
      },
    },
  ];

  // =========================================================================
  // Category 2: Turned Shafts, Flanges & Threads (10 parts)
  // =========================================================================
  const turnedParts = [
    {
      id: 'turn-01-stepped-drive-shaft',
      name: 'Stepped Drive Shaft with Keyseat & Groove',
      category: 'turned',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        evalSingle(
          [
            {
              id: 's',
              kind: 'shaft',
              steps: [
                {
                  diameter: 20,
                  length: 40,
                  keyseats: [{ width: 6, depth: 3.5, length: 18, offset: 5, ends: 'square' }],
                  grooves: [{ diameter: 19, width: 1.3, at: 30 }],
                },
                { diameter: 28, length: 30 },
                { diameter: 20, length: 25 },
              ],
              chamfers: [1, 1],
            },
          ],
          's',
        ),
    },
    {
      id: 'turn-02-spindle-shaft-crosshole',
      name: '4-Step Spindle Shaft with Cross-Pin Hole',
      category: 'turned',
      dfmProcess: 'cnc-3axis',
      material: 'stainless-304',
      build: () =>
        evalSingle(
          [
            {
              id: 's',
              kind: 'shaft',
              steps: [
                { diameter: 16, length: 24 },
                { diameter: 24, length: 35, grooves: [{ diameter: 22.8, width: 1.5, at: 10 }] },
                { diameter: 32, length: 28 },
                { diameter: 20, length: 30 },
              ],
              holes: [{ diameter: 5, at: 100 }],
              chamfers: [0.8, 0.8],
            },
          ],
          's',
        ),
    },
    {
      id: 'turn-03-slip-on-pipe-flange',
      name: 'Slip-On Raised-Face 6-Bolt Pipe Flange',
      category: 'turned',
      dfmProcess: 'cnc-3axis',
      material: 'stainless-304',
      build: () =>
        evalSingle(
          [
            {
              id: 'flange',
              kind: 'pipe-flange',
              style: 'slip-on',
              outerDiameter: 110,
              flangeThickness: 12,
              boreDiameter: 35,
              boltCircleDiameter: 80,
              boltCount: 6,
              boltHoleDiameter: 10,
              raisedFaceDiameter: 60,
              raisedFaceHeight: 2,
              hubDiameter: 54,
              hubHeight: 14,
            },
          ],
          'flange',
        ),
    },
    {
      id: 'turn-04-weld-neck-pipe-flange',
      name: 'Weld-Neck Tapered 8-Bolt Pipe Flange',
      category: 'turned',
      dfmProcess: 'cnc-3axis',
      material: 'stainless-304',
      build: () =>
        evalSingle(
          [
            {
              id: 'flange',
              kind: 'pipe-flange',
              style: 'weld-neck',
              outerDiameter: 120,
              flangeThickness: 14,
              boreDiameter: 38,
              boltCircleDiameter: 90,
              boltCount: 8,
              boltHoleDiameter: 11,
              raisedFaceDiameter: 66,
              raisedFaceHeight: 2,
              hubDiameter: 60,
              hubHeight: 24,
              neckTipDiameter: 46,
            },
          ],
          'flange',
        ),
    },
    {
      id: 'turn-05-blind-pressure-flange',
      name: 'Blind Pressure Vessel Flange',
      category: 'turned',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        evalSingle(
          [
            {
              id: 'flange',
              kind: 'pipe-flange',
              style: 'blind',
              outerDiameter: 115,
              flangeThickness: 16,
              boltCircleDiameter: 85,
              boltCount: 8,
              boltHoleDiameter: 10,
              raisedFaceDiameter: 64,
              raisedFaceHeight: 2,
            },
          ],
          'flange',
        ),
    },
    {
      id: 'turn-06-rigid-sleeve-coupling',
      name: 'Stepped Rigid Sleeve Coupling',
      category: 'turned',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        evalSingle(
          [
            {
              id: 'c',
              kind: 'coupling',
              row: {
                kind: 'coupling',
                id: 'CORP-C20',
                type: 'rigid sleeve',
                bore: [12, 14],
                outside: 32,
                length: 44,
                boreStep: 20,
                estimate: true,
              },
            },
          ],
          'c',
        ),
    },
    {
      id: 'turn-07-m10-helical-hex-bolt',
      name: 'Modelled Helical M10x1.5 Hex Bolt',
      category: 'turned',
      dfmProcess: 'cnc-3axis',
      material: 'stainless-304',
      build: () =>
        evalSingle(
          [
            {
              id: 'bolt',
              kind: 'thread',
              form: 'helical',
              diameter: 10,
              pitch: 1.5,
              seat: 12,
              length: 12,
              hex: { across: 16, height: 6 },
              flankAngle: 90,
              clearance: 0.15,
            },
          ],
          'bolt',
        ),
    },
    {
      id: 'turn-08-m10-helical-hex-nut',
      name: 'Modelled Internal Helical M10x1.5 Hex Nut',
      category: 'turned',
      dfmProcess: 'cnc-3axis',
      material: 'stainless-304',
      build: () =>
        evalSingle(
          [
            {
              id: 'nut',
              kind: 'thread',
              form: 'helical',
              diameter: 10,
              pitch: 1.5,
              seat: 2,
              hex: { across: 17, height: 8, internal: true },
              flankAngle: 90,
              clearance: 0.15,
            },
          ],
          'nut',
        ),
    },
    {
      id: 'turn-09-spur-gear-m2-z16',
      name: 'Involute Spur Gear (m=2, z=16)',
      category: 'turned',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        evalSingle(
          [
            {
              id: 'g',
              kind: 'spur-gear',
              module: 2,
              teeth: 16,
              faceWidth: 12,
              bore: 10,
              center: [0, 0],
              generator: 'spur-gear@1',
            },
          ],
          'g',
        ),
    },
    {
      id: 'turn-10-split-shaft-collar',
      name: 'Split-Clamp Shaft Collar (Ø20 Bore)',
      category: 'turned',
      dfmProcess: 'cnc-3axis',
      material: 'aluminum-6061',
      build: () =>
        evalSingle(
          [
            {
              id: 'collar',
              kind: 'shaft-collar',
              style: 'split-clamp',
              boreDiameter: 20,
              outerDiameter: 40,
              width: 14,
              chamfer: 1.0,
              screwDiameter: 4.5,
              slitWidth: 2.0,
            },
          ],
          'collar',
        ),
    },
  ];

  // =========================================================================
  // Category 3: Sheet Metal Enclosures & Bends (10 parts)
  // =========================================================================
  const sheetParts = [
    {
      id: 'sheet-01-l-bracket-90',
      name: '90° Sheet Metal L-Bracket (2mm)',
      category: 'sheet',
      dfmProcess: 'sheet-metal',
      material: 'aluminum-6061',
      build: () =>
        evalSingle(
          [
            { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
            { id: 'b', kind: 'sheet-base', sketch: 's', thickness: 2, bendRadius: 2, kFactor: 0.4 },
            { id: 'f1', kind: 'sheet-flange', target: 'b', edge: 'b.side1|b.top', length: 30, angle: 90 },
          ],
          'f1',
        ),
    },
    {
      id: 'sheet-02-u-channel-tray',
      name: 'U-Channel Mounting Tray (1.5mm)',
      category: 'sheet',
      dfmProcess: 'sheet-metal',
      material: 'aluminum-6061',
      build: () =>
        evalSingle(
          [
            { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 60] },
            { id: 'b', kind: 'sheet-base', sketch: 's', thickness: 1.5, bendRadius: 1.5, kFactor: 0.4 },
            { id: 'f1', kind: 'sheet-flange', target: 'b', edge: 'b.side0|b.top', length: 28, angle: 90 },
            { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'b.side2|b.top', length: 28, angle: 90 },
          ],
          'f2',
        ),
    },
    {
      id: 'sheet-03-four-wall-chassis',
      name: '4-Wall Sheet Metal Enclosure Base',
      category: 'sheet',
      dfmProcess: 'sheet-metal',
      material: 'aluminum-6061',
      build: () =>
        evalSingle(
          [
            { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [140, 100] },
            { id: 'b', kind: 'sheet-base', sketch: 's', thickness: 1.5, bendRadius: 2, kFactor: 0.4 },
            { id: 'f1', kind: 'sheet-flange', target: 'b', edge: 'b.side0|b.top', length: 24, angle: 90 },
            { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'b.side1|b.top', length: 24, angle: 90 },
            { id: 'f3', kind: 'sheet-flange', target: 'f2', edge: 'b.side2|b.top', length: 24, angle: 90 },
            { id: 'f4', kind: 'sheet-flange', target: 'f3', edge: 'b.side3|b.top', length: 24, angle: 90 },
          ],
          'f4',
        ),
    },
    {
      id: 'sheet-04-z-offset-jog-bracket',
      name: 'Z-Offset Sheet Metal Jog Bracket',
      category: 'sheet',
      dfmProcess: 'sheet-metal',
      material: 'steel-1018',
      build: () =>
        evalSingle(
          [
            { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [90, 40] },
            { id: 'b', kind: 'sheet-base', sketch: 's', thickness: 2, bendRadius: 2, kFactor: 0.42 },
            { id: 'j', kind: 'sheet-jog', target: 'b', edge: 'b.side1|b.top', offset: 12, length: 22, angle: 90 },
          ],
          'j',
        ),
    },
    {
      id: 'sheet-05-hemmed-access-panel',
      name: 'Safety-Hemmed Cover Panel',
      category: 'sheet',
      dfmProcess: 'sheet-metal',
      material: 'aluminum-6061',
      build: () =>
        evalSingle(
          [
            { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 70] },
            { id: 'b', kind: 'sheet-base', sketch: 's', thickness: 1.2, bendRadius: 1.2, kFactor: 0.38 },
            { id: 'hm', kind: 'sheet-hem', target: 'b', edge: 'b.side0|b.top', style: 'open', gap: 1.2, length: 10 },
          ],
          'hm',
        ),
    },
    {
      id: 'sheet-06-contour-l-rail',
      name: 'Contour-Flange Structural L-Rail',
      category: 'sheet',
      dfmProcess: 'sheet-metal',
      material: 'steel-1018',
      build: () =>
        evalSingle(
          [
            {
              id: 'c',
              kind: 'sheet-contour',
              path: [[0, 0], [45, 0], [45, 35]],
              side: 'left',
              width: 110,
              thickness: 2,
              bendRadius: 2.5,
              kFactor: 0.42,
            },
          ],
          'c',
        ),
    },
    {
      id: 'sheet-07-contour-hat-channel',
      name: 'Multi-Bend Hat-Section Stiffener',
      category: 'sheet',
      dfmProcess: 'sheet-metal',
      material: 'steel-1018',
      build: () =>
        evalSingle(
          [
            {
              id: 'c',
              kind: 'sheet-contour',
              path: [[0, 0], [20, 0], [20, 28], [60, 28], [60, 0], [80, 0]],
              side: 'left',
              width: 120,
              thickness: 1.5,
              bendRadius: 2,
              kFactor: 0.4,
            },
          ],
          'c',
        ),
    },
    {
      id: 'sheet-08-angled-deflector-clip',
      name: 'Dual-Angle 45°/120° Sheet Deflector',
      category: 'sheet',
      dfmProcess: 'sheet-metal',
      material: 'aluminum-6061',
      build: () =>
        evalSingle(
          [
            { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [75, 40] },
            { id: 'b', kind: 'sheet-base', sketch: 's', thickness: 2, bendRadius: 2, kFactor: 0.4 },
            { id: 'f1', kind: 'sheet-flange', target: 'b', edge: 'b.side1|b.top', length: 24, angle: 45 },
            { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'b.side3|b.top', length: 22, angle: 120 },
          ],
          'f2',
        ),
    },
    {
      id: 'sheet-09-din-rail-bracket-jog',
      name: 'DIN-Rail Mount with Flange + 45° Jog',
      category: 'sheet',
      dfmProcess: 'sheet-metal',
      material: 'stainless-304',
      build: () =>
        evalSingle(
          [
            { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [110, 55] },
            { id: 'b', kind: 'sheet-base', sketch: 's', thickness: 1.5, bendRadius: 2, kFactor: 0.42 },
            { id: 'f1', kind: 'sheet-flange', target: 'b', edge: 'b.side0|b.top', length: 22, angle: 90 },
            { id: 'j1', kind: 'sheet-jog', target: 'f1', edge: 'b.side2|b.top', offset: 10, length: 16, angle: 45 },
          ],
          'j1',
        ),
    },
    {
      id: 'sheet-10-heavy-mounting-angle',
      name: 'Heavy 3mm Steel Mounting Angle',
      category: 'sheet',
      dfmProcess: 'sheet-metal',
      material: 'steel-1018',
      build: () =>
        evalSingle(
          [
            { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [150, 75] },
            { id: 'b', kind: 'sheet-base', sketch: 's', thickness: 3, bendRadius: 4, kFactor: 0.44 },
            { id: 'f1', kind: 'sheet-flange', target: 'b', edge: 'b.side1|b.top', length: 45, angle: 90 },
            { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'b.side0|b.top', length: 30, angle: 90, flip: true },
          ],
          'f2',
        ),
    },
  ];

  // =========================================================================
  // Category 4: Structural EN/AISC Weldment Frames (10 parts)
  // =========================================================================
  const aiscWFirst = AISC_W_SECTIONS.rows[0].size;
  const aiscHssFirst = AISC_HSS_RECT_SECTIONS.rows[0].size;
  const enRhsFirst = EN_RHS_SECTIONS.rows[0].size;
  const enChsFirst = EN_CHS_SECTIONS.rows[0].size;

  const frameParts = [
    {
      id: 'frame-01-en-shs-portal',
      name: 'EN SHS 50x50x4 Mitered Portal Frame (4 Members)',
      category: 'frames',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        evalMulti(
          [
            {
              id: 'portal',
              kind: 'frame',
              section: { kind: 'table', table: EN_SHS_SECTIONS, size: 'SHS 50x50x4' },
              points: [[0, 0, 0], [600, 0, 0], [600, 0, 450], [0, 0, 450]],
              segments: [[0, 1], [1, 2], [2, 3], [3, 0]],
              corners: { default: 'mitre' },
            },
          ],
          ['portal/0', 'portal/1', 'portal/2', 'portal/3'],
        ),
    },
    {
      id: 'frame-02-en-ipe120-beam',
      name: 'EN IPE120 Structural Crossbeam',
      category: 'frames',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        evalSingle(
          [
            {
              id: 'beam',
              kind: 'frame-member',
              section: { kind: 'table', table: EN_IPE_SECTIONS, size: 'IPE120' },
              start: [0, 0, 0],
              end: [600, 0, 0],
            },
          ],
          'beam',
        ),
    },
    {
      id: 'frame-03-en-hea100-column',
      name: 'EN HEA100 Vertical Steel Column',
      category: 'frames',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        evalSingle(
          [
            {
              id: 'col',
              kind: 'frame-member',
              section: { kind: 'table', table: EN_HEA_SECTIONS, size: 'HEA100' },
              start: [0, 0, 0],
              end: [0, 0, 500],
            },
          ],
          'col',
        ),
    },
    {
      id: 'frame-04-en-rhs-u-subframe',
      name: `EN ${enRhsFirst} Mitered U-Subframe`,
      category: 'frames',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        evalMulti(
          [
            {
              id: 'uframe',
              kind: 'frame',
              section: { kind: 'table', table: EN_RHS_SECTIONS, size: enRhsFirst },
              points: [[0, 0, 0], [0, 350, 0], [500, 350, 0], [500, 0, 0]],
              segments: [[0, 1], [1, 2], [2, 3]],
              corners: { default: 'mitre' },
            },
          ],
          ['uframe/0', 'uframe/1', 'uframe/2'],
        ),
    },
    {
      id: 'frame-05-en-chs-brace',
      name: `EN ${enChsFirst} Tubular Diagonal Brace`,
      category: 'frames',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        evalSingle(
          [
            {
              id: 'brace',
              kind: 'frame-member',
              section: { kind: 'table', table: EN_CHS_SECTIONS, size: enChsFirst },
              start: [0, 0, 0],
              end: [360, 0, 360],
            },
          ],
          'brace',
        ),
    },
    {
      id: 'frame-06-aisc-w-girder',
      name: `AISC ${aiscWFirst} Wide-Flange Girder`,
      category: 'frames',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        evalSingle(
          [
            {
              id: 'girder',
              kind: 'frame-member',
              section: { kind: 'table', table: AISC_W_SECTIONS, size: aiscWFirst },
              start: [0, 0, 0],
              end: [700, 0, 0],
            },
          ],
          'girder',
        ),
    },
    {
      id: 'frame-07-aisc-hss-skid',
      name: `AISC ${aiscHssFirst} Equipment Skid (4 Members)`,
      category: 'frames',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        evalMulti(
          [
            {
              id: 'skid',
              kind: 'frame',
              section: { kind: 'table', table: AISC_HSS_RECT_SECTIONS, size: aiscHssFirst },
              points: [[0, 0, 0], [700, 0, 0], [700, 450, 0], [0, 450, 0]],
              segments: [[0, 1], [1, 2], [2, 3], [3, 0]],
              corners: { default: 'mitre' },
            },
          ],
          ['skid/0', 'skid/1', 'skid/2', 'skid/3'],
        ),
    },
    {
      id: 'frame-08-column-base-plate',
      name: 'SHS Column with 4-Bolt Base Plate',
      category: 'frames',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        evalMulti(
          [
            {
              id: 'col',
              kind: 'frame-member',
              section: { kind: 'table', table: EN_SHS_SECTIONS, size: 'SHS 50x50x4' },
              start: [0, 0, 0],
              end: [0, 0, 320],
            },
            {
              id: 'bp',
              kind: 'frame-base-plate',
              target: 'col',
              face: 'col.start',
              center: [0, 0],
              width: 110,
              length: 110,
              thickness: 10,
              cornerRadius: 8,
              boltPattern: '4-bolt',
              boltHoleDiameter: 11,
              boltMargin: 16,
              join: false,
            },
          ],
          ['col', 'bp'],
        ),
    },
    {
      id: 'frame-09-gusseted-corner-bracket',
      name: 'Twin-Side Gusseted 4040 Frame Corner Bracket',
      category: 'frames',
      dfmProcess: 'cnc-3axis',
      material: 'aluminum-6061',
      build: () =>
        evalSingle(
          [
            {
              id: 'cb',
              kind: 'frame-corner-bracket',
              gussetStyle: 'twin-side',
              legLength: 40,
              legHeight: 40,
              width: 36,
              wallThickness: 6,
              gussetThickness: 5,
              boltDiameter: 8.5,
              slotLength: 6,
              holesPerLeg: 1,
            },
          ],
          'cb',
        ),
    },
    {
      id: 'frame-10-bolted-splice-plate',
      name: 'SHS Beam with Bolted Splice Plate',
      category: 'frames',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        evalMulti(
          [
            {
              id: 'beam',
              kind: 'frame-member',
              section: { kind: 'table', table: EN_SHS_SECTIONS, size: 'SHS 60x60x4' },
              start: [-180, 0, 0],
              end: [180, 0, 0],
            },
            {
              id: 'sp',
              kind: 'frame-splice',
              target: 'beam',
              face: 'beam.top',
              center: [0, 0],
              length: 120,
              width: 44,
              thickness: 6,
              chamfer: 4,
              boltDiameter: 8.4,
              boltsPerSide: 2,
              boltRows: 2,
              seamSpan: 32,
              boltPitch: 24,
              rowGauge: 24,
              join: false,
            },
          ],
          ['beam', 'sp'],
        ),
    },
  ];

  // =========================================================================
  // Category 5: Multi-Part Parametric Assemblies (10 assemblies)
  // =========================================================================
  const buildSolvedAsm = (name, asmBuilder, interferenceOptions = undefined) => {
    const asm = asmBuilder(createAssembly(name));
    const solved = solveAssembly(asm);
    if (!solved.ok) {
      throw new Error(`Assembly "${name}" failed to solve (status=${solved.status}, residualMm=${solved.residualMm})`);
    }
    const breps = solved.resolvedBodies.map((b) => b.brep);
    return { breps, solved, interferenceOptions };
  };

  const assemblyParts = [
    {
      id: 'asm-01-bolted-flange-pair',
      name: 'Mated Bolted Flange Pair (Coincident + Concentric)',
      category: 'assemblies',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        buildSolvedAsm('BoltedFlangePair', (asm) => {
          const base = plateWithHoles(90, 90, 12, [[0, 0, 14], [-30, -30, 4.5], [30, -30, 4.5], [30, 30, 4.5], [-30, 30, 4.5]]);
          const top = plateWithHoles(80, 80, 10, [[0, 0, 14], [-30, -30, 4.5], [30, -30, 4.5], [30, 30, 4.5], [-30, 30, 4.5]]);
          return asm
            .addPart('flange_a', base, {
              fixed: true,
              anchors: [
                definePartAnchor({ name: 'mate_face', origin: [0, 0, 12], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
              ],
            })
            .addPart('flange_b', top, {
              transform: { position: [20, -15, 40] },
              anchors: [
                definePartAnchor({ name: 'mate_face', origin: [0, 0, 0], zAxis: [0, 0, -1], xAxis: [1, 0, 0] }),
              ],
            })
            .addMate({
              id: 'm1',
              kind: 'rigid',
              targetA: { part: 'flange_a', anchor: 'mate_face' },
              targetB: { part: 'flange_b', anchor: 'mate_face' },
              orientation: 'opposed',
              offsetMm: 0.2,
            });
        }),
    },
    {
      id: 'asm-02-press-fit-pin-block',
      name: 'Press-Fit Pin in Block (#29179 Interference Classification)',
      category: 'assemblies',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        buildSolvedAsm(
          'PressFitPinBlock',
          (asm) => {
            const block = plateWithHoles(50, 50, 24, [[0, 0, 5.0]]);
            const pin = cylZ(5.02, 34, 0, 0, 0);
            return asm
              .addPart('block', block, {
                fixed: true,
                anchors: [
                  definePartAnchor({ name: 'bore', origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
                ],
              })
              .addPart('pin', pin, {
                transform: { position: [12, 8, 20] },
                anchors: [
                  definePartAnchor({ name: 'axis', origin: [0, 0, 5], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
                ],
              })
              .addMate({
                id: 'press',
                kind: 'rigid',
                targetA: { part: 'block', anchor: 'bore' },
                targetB: { part: 'pin', anchor: 'axis' },
                orientation: 'aligned',
              });
          },
          { inferPressFitMaxDepthMm: 0.05 },
        ),
    },
    {
      id: 'asm-03-shaft-bearing-housing',
      name: 'Stepped Shaft in Bearing Housing (Revolute)',
      category: 'assemblies',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        buildSolvedAsm('ShaftBearingHousing', (asm) => {
          const housing = plateWithHoles(60, 60, 30, [[0, 0, 10.5]]);
          const shaft = boolOp(cylZ(10, 60, 0, 0, 0), cylZ(16, 10, 0, 0, 50), 'union');
          return asm
            .addPart('housing', housing, {
              fixed: true,
              anchors: [
                definePartAnchor({ name: 'bore', origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
              ],
            })
            .addPart('shaft', shaft, {
              transform: { position: [25, 10, 35] },
              anchors: [
                definePartAnchor({ name: 'journal', origin: [0, 0, 10], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
              ],
            })
            .addMate({
              id: 'rev',
              kind: 'revolute',
              targetA: { part: 'housing', anchor: 'bore' },
              targetB: { part: 'shaft', anchor: 'journal' },
              angleDeg: 30,
            });
        }),
    },
    {
      id: 'asm-04-linear-slide-carriage',
      name: 'Linear Guide Rail + Driven Slider Carriage',
      category: 'assemblies',
      dfmProcess: 'cnc-3axis',
      material: 'aluminum-6061',
      build: () =>
        buildSolvedAsm('LinearSlide', (asm) => {
          const rail = boxOrigin(160, 30, 14);
          const carriage = boxCenteredXY(40, 36, 18, 0);
          return asm
            .addPart('rail', rail, {
              fixed: true,
              anchors: [
                definePartAnchor({ name: 'track', origin: [20, 15, 14.2], zAxis: [1, 0, 0], xAxis: [0, 0, 1] }),
              ],
            })
            .addPart('carriage', carriage, {
              transform: { position: [80, 40, 40] },
              anchors: [
                definePartAnchor({ name: 'shoe', origin: [0, 0, 0], zAxis: [1, 0, 0], xAxis: [0, 0, 1] }),
              ],
            })
            .addMate({
              id: 'slide',
              kind: 'slider',
              targetA: { part: 'rail', anchor: 'track' },
              targetB: { part: 'carriage', anchor: 'shoe' },
              travelMm: 45,
            });
        }),
    },
    {
      id: 'asm-05-hinge-knuckle-45deg',
      name: 'Articulated 2-Leaf Hinge at 45°',
      category: 'assemblies',
      dfmProcess: 'cnc-3axis',
      material: 'stainless-304',
      build: () =>
        buildSolvedAsm('HingeKnuckle', (asm) => {
          // Real interlocking knuckle geometry: leafA has outer knuckles [0..11.5] & [28.5..40],
          // leafB has center knuckle [12..28] with 0.5mm axial clearance on both sides.
          const leafABlade = translate(boxOrigin(46, 40, 8), 6, 0, 0);
          const leafA = boolOp(
            boolOp(leafABlade, cylY(5.5, 11.5, 0, 0, 4), 'union'),
            cylY(5.5, 11.5, 0, 28.5, 4),
            'union',
          );
          const leafBBlade = translate(boxOrigin(46, 40, 8), 6, 0, 0);
          const leafB = boolOp(leafBBlade, cylY(5.5, 16, 0, 12, 4), 'union');
          return asm
            .addPart('leaf_a', leafA, {
              fixed: true,
              anchors: [
                definePartAnchor({ name: 'hinge_axis', origin: [0, 20, 4], zAxis: [0, 1, 0], xAxis: [1, 0, 0] }),
              ],
            })
            .addPart('leaf_b', leafB, {
              transform: { position: [10, 10, 30] },
              anchors: [
                definePartAnchor({ name: 'hinge_axis', origin: [0, 20, 4], zAxis: [0, 1, 0], xAxis: [-1, 0, 0] }),
              ],
            })
            .addMate({
              id: 'hinge_rev',
              kind: 'revolute',
              targetA: { part: 'leaf_a', anchor: 'hinge_axis' },
              targetB: { part: 'leaf_b', anchor: 'hinge_axis' },
              angleDeg: 45,
            });
        }),
    },
    {
      id: 'asm-06-stacked-spacer-column',
      name: '3-Part Stacked Base + Tubular Spacer + Cap',
      category: 'assemblies',
      dfmProcess: 'fdm-3dp',
      material: 'nylon-pa12',
      build: () =>
        buildSolvedAsm('StackedSpacerColumn', (asm) => {
          const base = plateWithHoles(70, 70, 10, [[0, 0, 8]]);
          const spacer = boolOp(cylZ(18, 30, 0, 0, 0), cylZ(8, 36, 0, 0, -3), 'difference');
          const cap = plateWithHoles(60, 60, 8, [[0, 0, 8]]);
          return asm
            .addPart('base', base, {
              fixed: true,
              anchors: [definePartAnchor({ name: 'top', origin: [0, 0, 10], zAxis: [0, 0, 1], xAxis: [1, 0, 0] })],
            })
            .addPart('spacer', spacer, {
              transform: { position: [15, 0, 25] },
              anchors: [
                definePartAnchor({ name: 'bot', origin: [0, 0, 0], zAxis: [0, 0, -1], xAxis: [1, 0, 0] }),
                definePartAnchor({ name: 'top', origin: [0, 0, 30], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
              ],
            })
            .addPart('cap', cap, {
              transform: { position: [-10, 15, 60] },
              anchors: [definePartAnchor({ name: 'bot', origin: [0, 0, 0], zAxis: [0, 0, -1], xAxis: [1, 0, 0] })],
            })
            .addMate({
              id: 'm_base_spacer',
              kind: 'rigid',
              targetA: { part: 'base', anchor: 'top' },
              targetB: { part: 'spacer', anchor: 'bot' },
              orientation: 'opposed',
              offsetMm: 0.1,
            })
            .addMate({
              id: 'm_spacer_cap',
              kind: 'rigid',
              targetA: { part: 'spacer', anchor: 'top' },
              targetB: { part: 'cap', anchor: 'bot' },
              orientation: 'opposed',
              offsetMm: 0.1,
            });
        }),
    },
    {
      id: 'asm-07-motor-coupling-drivetrain',
      name: '3-Part Coaxial Motor Flange + Coupling + Shaft',
      category: 'assemblies',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        buildSolvedAsm('CoaxialDrivetrain', (asm) => {
          const motorFace = plateWithHoles(76, 76, 12, [[0, 0, 12]]);
          const coupling = boolOp(cylZ(16, 32, 0, 0, 0), cylZ(6.2, 38, 0, 0, -3), 'difference');
          const outShaft = cylZ(6, 48, 0, 0, 0);
          return asm
            .addPart('motor', motorFace, {
              fixed: true,
              anchors: [definePartAnchor({ name: 'pilot', origin: [0, 0, 12], zAxis: [0, 0, 1], xAxis: [1, 0, 0] })],
            })
            .addPart('coupling', coupling, {
              transform: { position: [10, -10, 30] },
              anchors: [
                definePartAnchor({ name: 'in_end', origin: [0, 0, 0], zAxis: [0, 0, -1], xAxis: [1, 0, 0] }),
                definePartAnchor({ name: 'out_end', origin: [0, 0, 32], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
              ],
            })
            .addPart('out_shaft', outShaft, {
              transform: { position: [-10, 10, 80] },
              anchors: [definePartAnchor({ name: 'end', origin: [0, 0, 0], zAxis: [0, 0, -1], xAxis: [1, 0, 0] })],
            })
            .addMate({
              id: 'm_mc',
              kind: 'rigid',
              targetA: { part: 'motor', anchor: 'pilot' },
              targetB: { part: 'coupling', anchor: 'in_end' },
              orientation: 'opposed',
              offsetMm: 2,
            })
            .addMate({
              id: 'm_cs',
              kind: 'rigid',
              targetA: { part: 'coupling', anchor: 'out_end' },
              targetB: { part: 'out_shaft', anchor: 'end' },
              orientation: 'opposed',
              offsetMm: 0.2,
            });
        }),
    },
    {
      id: 'asm-08-enclosure-base-and-lid',
      name: 'Molded Electronics Enclosure Base + Cover Lid',
      category: 'assemblies',
      dfmProcess: 'injection-mold',
      material: 'abs',
      build: () =>
        buildSolvedAsm('EnclosureBaseLid', (asm) => {
          const base = boolOp(boxCenteredXY(100, 70, 28, 0), boxCenteredXY(88, 58, 24, 5), 'difference');
          const lid = plateWithHoles(100, 70, 5, [[-42, -27, 2.2], [42, -27, 2.2], [42, 27, 2.2], [-42, 27, 2.2]]);
          return asm
            .addPart('base', base, {
              fixed: true,
              anchors: [definePartAnchor({ name: 'rim', origin: [0, 0, 28], zAxis: [0, 0, 1], xAxis: [1, 0, 0] })],
            })
            .addPart('lid', lid, {
              transform: { position: [5, -5, 45] },
              anchors: [definePartAnchor({ name: 'seat', origin: [0, 0, 0], zAxis: [0, 0, -1], xAxis: [1, 0, 0] })],
            })
            .addMate({
              id: 'lid_seat',
              kind: 'rigid',
              targetA: { part: 'base', anchor: 'rim' },
              targetB: { part: 'lid', anchor: 'seat' },
              orientation: 'opposed',
              offsetMm: 0.2,
            });
        }),
    },
    {
      id: 'asm-09-column-on-baseplate',
      name: 'Structural Column Mounted on Bolted Baseplate',
      category: 'assemblies',
      dfmProcess: 'cnc-3axis',
      material: 'steel-1018',
      build: () =>
        buildSolvedAsm('ColumnBaseplate', (asm) => {
          const plate = plateWithHoles(140, 140, 14, [[-50, -50, 6], [50, -50, 6], [50, 50, 6], [-50, 50, 6]]);
          const col = boolOp(boxCenteredXY(60, 60, 180, 0), boxCenteredXY(50, 50, 190, -5), 'difference');
          return asm
            .addPart('plate', plate, {
              fixed: true,
              anchors: [definePartAnchor({ name: 'top', origin: [0, 0, 14], zAxis: [0, 0, 1], xAxis: [1, 0, 0] })],
            })
            .addPart('column', col, {
              transform: { position: [20, 20, 40] },
              anchors: [definePartAnchor({ name: 'foot', origin: [0, 0, 0], zAxis: [0, 0, -1], xAxis: [1, 0, 0] })],
            })
            .addMate({
              id: 'foot_mount',
              kind: 'rigid',
              targetA: { part: 'plate', anchor: 'top' },
              targetB: { part: 'column', anchor: 'foot' },
              orientation: 'opposed',
              offsetMm: 0.1,
            });
        }),
    },
    {
      id: 'asm-10-four-standoff-pcb-stack',
      name: '6-Part 4-Standoff Industrial Controller Stack',
      category: 'assemblies',
      dfmProcess: 'sla-3dp',
      material: 'polycarbonate',
      build: () =>
        buildSolvedAsm('StandoffControllerStack', (asm) => {
          const corners = [[-36, -24], [36, -24], [36, 24], [-36, 24]];
          const base = plateWithHoles(96, 72, 6, corners.map(([x, y]) => [x, y, 2.2]));
          const top = plateWithHoles(96, 72, 4, corners.map(([x, y]) => [x, y, 2.2]));
          const standoff = boolOp(cylZ(4.5, 22, 0, 0, 0), cylZ(1.8, 28, 0, 0, -3), 'difference');

          let a = asm.addPart('base_plate', base, {
            fixed: true,
            anchors: [
              ...corners.map(([x, y], idx) =>
                definePartAnchor({ name: `pad_${idx}`, origin: [x, y, 6], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
              ),
              definePartAnchor({ name: 'top_deck', origin: [0, 0, 28.4], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
            ],
          });

          corners.forEach(([x, y], idx) => {
            a = a
              .addPart(`standoff_${idx}`, standoff, {
                transform: { position: [x + 5, y + 5, 20] },
                anchors: [
                  definePartAnchor({ name: 'bot', origin: [0, 0, 0], zAxis: [0, 0, -1], xAxis: [1, 0, 0] }),
                ],
              })
              .addMate({
                id: `m_st_${idx}`,
                kind: 'rigid',
                targetA: { part: 'base_plate', anchor: `pad_${idx}` },
                targetB: { part: `standoff_${idx}`, anchor: 'bot' },
                orientation: 'opposed',
                offsetMm: 0.1,
              });
          });

          return a
            .addPart('top_plate', top, {
              transform: { position: [0, 0, 50] },
              anchors: [
                definePartAnchor({ name: 'underside', origin: [0, 0, 0], zAxis: [0, 0, -1], xAxis: [1, 0, 0] }),
              ],
            })
            .addMate({
              id: 'm_top_plate',
              kind: 'rigid',
              targetA: { part: 'base_plate', anchor: 'top_deck' },
              targetB: { part: 'top_plate', anchor: 'underside' },
              orientation: 'opposed',
            });
        }),
    },
  ];

  return [...cncParts, ...turnedParts, ...sheetParts, ...frameParts, ...assemblyParts];
}

function collectImportedStepBreps(imported) {
  const out = [];
  if (Array.isArray(imported?.definitions) && imported.rootId) {
    const byId = new Map(imported.definitions.map((d) => [d.id, d]));
    const walk = (defId) => {
      const def = byId.get(defId);
      if (!def) return;
      if (Array.isArray(def.breps)) {
        for (const b of def.breps) {
          if (b?.faces) out.push(b);
        }
      }
      if (Array.isArray(def.occurrences)) {
        for (const occ of def.occurrences) {
          walk(occ.definitionId);
        }
      }
    };
    walk(imported.rootId);
  }
  return out;
}

function runPartPipeline(spec, sdk) {
  const { cad, cadAssembly, cadProjection, cadCaeDfm } = sdk;
  const {
    brepMassProperties,
    checkBrep,
    exportStep,
    exportStepAssembly,
    importStep,
    importStepAssembly,
    STEP_IDENTITY_PLACEMENT,
  } = cad;
  const {
    checkAssemblyInterference,
    exportSolvedAssemblyStep,
    importAssemblyFromStep,
  } = cadAssembly;
  const {
    projectFourViews,
    renderDrawingSheetSvg,
    renderPdfBytes,
  } = cadProjection;
  const { analyzeDfm } = cadCaeDfm;

  const stages = {
    build: { ok: false, ms: 0, error: null },
    step: { ok: false, ms: 0, error: null, relVolErr: null },
    drawing: { ok: false, ms: 0, error: null, svgBytes: 0, pdfBytes: 0 },
    dfm: { ok: false, ms: 0, error: null, score: null, unitPrice1: null },
  };

  let built = null;
  let origVolume = 0;

  // Stage 1: Exact B-Rep build + checkBrep({ strict: true })
  const t1 = performance.now();
  try {
    built = spec.build();
    if (!built?.breps?.length) throw new Error('No B-Reps returned');
    for (let i = 0; i < built.breps.length; i++) {
      const check = checkBrep(built.breps[i], { strict: true });
      if (!check.valid) {
        throw new Error(`Body[${i}] failed strict checkBrep: ${check.issues.slice(0, 3).join('; ')}`);
      }
      const vol = brepMassProperties(built.breps[i], 1).volume;
      if (!Number.isFinite(vol) || vol <= 0) {
        throw new Error(`Body[${i}] non-positive volume: ${vol}`);
      }
      origVolume += vol;
    }
    if (built.solved) {
      const interference = checkAssemblyInterference(built.solved, built.interferenceOptions);
      if (interference.hasCollision) {
        throw new Error(
          `Unexpected assembly collision (${interference.collisionPairCount} pairs, vol=${interference.totalCollisionVolumeMm3.toFixed(3)} mm³)`,
        );
      }
    }
    stages.build.ok = true;
  } catch (err) {
    stages.build.error = err instanceof Error ? err.message : String(err);
  } finally {
    stages.build.ms = performance.now() - t1;
  }

  if (!stages.build.ok || !built) {
    return { id: spec.id, name: spec.name, category: spec.category, stages, totalMs: stages.build.ms };
  }

  // Stage 2: STEP AP242 Export -> Re-Import -> checkBrep({ strict: true }) + Volume Parity
  const t2 = performance.now();
  try {
    let reimportedBreps = [];
    if (built.solved) {
      const stepText = exportSolvedAssemblyStep(built.solved);
      if (!stepText.includes('ISO-10303-21')) throw new Error('Invalid assembly STEP header');
      const reAsm = importAssemblyFromStep(stepText);
      reimportedBreps = collectImportedStepBreps(reAsm);
      if (reimportedBreps.length !== built.breps.length) {
        throw new Error(`Assembly STEP count mismatch: expected ${built.breps.length}, got ${reimportedBreps.length}`);
      }
    } else if (built.breps.length > 1) {
      const definitions = [
        ...built.breps.map((brep, idx) => ({
          id: `member_${idx}`,
          name: `${spec.id}_member_${idx}`,
          breps: [brep],
          occurrences: [],
        })),
        {
          id: 'root',
          name: spec.id,
          breps: [],
          occurrences: built.breps.map((_, idx) => ({
            id: `occ_${idx}`,
            name: `inst_${idx}`,
            definitionId: `member_${idx}`,
            placement: STEP_IDENTITY_PLACEMENT,
          })),
        },
      ];
      const stepText = exportStepAssembly({ definitions, rootId: 'root' });
      if (!stepText.includes('ISO-10303-21')) throw new Error('Invalid multi-body STEP header');
      const reAsm = importStepAssembly(stepText);
      reimportedBreps = collectImportedStepBreps(reAsm);
      if (reimportedBreps.length !== built.breps.length) {
        throw new Error(`Multi-body STEP count mismatch: expected ${built.breps.length}, got ${reimportedBreps.length}`);
      }
    } else {
      const stepText = exportStep(built.breps[0]);
      if (!stepText.includes('ISO-10303-21')) throw new Error('Invalid STEP header');
      const reBrep = importStep(stepText);
      if (!reBrep?.faces) throw new Error('importStep returned no brep');
      reimportedBreps = [reBrep];
    }

    let reVol = 0;
    for (let i = 0; i < reimportedBreps.length; i++) {
      const check = checkBrep(reimportedBreps[i], { strict: true });
      if (!check.valid) {
        throw new Error(`Re-imported Body[${i}] failed strict checkBrep: ${check.issues.slice(0, 3).join('; ')}`);
      }
      const v = brepMassProperties(reimportedBreps[i], 1).volume;
      if (!Number.isFinite(v) || v <= 0) throw new Error(`Re-imported Body[${i}] invalid volume: ${v}`);
      reVol += v;
    }
    const relVolErr = Math.abs(reVol - origVolume) / origVolume;
    stages.step.relVolErr = relVolErr;
    if (relVolErr > VOLUME_PARITY_TOL) {
      throw new Error(
        `STEP volume parity drift ${(relVolErr * 100).toFixed(3)}% exceeds ${(VOLUME_PARITY_TOL * 100).toFixed(1)}% (orig=${origVolume.toFixed(1)}, re=${reVol.toFixed(1)})`,
      );
    }
    stages.step.ok = true;
  } catch (err) {
    stages.step.error = err instanceof Error ? err.message : String(err);
  } finally {
    stages.step.ms = performance.now() - t2;
  }

  // Stage 3: 2D Production Drawing (@barocss/cad-projection SVG + Vector PDF)
  const t3 = performance.now();
  try {
    const doc = projectFourViews(built.breps);
    const svg = renderDrawingSheetSvg(doc, { sheet: 'A3', title: spec.name });
    if (typeof svg !== 'string' || !svg.includes('<svg') || !svg.includes('</svg>')) {
      throw new Error('renderDrawingSheetSvg did not produce a valid SVG document');
    }
    if (!/<(path|line|circle|polyline|ellipse)\b/.test(svg)) {
      throw new Error('renderDrawingSheetSvg rendered zero vector primitives');
    }
    const pdfBytes = renderPdfBytes(doc, { sheet: 'A3', hiddenLines: true, frameCells: true });
    if (!(pdfBytes instanceof Uint8Array) || pdfBytes.length < 500) {
      throw new Error(`renderPdfBytes returned invalid payload (${pdfBytes?.length ?? 0} bytes)`);
    }
    const header = Buffer.from(pdfBytes.subarray(0, 7)).toString('ascii');
    if (!header.startsWith('%PDF-1.')) {
      throw new Error(`Invalid PDF header "${header}"`);
    }
    stages.drawing.svgBytes = Buffer.byteLength(svg, 'utf8');
    stages.drawing.pdfBytes = pdfBytes.length;
    stages.drawing.ok = true;
  } catch (err) {
    stages.drawing.error = err instanceof Error ? err.message : String(err);
  } finally {
    stages.drawing.ms = performance.now() - t3;
  }

  // Stage 4: 6-Process Manufacturing DFM & Quote (@barocss/cad-cae/dfm)
  const t4 = performance.now();
  try {
    const primaryBrep = built.breps[0];
    const report = analyzeDfm(primaryBrep, {
      process: spec.dfmProcess,
      material: spec.material,
    });
    const score = report?.manufacturabilityScore;
    if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100) {
      throw new Error(`Invalid DFM score: ${score}`);
    }
    if (!Array.isArray(report?.quote?.tiers) || report.quote.tiers.length < 3) {
      throw new Error(`Expected >= 3 quote tiers (1/10/100), got ${report?.quote?.tiers?.length ?? 0}`);
    }
    const unit1 = report.quote.tiers[0]?.unitPriceUsd;
    if (!Number.isFinite(unit1) || unit1 <= 0) {
      throw new Error(`Invalid unitPriceUsd for qty=1: ${unit1}`);
    }
    if (!Number.isFinite(report?.metrics?.partVolumeMm3) || report.metrics.partVolumeMm3 <= 0) {
      throw new Error(`Invalid DFM metrics.partVolumeMm3: ${report?.metrics?.partVolumeMm3}`);
    }
    stages.dfm.score = score;
    stages.dfm.unitPrice1 = round1(unit1);
    stages.dfm.ok = true;
  } catch (err) {
    stages.dfm.error = err instanceof Error ? err.message : String(err);
  } finally {
    stages.dfm.ms = performance.now() - t4;
  }

  const totalMs = stages.build.ms + stages.step.ms + stages.drawing.ms + stages.dfm.ms;
  return { id: spec.id, name: spec.name, category: spec.category, bodyCount: built.breps.length, stages, totalMs };
}

const EXTERNAL_DIALECTS_DIR = resolve(HERE, '../test/fixtures/external-dialects');

const EXTERNAL_DIALECT_SPECS = Object.freeze([
  Object.freeze({
    id: 'ext-01-solidworks-inch',
    file: '01-solidworks-ap214-imperial-inch-block.stp',
    format: 'STEP AP214',
    dialect: 'SolidWorks Imperial INCH + DEGREE header',
    kind: 'step-inch',
    expectedVolumeMm3: 2.0 * 1.0 * 0.5 * 25.4 ** 3,
  }),
  Object.freeze({
    id: 'ext-02-parasolid-compound-nurbs',
    file: '02-parasolid-compound-rational-bspline-prism.stp',
    format: 'STEP AP214',
    dialect: 'Parasolid compound RATIONAL_B_SPLINE_SURFACE',
    kind: 'step-compound-nurbs',
    expectedVolumeMm3: 40 * 30 * 20,
  }),
  Object.freeze({
    id: 'ext-03-onshape-mapped-subasm',
    file: '03-onshape-ap242-mapped-subassembly.stp',
    format: 'STEP AP242',
    dialect: 'Onshape MAPPED_ITEM + REPRESENTATION_MAP subassembly',
    kind: 'step-mapped-assembly',
    minBodies: 2,
  }),
  Object.freeze({
    id: 'ext-04-mcmaster-open-sheet',
    file: '04-mcmaster-open-sheet-gbsr.stp',
    format: 'STEP AP214',
    dialect: 'McMaster open GBSR SHELL_BASED_SURFACE_MODEL',
    kind: 'step-open-sheet',
    expectedFaces: 1,
  }),
  Object.freeze({
    id: 'ext-05-solidworks-nauo-fallback',
    file: '05-solidworks-nauo-serial-fallback.stp',
    format: 'STEP AP214',
    dialect: 'SolidWorks NAUO numeric serial fallback (#30948)',
    kind: 'step-nauo-fallback',
    expectedName: 'Motor_Mounting_Bracket',
  }),
  Object.freeze({
    id: 'ext-06-fusion360-far-origin-bore',
    file: '06-fusion360-far-origin-revolved-bore.stp',
    format: 'STEP AP214',
    dialect: 'Fusion 360 far-origin revolved bore (#30052)',
    kind: 'step-solid',
    expectedVolumeMm3: Math.PI * (20 * 20 - 8 * 8) * 25,
  }),
  Object.freeze({
    id: 'ext-07-freecad-occt-cylinder',
    file: '07-freecad-occt-ap214-cylinder.stp',
    format: 'STEP AP214',
    dialect: 'FreeCAD / OCCT analytic CYLINDRICAL_SURFACE + SEAM_CURVE',
    kind: 'step-solid',
    expectedVolumeMm3: Math.PI * 15 * 15 * 40,
  }),
  Object.freeze({
    id: 'ext-08-siemens-nx-ap242-pmi',
    file: '08-siemens-nx-ap242-semantic-pmi.stp',
    format: 'STEP AP242',
    dialect: 'Siemens NX AP242 flatness + semantic GD&T PMI',
    kind: 'step-ap242-pmi',
    expectedVolumeMm3: 60 * 40 * 15,
  }),
  Object.freeze({
    id: 'ext-09-catia-comments-nbsp',
    file: '09-catia-v5-comments-nbsp-multiline.stp',
    format: 'STEP AP203',
    dialect: 'CATIA V5 block comments + NBSP + multiline wrap',
    kind: 'step-solid',
    expectedVolumeMm3: 50 * 30 * 20,
  }),
  Object.freeze({
    id: 'ext-10-kicad-pcb-standoff',
    file: '10-kicad-ap214-pcb-board-standoff.stp',
    format: 'STEP AP214',
    dialect: 'KiCad multi-solid PCB + cylindrical standoff',
    kind: 'step-multi-solid',
    minBodies: 2,
    expectedVolumeMm3: 60 * 40 * 1.6 + Math.PI * 3 * 3 * 10,
  }),
  Object.freeze({
    id: 'ext-11-autocad-lwpolyline-bulges',
    file: '11-autocad-lwpolyline-bulges.dxf',
    format: 'DXF R2010',
    dialect: 'AutoCAD closed LWPOLYLINE with group-42 bulges',
    kind: 'dxf-bulge',
  }),
  Object.freeze({
    id: 'ext-12-librecad-ellipse-arcs',
    file: '12-librecad-ellipse-and-arcs.dxf',
    format: 'DXF R2010',
    dialect: 'LibreCAD full/partial ELLIPSE + CIRCLE + ARC',
    kind: 'dxf-ellipse',
  }),
  Object.freeze({
    id: 'ext-13-autocad-cubic-spline',
    file: '13-autocad-cubic-spline-contour.dxf',
    format: 'DXF R2010',
    dialect: 'AutoCAD / Fusion degree-3 clamped SPLINE',
    kind: 'dxf-spline',
  }),
  Object.freeze({
    id: 'ext-14-draftsight-nested-insert',
    file: '14-draftsight-nested-block-insert-xform.dxf',
    format: 'DXF R2010',
    dialect: 'DraftSight nested BLOCK/INSERT rotation + scale + offset',
    kind: 'dxf-nested-insert',
  }),
  Object.freeze({
    id: 'ext-15-catia-iges53-trimmed-144',
    file: '15-catia-iges53-trimmed-surface-144.igs',
    format: 'IGES 5.3',
    dialect: 'CATIA IGES 5.3 Type 144/142 trimmed surface + hole',
    kind: 'iges-trimmed-144',
  }),
]);

function runSingleExternalDialect(spec, sdk) {
  const { cad } = sdk;
  const {
    BarocssError,
    brepMassProperties,
    checkBrep,
    dxfToSketchCurves,
    importGeneralIGES,
    importIGES,
    importStepAssembly,
    importStepWithReport,
    inspectStepNamedCoordinateSystems,
    kernelDiagnosticOf,
    parseDxf,
  } = cad;

  const t0 = performance.now();
  const fullPath = join(EXTERNAL_DIALECTS_DIR, spec.file);
  const content = readFileSync(fullPath, 'utf8');
  let detail = '';

  try {
    if (spec.kind === 'step-inch') {
      const { brep } = importStepWithReport(content, { id: spec.id });
      const check = checkBrep(brep, { strict: true });
      if (!check.valid) throw new Error(`checkBrep strict failed: ${JSON.stringify(check.issues ?? [])}`);
      const ucs = inspectStepNamedCoordinateSystems(content);
      if (Math.abs(ucs.unitScaleToMM - 25.4) > 1e-6) {
        throw new Error(`Expected unitScaleToMM=25.4, got ${ucs.unitScaleToMM}`);
      }
      const volMm3 = brepMassProperties(brep, 1).volume * ucs.unitScaleToMM ** 3;
      const relErr = Math.abs(volMm3 - spec.expectedVolumeMm3) / spec.expectedVolumeMm3;
      if (relErr > 0.005) throw new Error(`Imperial volume drift ${(relErr * 100).toFixed(3)}% (got ${volMm3.toFixed(2)})`);
      detail = `faces=${brep.faces.length}, unitScale=${ucs.unitScaleToMM}mm/in, vol=${volMm3.toFixed(1)}mm3`;
    } else if (spec.kind === 'step-compound-nurbs') {
      if (!content.includes('RATIONAL_B_SPLINE_SURFACE') || !content.includes('BOUNDED_SURFACE()')) {
        throw new Error('Fixture missing Parasolid compound RATIONAL_B_SPLINE_SURFACE');
      }
      const { brep } = importStepWithReport(content, { id: spec.id });
      const check = checkBrep(brep, { strict: true });
      if (!check.valid) throw new Error(`checkBrep strict failed: ${JSON.stringify(check.issues ?? [])}`);
      const vol = brepMassProperties(brep, 1).volume;
      const relErr = Math.abs(vol - spec.expectedVolumeMm3) / spec.expectedVolumeMm3;
      if (relErr > 0.005) throw new Error(`Compound NURBS volume drift ${(relErr * 100).toFixed(3)}% (got ${vol.toFixed(2)})`);
      detail = `faces=${brep.faces.length}, vol=${vol.toFixed(1)}mm3`;
    } else if (spec.kind === 'step-mapped-assembly') {
      if (!content.includes('MAPPED_ITEM') || !content.includes('REPRESENTATION_MAP')) {
        throw new Error('Fixture missing MAPPED_ITEM / REPRESENTATION_MAP');
      }
      const asm = importStepAssembly(content);
      const allOccs = asm.definitions.flatMap((d) => d.occurrences);
      if (allOccs.length < spec.minBodies) {
        throw new Error(`Expected >= ${spec.minBodies} assembly occurrences, got ${allOccs.length}`);
      }
      const { brep } = importStepWithReport(content, { id: spec.id });
      const check = checkBrep(brep, { strict: true });
      if (!check.valid) throw new Error(`checkBrep strict failed: ${JSON.stringify(check.issues ?? [])}`);
      if (brep.bodies.length < spec.minBodies) {
        throw new Error(`Expected >= ${spec.minBodies} bodies, got ${brep.bodies.length}`);
      }
      detail = `occurrences=${allOccs.length}, bodies=${brep.bodies.length}, faces=${brep.faces.length}`;
    } else if (spec.kind === 'step-open-sheet') {
      if (!content.includes('GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION') || !content.includes('OPEN_SHELL')) {
        throw new Error('Fixture missing GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION / OPEN_SHELL');
      }
      const { brep } = importStepWithReport(content, { id: spec.id });
      if (brep.faces.length !== spec.expectedFaces) {
        throw new Error(`Expected ${spec.expectedFaces} open sheet face, got ${brep.faces.length}`);
      }
      if (!brep.shells.length || brep.shells[0].closed !== false) {
        throw new Error('Expected open shell (closed=false)');
      }
      detail = `openShells=${brep.shells.length}, faces=${brep.faces.length}`;
    } else if (spec.kind === 'step-nauo-fallback') {
      const asm = importStepAssembly(content);
      const names = asm.definitions.flatMap((d) => d.occurrences).map((o) => o.name);
      if (!names.includes(spec.expectedName)) {
        throw new Error(`Expected NAUO fallback name "${spec.expectedName}", got [${names.join(', ')}]`);
      }
      const { brep } = importStepWithReport(content, { id: spec.id });
      const check = checkBrep(brep, { strict: true });
      if (!check.valid) throw new Error(`checkBrep strict failed: ${JSON.stringify(check.issues ?? [])}`);
      detail = `resolvedNames=[${names.join(', ')}], faces=${brep.faces.length}`;
    } else if (spec.kind === 'step-solid' || spec.kind === 'step-multi-solid') {
      const { brep } = importStepWithReport(content, { id: spec.id });
      const check = checkBrep(brep, { strict: true });
      if (!check.valid) throw new Error(`checkBrep strict failed: ${JSON.stringify(check.issues ?? [])}`);
      if (spec.minBodies && brep.bodies.length < spec.minBodies) {
        throw new Error(`Expected >= ${spec.minBodies} bodies, got ${brep.bodies.length}`);
      }
      const vol = brepMassProperties(brep, 1).volume;
      const relErr = Math.abs(vol - spec.expectedVolumeMm3) / spec.expectedVolumeMm3;
      if (relErr > 0.005) throw new Error(`Volume drift ${(relErr * 100).toFixed(3)}% (got ${vol.toFixed(2)}, expected ${spec.expectedVolumeMm3.toFixed(2)})`);
      detail = `bodies=${brep.bodies.length}, faces=${brep.faces.length}, vol=${vol.toFixed(1)}mm3`;
    } else if (spec.kind === 'step-ap242-pmi') {
      const res = importStepWithReport(content, { id: spec.id });
      const check = checkBrep(res.brep, { strict: true });
      if (!check.valid) throw new Error(`checkBrep strict failed: ${JSON.stringify(check.issues ?? [])}`);
      if (!res.pmiReport.isAp242) throw new Error('Expected AP242 schema detection');
      if (res.flatnessPmi.length < 1) throw new Error('Expected >= 1 FLATNESS_TOLERANCE PMI record');
      if (res.semanticPmi.datums.length < 1 || res.semanticPmi.tolerances.length < 1) {
        throw new Error(`Expected semantic PMI datums & tolerances, got datums=${res.semanticPmi.datums.length}, tol=${res.semanticPmi.tolerances.length}`);
      }
      detail = `faces=${res.brep.faces.length}, flatness=${res.flatnessPmi.length}, datums=${res.semanticPmi.datums.length}, gdt=${res.semanticPmi.tolerances.length}`;
    } else if (spec.kind === 'dxf-bulge') {
      const parsed = parseDxf(content);
      const sketch = dxfToSketchCurves(parsed);
      const allSegs = sketch.loops.flatMap((l) => l.segments);
      const arcCount = allSegs.filter((s) => s.kind === 'arc').length;
      const lineCount = allSegs.filter((s) => s.kind === 'line').length;
      if (sketch.loops.length < 1 || arcCount < 2 || lineCount < 2) {
        throw new Error(`Expected closed stadium loop with >=2 arcs & >=2 lines, got loops=${sketch.loops.length}, arcs=${arcCount}, lines=${lineCount}`);
      }
      detail = `entities=${parsed.document.entities.length}, loops=${sketch.loops.length}, arcs=${arcCount}, lines=${lineCount}`;
    } else if (spec.kind === 'dxf-ellipse') {
      const parsed = parseDxf(content);
      const sketch = dxfToSketchCurves(parsed);
      const kinds = new Set(parsed.document.entities.map((e) => e.type.toUpperCase()));
      if (!kinds.has('ELLIPSE') || !kinds.has('CIRCLE') || !kinds.has('ARC')) {
        throw new Error(`Missing expected entity types, got [${Array.from(kinds).join(', ')}]`);
      }
      if (sketch.curves.length < 4) {
        throw new Error(`Expected >= 4 sketch curves, got ${sketch.curves.length}`);
      }
      detail = `entities=${parsed.document.entities.length}, curves=${sketch.curves.length}, types=${Array.from(kinds).join('+')}`;
    } else if (spec.kind === 'dxf-spline') {
      const parsed = parseDxf(content);
      const sketch = dxfToSketchCurves(parsed);
      const hasSpline = parsed.document.entities.some((e) => e.type.toUpperCase() === 'SPLINE');
      if (!hasSpline || sketch.curves.length < 1) {
        throw new Error(`Expected parsed SPLINE sketch curve, got entities=${parsed.document.entities.length}, curves=${sketch.curves.length}`);
      }
      const b = sketch.openPaths[0]?.bounds ?? sketch.loops[0]?.bounds;
      if (!b || !Number.isFinite(b.max[0] - b.min[0]) || b.max[0] - b.min[0] < 20) {
        throw new Error(`Unexpected spline bounds: ${JSON.stringify(b)}`);
      }
      detail = `entities=${parsed.document.entities.length}, curves=${sketch.curves.length}, spanX=${(b.max[0] - b.min[0]).toFixed(1)}`;
    } else if (spec.kind === 'dxf-nested-insert') {
      const parsed = parseDxf(content);
      const sketch = dxfToSketchCurves(parsed);
      const b = sketch.loops[0]?.bounds ?? sketch.profiles[0]?.bounds;
      if (!b || Math.abs(b.min[0] - 10) > 1e-3 || Math.abs(b.max[0] - 50) > 1e-3 || Math.abs(b.min[1] - 20) > 1e-3 || Math.abs(b.max[1] - 80) > 1e-3) {
        throw new Error(`Nested INSERT transform bounds mismatch: got ${JSON.stringify(b)}`);
      }
      detail = `entities=${parsed.document.entities.length}, loops=${sketch.loops.length}, bounds=[${b.min[0].toFixed(0)}..${b.max[0].toFixed(0)}, ${b.min[1].toFixed(0)}..${b.max[1].toFixed(0)}]`;
    } else if (spec.kind === 'iges-trimmed-144') {
      // 1. General IGES 5.3 importer handles Type 144/142 trimmed surfaces cleanly
      const gen = importGeneralIGES(content, { idPrefix: 'ext15' });
      if (gen.trimmedFaces.length !== 1 || !gen.trimmedFaces[0].outerLoop || gen.trimmedFaces[0].innerLoops.length !== 1) {
        throw new Error(`Expected 1 trimmed face with outer + 1 inner hole loop, got faces=${gen.trimmedFaces.length}`);
      }
      // 2. Strict native 126/128 importer either imports cleanly (once Type 144/142 native support lands)
      //    or rejects with structured IGES_TRIMMED_SURFACE_UNSUPPORTED KernelDiagnostic + STEP recoveryHint
      let caught = null;
      let nativeImported = false;
      try {
        const strictRes = importIGES(content, {
          sourceId: 'ext15',
          modelName: 'ext15',
          idPrefix: 'ext15',
          maximumEntities: 16,
          maximumRecords: 8192,
        });
        nativeImported = Boolean(strictRes?.model?.objects?.length);
      } catch (err) {
        caught = err;
      }
      if (nativeImported) {
        detail = `generalTrimmedFaces=${gen.trimmedFaces.length} (holes=1), strictNative=imported`;
      } else {
        if (!(caught instanceof BarocssError)) {
          throw new Error(`Expected strict importIGES to throw BarocssError, got ${String(caught)}`);
        }
        const diag = kernelDiagnosticOf(caught);
        if (!diag || diag.diagnosticCode !== 'IGES_TRIMMED_SURFACE_UNSUPPORTED' || !diag.recoveryHint?.includes('STEP AP214/AP242')) {
          throw new Error(`Expected IGES_TRIMMED_SURFACE_UNSUPPORTED diagnostic with STEP hint, got ${JSON.stringify(diag)}`);
        }
        detail = `generalTrimmedFaces=${gen.trimmedFaces.length} (holes=1), strictDiag=${diag.diagnosticCode}`;
      }
    } else {
      throw new Error(`Unknown external dialect kind: ${spec.kind}`);
    }

    return {
      id: spec.id,
      file: spec.file,
      format: spec.format,
      dialect: spec.dialect,
      ok: true,
      ms: round1(performance.now() - t0),
      detail,
    };
  } catch (err) {
    return {
      id: spec.id,
      file: spec.file,
      format: spec.format,
      dialect: spec.dialect,
      ok: false,
      ms: round1(performance.now() - t0),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function runExternalDialectAudit(sdk, args) {
  const specs = args.partId
    ? EXTERNAL_DIALECT_SPECS.filter((s) => s.id === args.partId)
    : EXTERNAL_DIALECT_SPECS;
  const tAll = performance.now();
  const results = specs.map((spec) => runSingleExternalDialect(spec, sdk));
  const wallMs = round1(performance.now() - tAll);
  const passed = results.filter((r) => r.ok).length;
  const total = results.length;
  const failures = results.filter((r) => !r.ok);

  const summary = {
    mode: 'external-dialects',
    totalFixtures: total,
    passed,
    wallMs,
    score: `${passed}/${total}`,
    results,
    failures,
  };

  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`\nBaroCSS CAD External Foreign-CAD Dialect Corpus (${passed}/${total} PASS, wall=${wallMs}ms)`);
    for (const r of results) {
      const badge = r.ok ? 'PASS' : 'FAIL';
      const info = r.ok ? r.detail : r.error;
      console.log(`  [${badge}] ${r.id.padEnd(33)} (${r.format.padEnd(10)}) ${String(r.ms).padStart(5)}ms  ${info}`);
    }
  }

  if (passed !== total) {
    process.exitCode = 1;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { sdk, cleanup } = await loadWorkspaceSdk();
  try {
    if (args.external) {
      runExternalDialectAudit(sdk, args);
      return;
    }
    sdk.cadFrames.registerCadFramesOperations();
    sdk.cadSheet.registerCadSheetOperations();
    sdk.cadParts.registerCadPartsOperations();

    let specs = buildCorpusSpecs(sdk);
    if (args.category) specs = specs.filter((s) => s.category === args.category);
    if (args.partId) specs = specs.filter((s) => s.id === args.partId);

    const tAll = performance.now();
    const results = specs.map((spec) => runPartPipeline(spec, sdk));
    const wallMs = performance.now() - tAll;

    const total = results.length;
    const passedBuild = results.filter((r) => r.stages.build.ok).length;
    const passedStep = results.filter((r) => r.stages.step.ok).length;
    const passedDrawing = results.filter((r) => r.stages.drawing.ok).length;
    const passedDfm = results.filter((r) => r.stages.dfm.ok).length;
    const passedAll4 = results.filter(
      (r) => r.stages.build.ok && r.stages.step.ok && r.stages.drawing.ok && r.stages.dfm.ok,
    ).length;

    const stageLatency = {
      build: { p50Ms: round1(percentile(results.map((r) => r.stages.build.ms), 50)), p95Ms: round1(percentile(results.map((r) => r.stages.build.ms), 95)) },
      step: { p50Ms: round1(percentile(results.map((r) => r.stages.step.ms), 50)), p95Ms: round1(percentile(results.map((r) => r.stages.step.ms), 95)) },
      drawing: { p50Ms: round1(percentile(results.map((r) => r.stages.drawing.ms), 50)), p95Ms: round1(percentile(results.map((r) => r.stages.drawing.ms), 95)) },
      dfm: { p50Ms: round1(percentile(results.map((r) => r.stages.dfm.ms), 50)), p95Ms: round1(percentile(results.map((r) => r.stages.dfm.ms), 95)) },
      totalPerPart: { p50Ms: round1(percentile(results.map((r) => r.totalMs), 50)), p95Ms: round1(percentile(results.map((r) => r.totalMs), 95)) },
    };

    const maxRelVolErr = Math.max(
      0,
      ...results.map((r) => (typeof r.stages.step.relVolErr === 'number' ? r.stages.step.relVolErr : 0)),
    );

    const categories = ['cnc', 'turned', 'sheet', 'frames', 'assemblies'].map((cat) => {
      const sub = results.filter((r) => r.category === cat);
      return {
        category: cat,
        count: sub.length,
        build: sub.filter((r) => r.stages.build.ok).length,
        step: sub.filter((r) => r.stages.step.ok).length,
        drawing: sub.filter((r) => r.stages.drawing.ok).length,
        dfm: sub.filter((r) => r.stages.dfm.ok).length,
        all4: sub.filter((r) => r.stages.build.ok && r.stages.step.ok && r.stages.drawing.ok && r.stages.dfm.ok).length,
      };
    }).filter((c) => c.count > 0);

    const failures = [];
    for (const r of results) {
      for (const stage of ['build', 'step', 'drawing', 'dfm']) {
        if (!r.stages[stage].ok && (stage === 'build' || r.stages.build.ok)) {
          failures.push({ id: r.id, category: r.category, stage, error: r.stages[stage].error });
        }
      }
    }

    const summary = {
      totalParts: total,
      wallMs: round1(wallMs),
      scores: {
        build: `${passedBuild}/${total}`,
        stepRoundTrip: `${passedStep}/${total}`,
        drawingSvgPdf: `${passedDrawing}/${total}`,
        dfmQuote: `${passedDfm}/${total}`,
        all4Stages: `${passedAll4}/${total}`,
      },
      maxStepRelVolErrPct: Number((maxRelVolErr * 100).toFixed(4)),
      latency: stageLatency,
      categories,
      failures,
    };

    if (args.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(`\nBaroCSS CAD Industrial Corpus Gate (${total} parts, wall=${round1(wallMs)}ms)`);
      console.log(`  Stage 1 (Exact B-Rep + strict check) : ${passedBuild}/${total} (p50=${stageLatency.build.p50Ms}ms, p95=${stageLatency.build.p95Ms}ms)`);
      console.log(`  Stage 2 (STEP AP242 round-trip + vol): ${passedStep}/${total} (p50=${stageLatency.step.p50Ms}ms, p95=${stageLatency.step.p95Ms}ms, maxVolErr=${(maxRelVolErr * 100).toFixed(4)}%)`);
      console.log(`  Stage 3 (2D Drawing SVG + Vector PDF): ${passedDrawing}/${total} (p50=${stageLatency.drawing.p50Ms}ms, p95=${stageLatency.drawing.p95Ms}ms)`);
      console.log(`  Stage 4 (6-Process DFM & Quote)      : ${passedDfm}/${total} (p50=${stageLatency.dfm.p50Ms}ms, p95=${stageLatency.dfm.p95Ms}ms)`);
      console.log(`  End-to-End 4/4 Pass                  : ${passedAll4}/${total} (per-part p50=${stageLatency.totalPerPart.p50Ms}ms, p95=${stageLatency.totalPerPart.p95Ms}ms)`);
      console.log('\nBy Category:');
      for (const c of categories) {
        console.log(`  ${c.category.padEnd(11)} build=${c.build}/${c.count}  step=${c.step}/${c.count}  drawing=${c.drawing}/${c.count}  dfm=${c.dfm}/${c.count}  all4=${c.all4}/${c.count}`);
      }
      if (failures.length > 0) {
        console.log(`\nFailures (${failures.length}):`);
        for (const f of failures) {
          console.log(`  [${f.category}] ${f.id} (${f.stage}): ${f.error}`);
        }
      }
    }

    if (passedAll4 !== total) {
      process.exitCode = 1;
    }
  } finally {
    cleanup();
  }
}

await main();
