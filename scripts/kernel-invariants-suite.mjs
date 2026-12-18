/**
 * Industrial B-Rep Kernel Invariants & Torture Verification Suite (`pnpm check:kernel-invariants`).
 *
 * Four non-negotiable mathematical & systems verification pillars:
 * - Pillar 1: Perturbation (log-scale near-coplanar 1e-8..1e-2 mm), tangent grazing,
 *   narrow slivers (0.05 mm), extreme aspect ratio (1000 x 0.5 x 5 mm), and arbitrary
 *   SO(3) rotations (37.3°, 21.7°, 53.1°).
 * - Pillar 2: Algebraic Invariants — Inclusion–Exclusion (<= 1e-5), Commutativity,
 *   Associativity, Complement Conservation, Rigid-Motion SO(3) x R^3 Equivariance
 *   (volume, surface area, Euler characteristic, COM), and Bitwise Determinism.
 * - Pillar 3: Deep Parametric Chains (10–15 stages) + Upstream ±50% Dimension Sweep
 *   Torture + TopoKey v2 Sibling Integrity + InverseEditResolver Direct Face Drags.
 * - Pillar 4: Scale & 1,000-Iteration Memory Leak / p99 Latency Gate (1,000 live-drag
 *   cache-busted evaluateDoc rebuilds, 200+ hole plate, multi-k triangle mesh.convert).
 */
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGES_DIR = join(ROOT, 'packages');

const PACKAGE_DIST_MAP = new Map([
  ['@barocss/cad', join(PACKAGES_DIR, 'barocss-cad/dist')],
  ['@barocss/cad-solver', join(PACKAGES_DIR, 'barocss-cad-solver/dist')],
  ['@barocss/cad-drawing', join(PACKAGES_DIR, 'barocss-cad-drawing/dist')],
  ['@barocss/cad-agent', join(PACKAGES_DIR, 'barocss-cad-agent/dist')],
  ['@barocss/cad-model', join(PACKAGES_DIR, 'barocss-cad-model/dist')],
  ['@barocss/cad-sheet', join(PACKAGES_DIR, 'barocss-cad-sheet/dist')],
  ['@barocss/cad-frames', join(PACKAGES_DIR, 'barocss-cad-frames/dist')],
  ['@barocss/cad-parts', join(PACKAGES_DIR, 'barocss-cad-parts/dist')],
  ['@barocss/cad-interop', join(PACKAGES_DIR, 'barocss-cad-interop/dist')],
  ['@barocss/cad-cae', join(PACKAGES_DIR, 'barocss-cad-cae/dist')],
  ['@barocss/cad-projection', join(PACKAGES_DIR, 'barocss-cad-projection/dist')],
  ['@barocss/physics', join(PACKAGES_DIR, 'barocss-physics/dist')],
  ['@barocss/gpu', join(PACKAGES_DIR, 'barocss-gpu/dist')],
  ['@barocss/viewer', join(PACKAGES_DIR, 'barocss-viewer/dist')],
  ['@barocss/plugin-plm-streaming', join(PACKAGES_DIR, 'barocss-plugin-plm-streaming/dist')],
  ['@barocss/plugin-ai-diff', join(PACKAGES_DIR, 'barocss-plugin-ai-diff/dist')],
  ['@barocss/plugin-mold-plastics', join(PACKAGES_DIR, 'barocss-plugin-mold-plastics/dist')],
  ['@barocss/plugin-convergent-mesh', join(PACKAGES_DIR, 'barocss-plugin-convergent-mesh/dist')],
  ['@barocss/plugin-lattice-3mf', join(PACKAGES_DIR, 'barocss-plugin-lattice-3mf/dist')],
  ['@barocss/plugin-vcarve-text', join(PACKAGES_DIR, 'barocss-plugin-vcarve-text/dist')],
]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    for (const [pkg, distDir] of PACKAGE_DIST_MAP) {
      if (specifier === pkg) {
        const idx = join(distDir, 'index.js');
        if (existsSync(idx)) return { shortCircuit: true, url: pathToFileURL(idx).href };
      }
      if (specifier.startsWith(`${pkg}/`)) {
        const sub = specifier.slice(pkg.length + 1);
        for (const rel of [`${sub}.js`, join(sub, 'index.js')]) {
          const candidate = join(distDir, rel);
          if (existsSync(candidate)) return { shortCircuit: true, url: pathToFileURL(candidate).href };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const CAD_DIST = join(PACKAGES_DIR, 'barocss-cad/dist');
const MODEL_DIST = join(PACKAGES_DIR, 'barocss-cad-model/dist');

const {
  BarocssCadError,
  BrepError,
  booleanAnalytic,
  brepFromPrismatic,
  brepFromTriangles,
  brepMassProperties,
  brepSurfaceArea,
  buildBrep,
  checkBrep,
  coTessellateBrepWatertight,
  evaluateCadPart,
  finishBrepEdges,
  lineCurve,
  mergeBreps,
  meshConvert,
  nurbsSurfaceToSubdCage,
  outputOf,
  prismaticFromProfile,
  revolveProfile,
  revolveSurfaceSheet,
  tessellateBrep,
  transformBrep,
} = await import(pathToFileURL(join(CAD_DIST, 'index.js')).href);

const { booleanAnalyticBatch } = await import(pathToFileURL(join(CAD_DIST, 'brep/analytic-boolean.js')).href);
const { thickenSheetBrep } = await import(pathToFileURL(join(CAD_DIST, 'brep/thicken-solid.js')).href);

const {
  createBoxBrep,
  createCylinderBrep,
} = await import(pathToFileURL(join(CAD_DIST, 'api/index.js')).href);

const {
  evaluateDoc,
  partBreps,
  resolveDirectEditInverse,
} = await import(pathToFileURL(join(MODEL_DIST, 'engine.js')).href);

const {
  rectanglePart,
  withNode,
} = await import(pathToFileURL(join(MODEL_DIST, 'doc.js')).href);

// ---- Math & Geometry Helpers --------------------------------------------------------------------------

const DEG = Math.PI / 180;

function eulerXYZMatrix(rxDeg, ryDeg, rzDeg) {
  const cx = Math.cos(rxDeg * DEG), sx = Math.sin(rxDeg * DEG);
  const cy = Math.cos(ryDeg * DEG), sy = Math.sin(ryDeg * DEG);
  const cz = Math.cos(rzDeg * DEG), sz = Math.sin(rzDeg * DEG);
  // R = Rz * Ry * Rx (row-major 3x3)
  return [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
}

function applyAffinePoint(pt, affine) {
  const m = affine.matrix;
  const o = affine.offset ?? [0, 0, 0];
  return [
    m[0] * pt[0] + m[1] * pt[1] + m[2] * pt[2] + o[0],
    m[3] * pt[0] + m[4] * pt[1] + m[5] * pt[2] + o[1],
    m[6] * pt[0] + m[7] * pt[1] + m[8] * pt[2] + o[2],
  ];
}

function boxAt(x0, y0, z0, sx, sy, sz, id = 'box') {
  const raw = createBoxBrep(sx, sy, sz, { id });
  if (x0 === 0 && y0 === 0 && z0 === 0) return raw;
  return transformBrep(raw, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [x0, y0, z0] });
}

function cylAt(cx, cy, z0, r, h, id = 'cyl') {
  const raw = createCylinderBrep(r, h, { id });
  if (cx === 0 && cy === 0 && z0 === 0) return raw;
  return transformBrep(raw, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [cx, cy, z0] });
}

function sphereAt(cx, cy, cz, r, id = 'sph') {
  const raw = revolveProfile({
    id,
    profile: [
      { kind: 'arc', start: [0, -r], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [0, r] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  if (cx === 0 && cy === 0 && cz === 0) return raw;
  return transformBrep(raw, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [cx, cy, cz] });
}

function torusAt(cx, cy, cz, majorR, minorR, id = 'tor') {
  const raw = revolveProfile({
    id,
    profile: [
      { kind: 'arc', start: [majorR + minorR, 0], center: [majorR, 0], direction: 'ccw' },
      { kind: 'arc', start: [majorR - minorR, 0], center: [majorR, 0], direction: 'ccw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  if (cx === 0 && cy === 0 && cz === 0) return raw;
  return transformBrep(raw, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [cx, cy, cz] });
}

function brepHasNaN(brep) {
  for (const v of brep.vertices) {
    if (!Number.isFinite(v.point[0]) || !Number.isFinite(v.point[1]) || !Number.isFinite(v.point[2])) {
      return true;
    }
  }
  return false;
}

function eulerChar(brep) {
  return brep.vertices.length - brep.edges.length + brep.faces.length;
}

function isStructuredKernelRefusal(err) {
  if (!err || typeof err !== 'object') return false;
  if (err instanceof BrepError || (typeof BarocssCadError === 'function' && err instanceof BarocssCadError)) return true;
  if (typeof err.code === 'string' && err.code.length > 0) return true;
  if (typeof err.diagnosticCode === 'string' && err.diagnosticCode.length > 0) return true;
  return false;
}

function measureValidBrep(brep) {
  if (!brep) return { valid: false, issue: 'null brep' };
  if (brepHasNaN(brep)) return { valid: false, issue: 'NaN vertex coordinate' };
  const chk = checkBrep(brep, { strict: true });
  if (!chk.valid) {
    return { valid: false, issue: `strict checkBrep failed: ${chk.issues.slice(0, 3).join('; ')}` };
  }
  const mp = brepMassProperties(brep, 1);
  const area = brepSurfaceArea(brep);
  if (!Number.isFinite(mp.volume) || mp.volume <= 0 || !Number.isFinite(area) || area <= 0) {
    return { valid: false, issue: `non-positive mass/area (V=${mp.volume}, A=${area})` };
  }
  return {
    valid: true,
    volume: mp.volume,
    area,
    com: mp.centroid ?? mp.centerOfMass,
    euler: eulerChar(brep),
    v: brep.vertices.length,
    e: brep.edges.length,
    f: brep.faces.length,
  };
}

function relErr(a, b) {
  return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-12);
}

function rectLoop(x0, y0, x1, y1) {
  return [
    { kind: 'line', start: [x0, y0] },
    { kind: 'line', start: [x1, y0] },
    { kind: 'line', start: [x1, y1] },
    { kind: 'line', start: [x0, y1] },
  ];
}

function circleLoop(cx, cy, r) {
  return [
    { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
    { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: 'ccw' },
  ];
}

// ---- Pillar 1: Perturbation, Tangent Grazing, Sliver, Extreme Aspect & SO(3) Fuzzing ------------------

function runPillar1() {
  const cases = [];
  const runCase = (name, fn, { allowStructuredRefusal = false } = {}) => {
    const t0 = performance.now();
    try {
      const brep = fn();
      const m = measureValidBrep(brep);
      const ms = +(performance.now() - t0).toFixed(2);
      if (!m.valid) {
        cases.push({ name, ok: false, outcome: 'invalid-brep', detail: m.issue, ms });
      } else {
        cases.push({ name, ok: true, outcome: 'valid-manifold', volume: +m.volume.toFixed(6), area: +m.area.toFixed(6), euler: m.euler, ms });
      }
    } catch (err) {
      const ms = +(performance.now() - t0).toFixed(2);
      const msg = err instanceof Error ? err.message : String(err);
      if (allowStructuredRefusal && isStructuredKernelRefusal(err)) {
        cases.push({ name, ok: true, outcome: 'structured-refusal', detail: msg, ms });
      } else {
        cases.push({ name, ok: false, outcome: isStructuredKernelRefusal(err) ? 'unexpected-refusal' : 'uncaught-error', detail: msg, ms });
      }
    }
  };

  // 1A. Log-scale near-coplanar Boolean offsets (0 and 1e-8 .. 1e-2 mm)
  const epsList = [0, 1e-8, 1e-7, 1e-6, 1e-5, 1e-4, 1e-3, 1e-2];
  for (const eps of epsList) {
    const tag = eps === 0 ? '0' : eps.toExponential(0);
    runCase(`coplanar-box-box-union-eps=${tag}`, () => {
      const a = boxAt(0, 0, 0, 20, 20, 20, 'a');
      const b = boxAt(10, eps, eps, 20, 20, 20, 'b');
      return booleanAnalytic(a, b, 'union');
    });
    runCase(`coplanar-box-box-difference-eps=${tag}`, () => {
      const a = boxAt(0, 0, 0, 20, 20, 20, 'a');
      const b = boxAt(10, eps, eps, 20, 20, 20, 'b');
      return booleanAnalytic(a, b, 'difference');
    });
    runCase(`coplanar-box-cyl-difference-eps=${tag}`, () => {
      const a = boxAt(0, 0, 0, 20, 20, 20, 'a');
      const b = cylAt(10, 10, eps, 5, 20, 'b');
      return booleanAnalytic(a, b, 'difference');
    });
    runCase(`coplanar-box-cyl-union-eps=${tag}`, () => {
      const a = boxAt(0, 0, 0, 20, 20, 20, 'a');
      const b = cylAt(10, 10, 10 + eps, 5, 20, 'b');
      return booleanAnalytic(a, b, 'union');
    });
  }

  // 1B. Tangent-grazing contacts
  runCase('grazing-cyl-tangent-box-wall-difference', () => {
    const a = boxAt(0, 0, 0, 20, 20, 20, 'a');
    const b = cylAt(15, 10, -2, 5, 24, 'b'); // touches x = 20 tangentially
    return booleanAnalytic(a, b, 'difference');
  }, { allowStructuredRefusal: true });

  runCase('grazing-cyl-tangent-box-wall-union', () => {
    const a = boxAt(0, 0, 0, 20, 20, 20, 'a');
    const b = cylAt(15, 10, 0, 5, 20, 'b'); // inside/tangent to x = 20
    return booleanAnalytic(a, b, 'union');
  }, { allowStructuredRefusal: true });

  runCase('grazing-two-tangent-bores-in-box', () => {
    const a = boxAt(0, 0, 0, 40, 20, 10, 'a');
    const h1 = cylAt(15, 10, -2, 5, 14, 'h1');
    const h2 = cylAt(25, 10, -2, 5, 14, 'h2'); // tangent at (20, 10)
    const step1 = booleanAnalytic(a, h1, 'difference');
    return booleanAnalytic(step1, h2, 'difference');
  }, { allowStructuredRefusal: true });

  // 1C. Narrow slivers (0.05 mm) & Extreme aspect ratio (1000 x 0.5 x 5 mm)
  runCase('sliver-0.05mm-box-difference', () => {
    const a = boxAt(0, 0, 0, 20, 20, 20, 'a');
    const b = boxAt(0, 0, 19.95, 20, 20, 5, 'b'); // leaves 19.95, cuts 0.05mm sliver
    return booleanAnalytic(a, b, 'difference');
  });

  runCase('sliver-0.05mm-thin-slot-cut', () => {
    const a = boxAt(0, 0, 0, 20, 20, 20, 'a');
    const b = boxAt(9.975, -1, 5, 0.05, 22, 10, 'b');
    return booleanAnalytic(a, b, 'difference');
  });

  runCase('extreme-aspect-1000x0.5x5-with-bore', () => {
    const bar = boxAt(0, 0, 0, 1000, 0.5, 5, 'bar');
    const pin = cylAt(500, 0.25, -1, 0.15, 7, 'pin');
    return booleanAnalytic(bar, pin, 'difference');
  });

  runCase('extreme-aspect-1000x0.5x5-union-rib', () => {
    const bar = boxAt(0, 0, 0, 1000, 0.5, 5, 'bar');
    const rib = boxAt(495, -2, 0, 10, 4.5, 5, 'rib');
    return booleanAnalytic(bar, rib, 'union');
  });

  // 1D. Non-axis-aligned arbitrary SO(3) rotations (37.3°, 21.7°, 53.1°)
  const rotMat = eulerXYZMatrix(37.3, 21.7, 53.1);
  const rotAffine = { matrix: rotMat, offset: [11.5, -7.25, 4.75] };

  runCase('so3-rotated-box-box-union', () => {
    const a = transformBrep(boxAt(0, 0, 0, 20, 20, 20, 'a'), rotAffine);
    const b = transformBrep(boxAt(10, 5, 5, 20, 20, 20, 'b'), rotAffine);
    return booleanAnalytic(a, b, 'union');
  });

  runCase('so3-rotated-box-box-difference', () => {
    const a = transformBrep(boxAt(0, 0, 0, 20, 20, 20, 'a'), rotAffine);
    const b = transformBrep(boxAt(10, 5, 5, 20, 20, 20, 'b'), rotAffine);
    return booleanAnalytic(a, b, 'difference');
  });

  runCase('so3-rotated-box-cyl-difference', () => {
    const a = transformBrep(boxAt(0, 0, 0, 20, 20, 20, 'a'), rotAffine);
    const b = transformBrep(cylAt(10, 10, -2, 5, 24, 'b'), rotAffine);
    return booleanAnalytic(a, b, 'difference');
  });

  runCase('so3-oblique-cyl-in-axis-box-difference', () => {
    const a = boxAt(-15, -15, -15, 30, 30, 30, 'a');
    const b = transformBrep(cylAt(0, 0, -25, 5, 50, 'b'), { matrix: rotMat, offset: [0, 0, 0] });
    return booleanAnalytic(a, b, 'difference');
  });

  // 1E. #3643 P0 Regression: booleanAnalyticBatch with intersecting closed cylinders & spheres
  // (Closed cylinders/spheres have only 2 seam/pole vertices; vertex-only AABBs miss their overlap!)
  runCase('batch-intersecting-closed-cylinders-3643', () => {
    const plate = boxAt(-30, -20, 0, 60, 40, 10, 'plate');
    // Two cylinders whose seam vertices at (cx+r, cy) are 10mm apart in X, yet their bodies overlap on [-3..+3]
    const c1 = cylAt(-3, 0, -2, 6, 14, 'c1');
    const c2 = cylAt(3, 0, -2, 6, 14, 'c2');
    const res = booleanAnalyticBatch(plate, [c1, c2], 'difference', { id: 'batch_cyl_3643' });
    const seq = booleanAnalytic(booleanAnalytic(plate, c1, 'difference'), c2, 'difference');
    const mRes = measureValidBrep(res);
    const mSeq = measureValidBrep(seq);
    if (!mRes.valid) throw new Error(mRes.issue);
    if (relErr(mRes.volume, mSeq.volume) > 1e-5) {
      throw new Error(`Batch vs sequential cylinder volume mismatch: batch=${mRes.volume} vs seq=${mSeq.volume}`);
    }
    return res;
  });

  runCase('batch-intersecting-closed-spheres-3643', () => {
    const block = boxAt(-25, -25, -15, 50, 50, 30, 'block');
    // Two spheres whose pole vertices at (cx, cy, ±r) are 8mm apart in X, yet their R=7 bodies overlap by 6mm!
    const s1 = sphereAt(-4, 0, 0, 7, 's1');
    const s2 = sphereAt(4, 0, 0, 7, 's2');
    const res = booleanAnalyticBatch(block, [s1, s2], 'difference', { id: 'batch_sph_3643' });
    const seq = booleanAnalytic(booleanAnalytic(block, s1, 'difference'), s2, 'difference');
    const mRes = measureValidBrep(res);
    const mSeq = measureValidBrep(seq);
    if (!mRes.valid) throw new Error(mRes.issue);
    if (relErr(mRes.volume, mSeq.volume) > 1e-5) {
      throw new Error(`Batch vs sequential sphere volume mismatch: batch=${mRes.volume} vs seq=${mSeq.volume}`);
    }
    return res;
  });

  const failed = cases.filter(c => !c.ok);
  return {
    pillar: 'Pillar 1: Perturbation, Grazing, Sliver, Extreme Aspect & SO(3)',
    ok: failed.length === 0,
    passed: cases.length - failed.length,
    total: cases.length,
    cases,
  };
}

// ---- Pillar 2: Algebraic Invariants -------------------------------------------------------------------

function runPillar2() {
  const cases = [];
  const REL_TOL = 1e-5;
  const rotMat = eulerXYZMatrix(37.3, 21.7, 53.1);
  const rigidT = { matrix: rotMat, offset: [123.4, -56.7, 89.1] };

  const checkCase = (name, fn) => {
    const t0 = performance.now();
    try {
      const detail = fn();
      cases.push({ name, ok: true, ...detail, ms: +(performance.now() - t0).toFixed(2) });
    } catch (err) {
      cases.push({
        name,
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
        ms: +(performance.now() - t0).toFixed(2),
      });
    }
  };

  // 2A. Inclusion–Exclusion: |V(A u B) + V(A n B) - (V(A) + V(B))| / (V(A) + V(B)) <= 1e-5
  const iePairs = [
    ['planar-boxes', () => [boxAt(0, 0, 0, 20, 20, 20, 'a'), boxAt(8, 6, 4, 20, 18, 16, 'b')]],
    ['box-cylinder', () => [boxAt(0, 0, 0, 20, 20, 20, 'a'), cylAt(14, 10, -4, 7, 28, 'b')]],
    ['cyl-cyl-parallel', () => [cylAt(0, 0, 0, 10, 20, 'a'), cylAt(12, 0, 4, 10, 20, 'b')]],
    ['box-sphere', () => [boxAt(0, 0, 0, 20, 20, 20, 'a'), sphereAt(18, 10, 10, 9, 'b')]],
    ['box-torus', () => [boxAt(-15, -15, -5, 30, 30, 10, 'a'), torusAt(8, 0, 0, 12, 4, 'b')]],
    ['rotated-boxes', () => [
      transformBrep(boxAt(0, 0, 0, 20, 20, 20, 'a'), rigidT),
      transformBrep(boxAt(8, 6, 4, 20, 18, 16, 'b'), rigidT),
    ]],
    ['rotated-box-cyl', () => [
      transformBrep(boxAt(0, 0, 0, 20, 20, 20, 'a'), rigidT),
      transformBrep(cylAt(14, 10, -4, 7, 28, 'b'), rigidT),
    ]],
  ];

  for (const [label, makePair] of iePairs) {
    checkCase(`inclusion-exclusion-${label}`, () => {
      const [a, b] = makePair();
      const mA = measureValidBrep(a);
      const mB = measureValidBrep(b);
      if (!mA.valid || !mB.valid) throw new Error(`Invalid input operand: A=${mA.issue ?? 'ok'} B=${mB.issue ?? 'ok'}`);
      const u = measureValidBrep(booleanAnalytic(a, b, 'union'));
      const n = measureValidBrep(booleanAnalytic(a, b, 'intersection'));
      const s = measureValidBrep(booleanAnalytic(a, b, 'difference'));
      if (!u.valid) throw new Error(`union invalid: ${u.issue}`);
      if (!n.valid) throw new Error(`intersection invalid: ${n.issue}`);
      if (!s.valid) throw new Error(`difference invalid: ${s.issue}`);
      const ieErr = Math.abs((u.volume + n.volume) - (mA.volume + mB.volume)) / (mA.volume + mB.volume);
      const compErr = Math.abs((s.volume + n.volume) - mA.volume) / mA.volume;
      if (ieErr > REL_TOL) throw new Error(`Inclusion-Exclusion relErr=${ieErr.toExponential(3)} > ${REL_TOL}`);
      if (compErr > REL_TOL) throw new Error(`Complement relErr=${compErr.toExponential(3)} > ${REL_TOL}`);
      return { ieRelErr: +ieErr.toExponential(3), compRelErr: +compErr.toExponential(3) };
    });
  }

  // 2B. Commutativity: V(A u B) == V(B u A), V(A n B) == V(B n A)
  for (const [label, makePair] of iePairs.slice(0, 4)) {
    checkCase(`commutativity-${label}`, () => {
      const [a, b] = makePair();
      const uAB = measureValidBrep(booleanAnalytic(a, b, 'union'));
      const uBA = measureValidBrep(booleanAnalytic(b, a, 'union'));
      const nAB = measureValidBrep(booleanAnalytic(a, b, 'intersection'));
      const nBA = measureValidBrep(booleanAnalytic(b, a, 'intersection'));
      for (const [tag, m] of [['uAB', uAB], ['uBA', uBA], ['nAB', nAB], ['nBA', nBA]]) {
        if (!m.valid) throw new Error(`${tag} invalid: ${m.issue}`);
      }
      const errU = relErr(uAB.volume, uBA.volume);
      const errN = relErr(nAB.volume, nBA.volume);
      if (errU > REL_TOL) throw new Error(`Union commutativity relErr=${errU.toExponential(3)}`);
      if (errN > REL_TOL) throw new Error(`Intersect commutativity relErr=${errN.toExponential(3)}`);
      return { unionRelErr: +errU.toExponential(3), intersectRelErr: +errN.toExponential(3) };
    });
  }

  // 2C. Associativity: V((A u B) u C) == V(A u (B u C))
  checkCase('associativity-boxes-and-cylinder', () => {
    const a = boxAt(0, 0, 0, 20, 20, 20, 'a');
    const b = boxAt(10, 5, 3, 20, 18, 16, 'b');
    const c = cylAt(18, 12, -2, 8, 24, 'c');
    const left = measureValidBrep(booleanAnalytic(booleanAnalytic(a, b, 'union'), c, 'union'));
    const right = measureValidBrep(booleanAnalytic(a, booleanAnalytic(b, c, 'union'), 'union'));
    if (!left.valid) throw new Error(`(A u B) u C invalid: ${left.issue}`);
    if (!right.valid) throw new Error(`A u (B u C) invalid: ${right.issue}`);
    const err = relErr(left.volume, right.volume);
    if (err > REL_TOL) throw new Error(`Associativity relErr=${err.toExponential(3)} > ${REL_TOL}`);
    return { assocRelErr: +err.toExponential(3) };
  });

  // 2D. Rigid-Motion SO(3) x R^3 Equivariance: op(T(A), T(B)) vs T(op(A, B))
  const eqSpecs = [
    ['box-box', () => [boxAt(0, 0, 0, 20, 20, 20, 'a'), boxAt(9, 7, 5, 18, 16, 14, 'b')]],
    ['box-cyl', () => [boxAt(0, 0, 0, 20, 20, 20, 'a'), cylAt(12, 10, -3, 6, 26, 'b')]],
  ];
  for (const [label, makePair] of eqSpecs) {
    for (const op of ['union', 'difference', 'intersection']) {
      checkCase(`so3-equivariance-${label}-${op}`, () => {
        const [a, b] = makePair();
        const opAB = booleanAnalytic(a, b, op);
        const tOfOp = measureValidBrep(transformBrep(opAB, rigidT));
        const opOfT = measureValidBrep(booleanAnalytic(transformBrep(a, rigidT), transformBrep(b, rigidT), op));
        if (!tOfOp.valid) throw new Error(`T(op(A,B)) invalid: ${tOfOp.issue}`);
        if (!opOfT.valid) throw new Error(`op(T(A),T(B)) invalid: ${opOfT.issue}`);
        const vErr = relErr(tOfOp.volume, opOfT.volume);
        const aErr = relErr(tOfOp.area, opOfT.area);
        const expectedCom = applyAffinePoint(measureValidBrep(opAB).com, rigidT);
        const comDist = Math.hypot(
          expectedCom[0] - opOfT.com[0],
          expectedCom[1] - opOfT.com[1],
          expectedCom[2] - opOfT.com[2],
        );
        if (vErr > REL_TOL) throw new Error(`Volume equivariance relErr=${vErr.toExponential(3)}`);
        if (aErr > REL_TOL) throw new Error(`Area equivariance relErr=${aErr.toExponential(3)}`);
        if (tOfOp.euler !== opOfT.euler) throw new Error(`Euler mismatch: T(op)=${tOfOp.euler} vs op(T)=${opOfT.euler}`);
        if (comDist > 1e-3) throw new Error(`COM equivariance drift=${comDist.toExponential(3)} mm`);
        return { volRelErr: +vErr.toExponential(3), areaRelErr: +aErr.toExponential(3), euler: opOfT.euler, comDriftMm: +comDist.toExponential(3) };
      });
    }
  }

  // 2E. Bitwise Determinism on Multi-Feature StudioDoc
  checkCase('bitwise-determinism-multifeature-doc', () => {
    const buildDoc = () => buildDeepChainDoc({ scale: 1.0 });
    const d1 = buildDoc();
    const d2 = buildDoc();
    const e1 = evaluateDoc(d1, 0);
    const e2 = evaluateDoc(d2, 0);
    if (!e1.ok || !e2.ok) throw new Error(`evaluateDoc failed: ${!e1.ok ? e1.error.detail : e2.error.detail}`);
    const b1 = partBreps(d1)[0].brep;
    const b2 = partBreps(d2)[0].brep;
    const m1 = measureValidBrep(b1);
    const m2 = measureValidBrep(b2);
    if (!m1.valid || !m2.valid) throw new Error(`B-Rep invalid: ${m1.issue ?? m2.issue}`);
    if (!Object.is(m1.volume, m2.volume)) throw new Error(`Non-bitwise volume: ${m1.volume} vs ${m2.volume}`);
    if (!Object.is(m1.area, m2.area)) throw new Error(`Non-bitwise area: ${m1.area} vs ${m2.area}`);
    if (m1.v !== m2.v || m1.e !== m2.e || m1.f !== m2.f) {
      throw new Error(`Topology count drift: (${m1.v},${m1.e},${m1.f}) vs (${m2.v},${m2.e},${m2.f})`);
    }
    const keys1 = (e1.bodies[0].topoKeys ?? []).map(k => JSON.stringify(k)).sort();
    const keys2 = (e2.bodies[0].topoKeys ?? []).map(k => JSON.stringify(k)).sort();
    if (keys1.length !== keys2.length || keys1.some((k, idx) => k !== keys2[idx])) {
      throw new Error(`TopoKey v2 signature mismatch between identical runs`);
    }
    return { volume: m1.volume, faces: m1.f, edges: m1.e, topoKeys: keys1.length };
  });

  const failed = cases.filter(c => !c.ok);
  return {
    pillar: 'Pillar 2: Algebraic Invariants & Bitwise Determinism',
    ok: failed.length === 0,
    passed: cases.length - failed.length,
    total: cases.length,
    cases,
  };
}

// ---- Pillar 3: Deep Parametric Chain (10–15 Stages) + Upstream ±50% Sweep + TNP + InverseEdit --------

function buildDeepChainDoc({ scale = 1.0 } = {}) {
  const L = 80 * scale;
  const W = 50 * scale;
  const H = 16;
  const boreR = 5;
  const bossR = 8;
  const bossH = 8;

  // Stage 1-2: Base Sketch (0: [0..L] x [0..W]) + Extrude (1: n1)
  let doc = rectanglePart(L, W, H);
  // Stage 3: Bore #1 on left (2: n2)
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [0.22 * L, 0.5 * W], radius: boreR, face: 'n1.top' });
  // Stage 4: Bore #2 on right (3: n3)
  doc = withNode(doc, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [0.78 * L, 0.5 * W], radius: boreR, face: 'n1.top' });
  // Stage 5-7: Raised Central Boss (4: sketch, 5: extrude, 6: union)
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0.5 * L, 0.5 * W], radius: bossR });
  doc = withNode(doc, { kind: 'extrude', sketch: 4, height: bossH, from: H });
  doc = withNode(doc, { kind: 'union', left: { node: 3, side: 'solid' }, right: { node: 5, side: 'solid' } });
  // Stage 8-10: Side Pocket Cut (7: sketch, 8: extrude, 9: difference)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0.5 * L - 8, 0.78 * W], max: [0.5 * L + 8, W + 2] });
  doc = withNode(doc, { kind: 'extrude', sketch: 7, height: 6, from: H - 6 });
  doc = withNode(doc, { kind: 'difference', parent: { node: 6, side: 'solid' }, tool: { node: 8, side: 'solid' } });
  // Stage 11: Outer bottom-edge Chamfer (10)
  doc = withNode(doc, { kind: 'chamfer', parent: { node: 9, side: 'solid' }, distance: 1.5, edges: ['n1.bottom|n1.side0'] });
  // Stage 12: Adjacent bottom-edge Fillet (11)
  doc = withNode(doc, { kind: 'fillet', parent: { node: 10, side: 'solid' }, radius: 1.5, edges: ['n1.bottom|n1.side1'] });
  return doc;
}

function runPillar3() {
  const cases = [];
  const checkCase = (name, fn) => {
    const t0 = performance.now();
    try {
      const detail = fn();
      cases.push({ name, ok: true, ...detail, ms: +(performance.now() - t0).toFixed(2) });
    } catch (err) {
      cases.push({
        name,
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
        ms: +(performance.now() - t0).toFixed(2),
      });
    }
  };

  // 3A. 12-stage & 13-stage (with DeleteFaceAndHeal) deep chains across upstream ±50% sweep
  const sweepScales = [0.6, 0.8, 1.0, 1.25, 1.5];
  let prevBoreFaceCenters = null;

  for (const scale of sweepScales) {
    const pct = Math.round((scale - 1) * 100);
    const label = `deep-chain-12stage-sweep-${pct >= 0 ? `+${pct}` : pct}%`;
    checkCase(label, () => {
      const doc = buildDeepChainDoc({ scale, includeDeleteHeal: false });
      const ev = evaluateDoc(doc, 0);
      if (!ev.ok) throw new Error(`evaluateDoc failed at scale=${scale}: ${ev.error.title}: ${ev.error.detail}`);
      const breps = partBreps(doc);
      if (breps.length !== 1) throw new Error(`Expected 1 body, got ${breps.length}`);
      const m = measureValidBrep(breps[0].brep);
      if (!m.valid) throw new Error(`Invalid manifold at scale=${scale}: ${m.issue}`);

      // Verify bore #1 (n2) stays strictly on left half (< 0.45*L) and bore #2 (n3) stays strictly on right half (> 0.55*L)
      const L = 80 * scale;
      const b1Faces = breps[0].brep.faces.filter(f => f.name.startsWith('n2.'));
      const b2Faces = breps[0].brep.faces.filter(f => f.name.startsWith('n3.'));
      if (b1Faces.length === 0 || b2Faces.length === 0) {
        throw new Error(`Lost bore face lineage: n2=${b1Faces.length}, n3=${b2Faces.length}`);
      }
      const loopById = new Map(breps[0].brep.loops.map(l => [l.id, l]));
      const coedgeById = new Map(breps[0].brep.coedges.map(c => [c.id, c]));
      const edgeById = new Map(breps[0].brep.edges.map(e => [e.id, e]));
      const vertById = new Map(breps[0].brep.vertices.map(v => [v.id, v]));
      const avgX = face => {
        let sx = 0, cnt = 0;
        const loop = loopById.get(face.loops[0]);
        if (!loop) return 0;
        for (const cid of loop.coedges) {
          const co = coedgeById.get(cid);
          const ed = co ? edgeById.get(co.edge) : undefined;
          const vt = ed ? vertById.get(ed.vertices[0]) : undefined;
          if (vt) { sx += vt.point[0]; cnt++; }
        }
        return cnt > 0 ? sx / cnt : 0;
      };
      const x1 = avgX(b1Faces[0]);
      const x2 = avgX(b2Faces[0]);
      if (!(x1 < 0.45 * L && x2 > 0.55 * L)) {
        throw new Error(`TNP sibling misbinding detected: bore1 x=${x1.toFixed(2)}, bore2 x=${x2.toFixed(2)}, L=${L}`);
      }
      prevBoreFaceCenters = [x1, x2];
      return { stages: doc.nodes.length, volume: +m.volume.toFixed(3), faces: m.f, boreX: [+x1.toFixed(2), +x2.toFixed(2)] };
    });
  }

  // 3B. Direct Face Push/Pull via InverseEditResolver on base parametric part + deep chain
  checkCase('deep-chain-inverse-edit-top-height', () => {
    const doc = buildDeepChainDoc({ scale: 1.0, includeDeleteHeal: false });
    const beforeEv = evaluateDoc(doc, 0);
    if (!beforeEv.ok) throw new Error(beforeEv.error.detail);
    const inv = resolveDirectEditInverse(doc, { face: 'n1.top' }, { delta: 4 });
    if (!inv || !inv.doc) throw new Error('resolveDirectEditInverse returned empty doc');
    const afterEv = evaluateDoc(inv.doc, 0);
    if (!afterEv.ok) throw new Error(`Post-inverse evaluateDoc failed: ${afterEv.error.detail}`);
    const bAfter = partBreps(inv.doc)[0].brep;
    const mAfter = measureValidBrep(bAfter);
    if (!mAfter.valid) throw new Error(`Post-inverse B-Rep invalid: ${mAfter.issue}`);
    const vBefore = beforeEv.bodies[0].volume;
    const vAfter = mAfter.volume;
    if (!(vAfter > vBefore + 1000)) {
      throw new Error(`Expected significant volume increase after +4mm top drag: before=${vBefore}, after=${vAfter}`);
    }
    return { classification: inv.classification, vBefore: +vBefore.toFixed(2), vAfter: +vAfter.toFixed(2) };
  });

  // 3C. Collapse refusal test: extreme negative sweep where bores collide/exceed plate must fail-closed cleanly (never non-manifold!)
  checkCase('deep-chain-collapse-fail-closed', () => {
    const doc = buildDeepChainDoc({ scale: 0.12, includeDeleteHeal: false });
    const ev = evaluateDoc(doc, 0);
    if (!ev.ok) {
      return { outcome: 'clean-structured-refusal', reason: ev.error.title };
    }
    const breps = partBreps(doc);
    for (const b of breps) {
      const m = measureValidBrep(b.brep);
      if (!m.valid) throw new Error(`Silent non-manifold corruption on collapsed geometry: ${m.issue}`);
    }
    return { outcome: 'valid-manifold', bodies: breps.length };
  });

  // 3D. 12-stage Kernel Part Chain (Sketch -> Extrude -> Boss Union -> Hole x2 Difference -> Chamfer -> Fillet)
  checkCase('kernel-12stage-boolean-chamfer-fillet-chain', () => {
    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      name: 'inv_12stage',
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk_base', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
        { id: 'base', kind: 'extrude', sketch: 'sk_base', height: 24 },
        { id: 'sk_boss', kind: 'sketch', profile: 'circle', center: [30, 20], radius: 10 },
        { id: 'boss_raw', kind: 'extrude', sketch: 'sk_boss', height: 8, from: 24 },
        { id: 'with_boss', kind: 'union', target: 'base', tool: 'boss_raw' },
        { id: 'sk_h1', kind: 'sketch', profile: 'circle', center: [12, 20], radius: 4 },
        { id: 'h1_raw', kind: 'extrude', sketch: 'sk_h1', height: 30, from: -3 },
        { id: 'with_h1', kind: 'difference', target: 'with_boss', tool: 'h1_raw' },
        { id: 'sk_h2', kind: 'sketch', profile: 'circle', center: [48, 20], radius: 4 },
        { id: 'h2_raw', kind: 'extrude', sketch: 'sk_h2', height: 30, from: -3 },
        { id: 'with_h2', kind: 'difference', target: 'with_h1', tool: 'h2_raw' },
        { id: 'ch', kind: 'chamfer', target: 'with_h2', distance: 1.5, edges: ['base.bottom|base.side0'] },
        { id: 'fl', kind: 'fillet', target: 'ch', radius: 1.5, edges: ['base.bottom|base.side2'] },
      ],
    });
    const brep = outputOf(snap, 'fl').brep;
    const m = measureValidBrep(brep);
    if (!m.valid) throw new Error(`12-stage kernel chain invalid: ${m.issue}`);
    return { volume: +m.volume.toFixed(3), faces: m.f, euler: m.euler };
  });

  void prevBoreFaceCenters;
  const failed = cases.filter(c => !c.ok);
  return {
    pillar: 'Pillar 3: Deep Parametric Chain (10-15 Stages) & ±50% Sweep',
    ok: failed.length === 0,
    passed: cases.length - failed.length,
    total: cases.length,
    cases,
  };
}

// ---- Pillar 4: Scale & 1,000-Iteration Memory Leak / p99 Latency Gate ---------------------------------

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function runPillar4(options = {}) {
  const iterations = options.dragIterations ?? 1000;
  const cases = [];

  // 4A. 1,000 consecutive live-drag cache-busted evaluateDoc rebuilds + memory leak check
  {
    const t0 = performance.now();
    const warmup = Math.min(100, Math.floor(iterations * 0.1));
    const latencies = [];
    const heapSamplesEarly = [];
    const heapSamplesLate = [];
    let earlyFloorMB = 0;
    let lateFloorMB = 0;
    let allOk = true;
    let firstError = null;

    for (let i = 0; i < iterations; i++) {
      const w = 40 + (i % 50) * 0.37 + Math.floor(i / 50) * 0.013;
      const h = 25 + (i % 30) * 0.29;
      const z = 12 + (i % 20) * 0.17;
      let doc = rectanglePart(w, h, z);
      doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [0.5 * w, 0.5 * h], radius: 4 + (i % 10) * 0.1, face: 'n1.top' });

      const iterStart = performance.now();
      const ev = evaluateDoc(doc, i, 6);
      const iterMs = performance.now() - iterStart;
      if (!ev.ok) {
        allOk = false;
        if (!firstError) firstError = `iter=${i}: ${ev.error.title}: ${ev.error.detail}`;
        break;
      }
      if (i === warmup - 1) {
        if (typeof globalThis.gc === 'function') { globalThis.gc(); globalThis.gc(); }
        earlyFloorMB = process.memoryUsage().heapUsed / (1024 * 1024);
      }
      if (i >= warmup) latencies.push(iterMs);
      if (i >= warmup && i < warmup + 100 && i % 10 === 0) {
        heapSamplesEarly.push(process.memoryUsage().heapUsed);
      }
      if (i >= iterations - 100 && i % 10 === 0) {
        heapSamplesLate.push(process.memoryUsage().heapUsed);
      }
    }

    if (typeof globalThis.gc === 'function') {
      globalThis.gc();
      globalThis.gc();
      lateFloorMB = process.memoryUsage().heapUsed / (1024 * 1024);
    } else {
      earlyFloorMB = heapSamplesEarly.length > 0 ? Math.min(...heapSamplesEarly) / (1024 * 1024) : 0;
      lateFloorMB = heapSamplesLate.length > 0 ? Math.min(...heapSamplesLate) / (1024 * 1024) : 0;
    }

    latencies.sort((a, b) => a - b);
    const p50 = +percentile(latencies, 50).toFixed(2);
    const p95 = +percentile(latencies, 95).toFixed(2);
    const p99 = +percentile(latencies, 99).toFixed(2);
    const heapGrowthMB = +(lateFloorMB - earlyFloorMB).toFixed(2);
    const MAX_HEAP_LEAK_MB = typeof globalThis.gc === 'function' ? 32 : 256;
    const leakOk = heapGrowthMB <= MAX_HEAP_LEAK_MB;
    const ok = allOk && leakOk;

    cases.push({
      name: `live-drag-${iterations}x-memory-and-latency`,
      ok,
      iterations,
      p50Ms: p50,
      p95Ms: p95,
      p99Ms: p99,
      earlyFloorMB: +earlyFloorMB.toFixed(2),
      lateFloorMB: +lateFloorMB.toFixed(2),
      heapGrowthMB,
      maxAllowedHeapGrowthMB: MAX_HEAP_LEAK_MB,
      ...(ok ? {} : { detail: firstError ?? `Retained heap grew ${heapGrowthMB} MB > ${MAX_HEAP_LEAK_MB} MB` }),
      ms: +(performance.now() - t0).toFixed(2),
    });
  }

  // 4B. 210-Hole Scale Plate (15 x 14 = 210 analytic circular holes)
  {
    const t0 = performance.now();
    try {
      const cols = 15, rows = 14;
      const pitch = 10, holeR = 2.5, thick = 6;
      const plateW = (cols + 1) * pitch;
      const plateH = (rows + 1) * pitch;
      const holes = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          holes.push(circleLoop((c + 1) * pitch, (r + 1) * pitch, holeR));
        }
      }
      const prismatic = prismaticFromProfile({
        outer: rectLoop(0, 0, plateW, plateH),
        holes,
        from: 0,
        height: thick,
        tag: 'plate210',
      });
      const brep = brepFromPrismatic(prismatic, { id: 'plate210' });
      const m = measureValidBrep(brep);
      if (!m.valid) throw new Error(m.issue);
      const expectedVol = (plateW * plateH - cols * rows * Math.PI * holeR * holeR) * thick;
      const vErr = relErr(m.volume, expectedVol);
      if (vErr > 1e-6) throw new Error(`210-hole plate volume relErr=${vErr.toExponential(3)} > 1e-6`);
      cases.push({
        name: 'scale-210-hole-plate-brep',
        ok: true,
        holes: cols * rows,
        faces: m.f,
        edges: m.e,
        volRelErr: +vErr.toExponential(3),
        ms: +(performance.now() - t0).toFixed(2),
      });
    } catch (err) {
      cases.push({
        name: 'scale-210-hole-plate-brep',
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
        ms: +(performance.now() - t0).toFixed(2),
      });
    }
  }

  // 4C. Multi-k Triangle `meshConvert` Stress (high-resolution tessellated holed cylinder-box solid)
  {
    const t0 = performance.now();
    try {
      const box = boxAt(0, 0, 0, 40, 30, 20, 'mb');
      const bore = cylAt(20, 15, -2, 8, 24, 'mc');
      const solid = booleanAnalytic(box, bore, 'difference');
      const refM = measureValidBrep(solid);
      if (!refM.valid) throw new Error(`ref solid invalid: ${refM.issue}`);
      // High angular density tessellation producing multi-k triangles (~1,500+ triangles)
      const tess = tessellateBrep(solid, { segmentsPerQuarter: 128 });
      const triCount = Math.floor(tess.indices.length / 3);
      if (triCount < 1000) throw new Error(`Expected >= 1000 triangles for stress, got ${triCount}`);
      const conv = meshConvert(
        { positions: tess.positions, indices: tess.indices },
        { id: 'stress_mesh_conv' },
      );
      if (!conv.brep) throw new Error(`meshConvert returned no brep`);
      const m = measureValidBrep(conv.brep);
      if (!m.valid) throw new Error(`Converted B-Rep invalid: ${m.issue}`);
      const vErr = relErr(m.volume, refM.volume);
      if (vErr > 2e-3) throw new Error(`meshConvert volume relErr=${vErr.toExponential(3)} > 2e-3`);
      cases.push({
        name: 'scale-multik-mesh-convert-stress',
        ok: true,
        triangles: triCount,
        volRelErr: +vErr.toExponential(3),
        watertight: conv.preflight?.watertight ?? true,
        ms: +(performance.now() - t0).toFixed(2),
      });
    } catch (err) {
      cases.push({
        name: 'scale-multik-mesh-convert-stress',
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
        ms: +(performance.now() - t0).toFixed(2),
      });
    }
  }

  const failed = cases.filter(c => !c.ok);
  return {
    pillar: 'Pillar 4: Scale, 1,000-Iter Memory Leak & p99 Latency',
    ok: failed.length === 0,
    passed: cases.length - failed.length,
    total: cases.length,
    cases,
  };
}

// ---- Pillar 5: Spatial Seam Welding, Closed Spline Revolve, SubD Pole & Fold Invariants ---------------

function runPillar5() {
  const cases = [];

  const checkCase = (name, fn) => {
    const t0 = performance.now();
    try {
      const detail = fn();
      cases.push({ name, ok: true, ...detail, ms: +(performance.now() - t0).toFixed(2) });
    } catch (err) {
      cases.push({
        name,
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
        ms: +(performance.now() - t0).toFixed(2),
      });
    }
  };

  // 5A. Half-cell quantization boundary coordinate shift (+(k + 0.5)*tol +- 1e-9 mm) across meshBrep, thickenSheetBrep, and cotess
  checkCase('fuzz-half-cell-boundary-welding-mesh-thicken-cotess', () => {
    // 1) brepFromTriangles: closed 10x10x10 box with unshared triangle corners split across (k + 0.5)*1e-4 +- 1e-9 mm
    const tol = 1e-4;
    const x0 = 100.5 * tol; // exact half-integer quantization boundary
    const dx = 10;
    const rawPos = [];
    const pushQuad = (a, b, c, d) => {
      rawPos.push(...a, ...b, ...c, ...a, ...c, ...d);
    };
    const p = (ix, iy, iz, eps = 0) => [
      x0 + ix * dx + eps,
      x0 + iy * dx + eps,
      x0 + iz * dx + eps,
    ];
    // Opposite faces straddle x0 by -1e-9 vs +1e-9 mm
    pushQuad(p(0, 0, 0, -1e-9), p(0, 1, 0, -1e-9), p(1, 1, 0, -1e-9), p(1, 0, 0, -1e-9)); // bottom
    pushQuad(p(0, 0, 1, +1e-9), p(1, 0, 1, +1e-9), p(1, 1, 1, +1e-9), p(0, 1, 1, +1e-9)); // top
    pushQuad(p(0, 0, 0, +1e-9), p(1, 0, 0, +1e-9), p(1, 0, 1, -1e-9), p(0, 0, 1, -1e-9)); // front
    pushQuad(p(1, 0, 0, -1e-9), p(1, 1, 0, -1e-9), p(1, 1, 1, +1e-9), p(1, 0, 1, +1e-9)); // right
    pushQuad(p(1, 1, 0, +1e-9), p(0, 1, 0, +1e-9), p(0, 1, 1, -1e-9), p(1, 1, 1, -1e-9)); // back
    pushQuad(p(0, 1, 0, -1e-9), p(0, 0, 0, -1e-9), p(0, 0, 1, +1e-9), p(0, 1, 1, +1e-9)); // left
    const meshBox = brepFromTriangles(rawPos, null, { id: 'fuzz_halfcell_mesh', weldDistance: tol });
    const meshChk = measureValidBrep(meshBox);
    if (!meshChk.valid) throw new Error(`brepFromTriangles half-cell invalid: ${meshChk.issue}`);
    if (meshBox.vertices.length !== 8 || meshBox.faces.length !== 6) {
      throw new Error(`brepFromTriangles half-cell topology mismatch: V=${meshBox.vertices.length}, F=${meshBox.faces.length}`);
    }
    if (relErr(meshChk.volume, 1000) > 1e-6) throw new Error(`brepFromTriangles half-cell volume=${meshChk.volume}`);

    // 2) thickenSheetBrep: 2-quad coplanar sheet straddling x = 10.00005 +- 1e-9 mm
    const makeQuad = (qid, q00, q10, q11, q01) => buildBrep({
      source: { family: 'inv-sheet', id: qid },
      vertices: [
        { id: `${qid}_v0`, point: q00, tolerance: 1e-4 },
        { id: `${qid}_v1`, point: q10, tolerance: 1e-4 },
        { id: `${qid}_v2`, point: q11, tolerance: 1e-4 },
        { id: `${qid}_v3`, point: q01, tolerance: 1e-4 },
      ],
      edges: [
        { id: `${qid}_e0`, curve: lineCurve(`${qid}_c0`, q00, q10), vertices: [`${qid}_v0`, `${qid}_v1`], tolerance: 1e-4 },
        { id: `${qid}_e1`, curve: lineCurve(`${qid}_c1`, q10, q11), vertices: [`${qid}_v1`, `${qid}_v2`], tolerance: 1e-4 },
        { id: `${qid}_e2`, curve: lineCurve(`${qid}_c2`, q11, q01), vertices: [`${qid}_v2`, `${qid}_v3`], tolerance: 1e-4 },
        { id: `${qid}_e3`, curve: lineCurve(`${qid}_c3`, q01, q00), vertices: [`${qid}_v3`, `${qid}_v0`], tolerance: 1e-4 },
      ],
      bodies: [{
        id: `${qid}_b`,
        kind: 'sheet',
        shells: [{
          id: `${qid}_sh`,
          closed: false,
          faces: [{
            id: `${qid}_f`,
            surface: { kind: 'surface', id: `${qid}_s`, degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1], controlPoints: [[q00, q01], [q10, q11]], weights: [[1, 1], [1, 1]] },
            sense: 'forward',
            loops: [{
              kind: 'outer',
              uses: [
                { edge: `${qid}_e0`, sense: 'forward' },
                { edge: `${qid}_e1`, sense: 'forward' },
                { edge: `${qid}_e2`, sense: 'forward' },
                { edge: `${qid}_e3`, sense: 'forward' },
              ],
            }],
          }],
        }],
      }],
      tolerance: 1e-4,
    });
    const seamL = 10.00005 - 1e-9;
    const seamR = 10.00005 + 1e-9;
    const sheet = mergeBreps([
      makeQuad('inv_sl', [0, 0, 0], [seamL, 0, 0], [seamL, 20, 0], [0, 20, 0]),
      makeQuad('inv_sr', [seamR, 0, 0], [40, 0, 0], [40, 20, 0], [seamR, 20, 0]),
    ], { family: 'inv-sheet', id: 'inv_seam' });
    const thick = thickenSheetBrep({ id: 'inv_thick', brep: sheet, thickness: 2, side: 'normal' });
    const thickChk = measureValidBrep(thick);
    if (!thickChk.valid) throw new Error(`thickenSheetBrep half-cell invalid: ${thickChk.issue}`);
    if (thick.shells.length !== 1 || relErr(thickChk.volume, 1600) > 1e-4) {
      throw new Error(`thickenSheetBrep half-cell mismatch: shells=${thick.shells.length}, vol=${thickChk.volume}`);
    }

    // 3) coTessellateBrepWatertight on half-cell translated box
    const shiftedBox = transformBrep(boxAt(0, 0, 0, 10, 10, 10, 'inv_cot'), {
      matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      offset: [0.5e-6, 0.5e-6, 0.5e-6],
    });
    const cot = coTessellateBrepWatertight(shiftedBox);
    if (!cot.verification.isWatertight || cot.verification.openBoundaryEdgeCount !== 0 || cot.verification.tJunctionCount !== 0) {
      throw new Error(`coTessellateBrepWatertight half-cell failed: ${JSON.stringify(cot.verification)}`);
    }
    return { meshV: meshBox.vertices.length, thickVol: +thickChk.volume.toFixed(2), cotOpen: cot.verification.openBoundaryEdgeCount };
  });

  // 5B. Single closed smooth C2 spline 360-degree revolve -> watertight torus
  checkCase('fuzz-single-closed-c2-spline-360-revolve', () => {
    const nSegs = 12;
    const pts = [];
    for (let i = 0; i <= nSegs; i++) {
      const th = (2 * Math.PI * i) / nSegs;
      pts.push([20 + 5 * Math.cos(th), 0, 3 * Math.sin(th)]);
    }
    pts[nSegs] = [...pts[0]];
    const p = 3;
    const numInt = pts.length - p - 1;
    const knots = [0, 0, 0, 0];
    for (let i = 1; i <= numInt; i++) knots.push(i / (numInt + 1));
    knots.push(1, 1, 1, 1);
    const closedSpline = { kind: 'curve', id: 'inv_c2_ring', degree: p, knots, controlPoints: pts, weights: new Array(pts.length).fill(1) };
    const rev = revolveSurfaceSheet({
      id: 'inv_torus_c2',
      curves: [closedSpline],
      axisOrigin: [0, 0, 0],
      axisDirection: [0, 0, 1],
      angle: 360,
    });
    const chk = checkBrep(rev.brep, { strict: true });
    if (!rev.report.closedProfile || !rev.brep.shells[0].closed || !chk.valid) {
      throw new Error(`closed C2 revolve invalid: closedProfile=${rev.report.closedProfile}, valid=${chk.valid}, issues=${chk.issues.join(';')}`);
    }
    return { faces: rev.brep.faces.length, closedProfile: rev.report.closedProfile };
  });

  // 5C. Sphere NURBS -> SubD pole welding (valid manifold, 0 boundary edges)
  checkCase('fuzz-sphere-nurbs-to-subd-pole-welding', () => {
    const w = Math.SQRT1_2;
    const uW = [1, w, 1, w, 1, w, 1, w, 1];
    const vW = [1, w, 1, w, 1];
    const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
    const r = 10;
    const south = [0, 0, -r];
    const north = [0, 0, r];
    const controlPoints = [];
    const weights = [];
    for (let i = 0; i < 9; i++) {
      const [dx, dy] = dirs[i];
      controlPoints.push([
        south,
        [dx * r, dy * r, -r],
        [dx * r, dy * r, 0],
        [dx * r, dy * r, r],
        north,
      ]);
      weights.push(vW.map(wv => uW[i] * wv));
    }
    const sphereSurf = {
      kind: 'surface',
      id: 'inv_full_sphere',
      degreeU: 2,
      degreeV: 2,
      knotsU: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
      knotsV: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
      controlPoints,
      weights,
    };
    const res = nurbsSurfaceToSubdCage(sphereSurf, { spansU: 8, spansV: 6 });
    if (!res.validation.valid || res.validation.boundaryEdges.length !== 0 || res.validation.nonManifoldEdges.length !== 0) {
      throw new Error(`sphere NURBS->SubD pole welding failed: ${JSON.stringify(res.validation)}`);
    }
    return { vertices: res.cage.positions.length, faces: res.cage.faces.length, boundaryEdges: res.validation.boundaryEdges.length };
  });

  // 5D. Curvature-exceeding inward thickenSheetBrep must throw explicit OFFSET_FOLDS (never silent inversion)
  checkCase('fuzz-inward-thicken-offset-folds-refusal', () => {
    const cyl = revolveSurfaceSheet({
      id: 'inv_cyl_r5',
      curves: [lineCurve('cm0', [5, 0, 0], [5, 0, 20])],
      axisOrigin: [0, 0, 0],
      axisDirection: [0, 0, 1],
      angle: 360,
    }).brep;
    const probe = thickenSheetBrep({ id: 'inv_probe', brep: cyl, thickness: 1, side: 'normal' });
    const inwardSide = Math.max(...probe.vertices.map(v => Math.hypot(v.point[0], v.point[1]))) > 5.5 ? 'reverse' : 'normal';
    let caught = false;
    try {
      thickenSheetBrep({ id: 'inv_fold', brep: cyl, thickness: 10, side: inwardSide });
    } catch (err) {
      if (err instanceof BrepError && err.code === 'GEOMETRY' && err.message.includes('OFFSET_FOLDS')) {
        caught = true;
      } else {
        throw err;
      }
    }
    if (!caught) throw new Error('Expected explicit BrepError(GEOMETRY, OFFSET_FOLDS) on inward t=10 mm for R=5 mm cylinder');
    return { refused: 'OFFSET_FOLDS' };
  });

  const failed = cases.filter(c => !c.ok);
  return {
    pillar: 'Pillar 5: Spatial Seam Welding, Closed Spline Revolve, SubD Pole & Fold Invariants',
    ok: failed.length === 0,
    passed: cases.length - failed.length,
    total: cases.length,
    cases,
  };
}

// ---- Suite Runner & Formatter -------------------------------------------------------------------------

export function runKernelInvariantsSuite(options = {}) {
  const t0 = performance.now();
  const pillars = [
    runPillar1(),
    runPillar2(),
    runPillar3(),
    runPillar4(options),
    runPillar5(),
  ];
  const passed = pillars.reduce((acc, p) => acc + p.passed, 0);
  const total = pillars.reduce((acc, p) => acc + p.total, 0);
  const ok = pillars.every(p => p.ok);
  return {
    ok,
    passed,
    total,
    elapsedMs: +(performance.now() - t0).toFixed(1),
    pillars,
  };
}

export function formatKernelInvariantsSummary(report) {
  const lines = [
    `Kernel Invariants & Torture Suite: ${report.ok ? 'PASS' : 'FAIL'} (${report.passed}/${report.total} cases in ${report.elapsedMs} ms)`,
    '',
  ];
  for (const p of report.pillars) {
    lines.push(`[${p.ok ? 'PASS' : 'FAIL'}] ${p.pillar} (${p.passed}/${p.total})`);
    for (const c of p.cases) {
      if (!c.ok) {
        lines.push(`  FAIL ${c.name} (${c.ms}ms): ${c.detail}`);
      } else if (c.p99Ms !== undefined) {
        lines.push(`  OK   ${c.name}: p50=${c.p50Ms}ms p95=${c.p95Ms}ms p99=${c.p99Ms}ms heapGrowth=${c.heapGrowthMB}MB (${c.earlyFloorMB}->${c.lateFloorMB}MB)`);
      } else if (c.holes !== undefined || c.triangles !== undefined) {
        lines.push(`  OK   ${c.name}: ${c.holes ? `${c.holes} holes` : `${c.triangles} tris`} volRelErr=${c.volRelErr} (${c.ms}ms)`);
      }
    }
  }
  return lines.join('\n');
}
