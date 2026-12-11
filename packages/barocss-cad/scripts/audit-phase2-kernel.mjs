#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Phase 2 Kernel Exhaustive Audit Script (`packages/barocss-cad/scripts/audit-phase2-kernel.mjs`)
 *
 * Audits 3 core kernel pillars with strict B-Rep validation, analytical volume checks, and timing:
 *   Pillar 1 — 40-Geometry File Exchange Round-Trip Audit (STEP AP242, IGES 5.3, Binary STL)
 *   Pillar 2 — Adversarial Numerical Stress Audit (far-from-origin, coplanar/flush, grazing/tangent, ultra-thin, micro/macro)
 *   Pillar 3 — Surface & Sheet-Metal Kernel Audit (Patch, Ruled, Trim, Extend, Sew, Boundary Fill, Thicken + @barocss/cad-sheet)
 */
import { performance } from 'node:perf_hooks';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cad from '../dist/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

const SQRT1_2 = Math.SQRT1_2;

function evalPart(features) {
  return cad.evaluateCadPart({ ...cad.emptyCadPart(), features }).outputs.at(-1).brep;
}

function makeRoundedRectPath(L = 30, W = 20, r = 8) {
  return {
    kind: 'curve', id: 'rr', degree: 2,
    knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 8],
    controlPoints: [
      [0, 0, 0], [L / 2, 0, 0], [L, 0, 0],
      [L + r, 0, 0], [L + r, r, 0],
      [L + r, r + W / 2, 0], [L + r, r + W, 0],
      [L + r, 2 * r + W, 0], [L, 2 * r + W, 0],
      [L / 2, 2 * r + W, 0], [0, 2 * r + W, 0],
      [-r, 2 * r + W, 0], [-r, r + W, 0],
      [-r, r + W / 2, 0], [-r, r, 0],
      [-r, 0, 0], [0, 0, 0],
    ],
    weights: [1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1],
  };
}

function makeLLoopPath() {
  return {
    kind: 'curve', id: 'lloop', degree: 2,
    knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 12],
    controlPoints: [
      [0, 0, 0], [20, 0, 0], [40, 0, 0], [46, 0, 0], [46, 6, 0], [46, 13, 0], [46, 20, 0],
      [46, 26, 0], [40, 26, 0], [33, 26, 0], [26, 26, 0], [20, 26, 0], [20, 32, 0],
      [20, 36, 0], [20, 40, 0], [20, 46, 0], [14, 46, 0], [7, 46, 0], [0, 46, 0],
      [-6, 46, 0], [-6, 40, 0], [-6, 23, 0], [-6, 6, 0], [-6, 0, 0], [0, 0, 0],
    ],
    weights: [1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1],
  };
}

function makeBox(w, d, h, ox = 0, oy = 0, oz = 0, tag = 'bx') {
  return cad.brepFromPrismatic(
    cad.prismaticFromProfile({
      outer: [[ox, oy], [ox + w, oy], [ox + w, oy + d], [ox, oy + d]].map(start => ({ kind: 'line', start })),
      height: h, from: oz, tag,
    }),
    { id: tag },
  );
}

function makeCyl(r, h, cx = 0, cy = 0, oz = 0, tag = 'cy') {
  return cad.brepFromPrismatic(
    cad.prismaticFromProfile({
      outer: [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }],
      height: h, from: oz, tag,
    }),
    { id: tag },
  );
}

function stlVolume(flatVerts) {
  let vol6 = 0;
  for (let i = 0; i < flatVerts.length; i += 9) {
    const ax = flatVerts[i], ay = flatVerts[i + 1], az = flatVerts[i + 2];
    const bx = flatVerts[i + 3], by = flatVerts[i + 4], bz = flatVerts[i + 5];
    const cx = flatVerts[i + 6], cy = flatVerts[i + 7], cz = flatVerts[i + 8];
    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return Math.abs(vol6) / 6;
}

// ===========================================================================
// PILLAR 1: 40-Geometry File Exchange Round-Trip Audit (STEP, IGES, STL)
// ===========================================================================

function build40Geometries() {
  const circle = r => [{ kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' }];
  const quad = (a, b, c) => ({ kind: 'quadratic-bezier', controlPoints: [a, b, c] });
  const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(start => ({ kind: 'line', start }));

  const sphere = cad.revolveProfile({
    id: 'sp',
    profile: [{ kind: 'line', start: [0, -10] }, { kind: 'arc', start: [0, 10], center: [0, 0], direction: 'cw' }],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const cone = cad.revolveProfile({
    id: 'cn',
    profile: [[0, 0], [10, 0], [0, 20]].map(start => ({ kind: 'line', start })),
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const frustum = cad.revolveProfile({
    id: 'fr',
    profile: [[0, 0], [10, 0], [5, 20], [0, 20]].map(start => ({ kind: 'line', start })),
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const torus = cad.revolveProfile({
    id: 'tr',
    profile: [{ kind: 'arc', start: [13, 0], center: [10, 0], direction: 'ccw' }],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const ellipsoid = cad.transformBrep(sphere, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 2], offset: [0, 0, 0] });

  const geoms = [
    // --- Primitives (8) ---
    ['prim:box', () => makeBox(20, 15, 10)],
    ['prim:cylinder', () => makeCyl(10, 20)],
    ['prim:pointed-cone', () => cone],
    ['prim:frustum', () => frustum],
    ['prim:sphere', () => sphere],
    ['prim:torus', () => torus],
    ['prim:hex-prism', () => evalPart([
      {
        id: 'sk', kind: 'sketch', profile: 'polygon',
        points: Array.from({ length: 6 }, (_, i) => [10 * Math.cos(i * Math.PI / 3), 10 * Math.sin(i * Math.PI / 3)]),
      },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 15 },
    ])],
    ['prim:ellipsoid-1-1-2', () => ellipsoid],

    // --- 2D Curved Sketches Extruded (8) ---
    ['sketch:rounded-rect', () => evalPart([
      {
        id: 'sk', kind: 'sketch', profile: 'loop', segments: [
          { kind: 'line', start: [3, 0] },
          { kind: 'arc', start: [17, 0], center: [17, 3], direction: 'ccw' },
          { kind: 'line', start: [20, 3] },
          { kind: 'arc', start: [20, 11], center: [17, 11], direction: 'ccw' },
          { kind: 'line', start: [17, 14] },
          { kind: 'arc', start: [3, 14], center: [3, 11], direction: 'ccw' },
          { kind: 'line', start: [0, 11] },
          { kind: 'arc', start: [0, 3], center: [3, 3], direction: 'ccw' },
        ],
      },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 8 },
    ])],
    ['sketch:obround-slot', () => evalPart([
      {
        id: 'sk', kind: 'sketch', profile: 'loop', segments: [
          { kind: 'line', start: [0, -5] },
          { kind: 'arc', start: [20, -5], center: [20, 0], direction: 'ccw' },
          { kind: 'line', start: [20, 5] },
          { kind: 'arc', start: [0, 5], center: [0, 0], direction: 'ccw' },
        ],
      },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 6 },
    ])],
    ['sketch:l-bracket-2d', () => evalPart([
      {
        id: 'sk', kind: 'sketch', profile: 'loop',
        segments: [[0, 0], [30, 0], [30, 8], [8, 8], [8, 25], [0, 25]].map(start => ({ kind: 'line', start })),
      },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 10 },
    ])],
    ['sketch:tube-annulus', () => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'circle', radius: 12, center: [0, 0], holes: [circle(7)] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 20 },
    ])],
    ['sketch:plate-2holes', () => evalPart([
      {
        id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20],
        holes: [
          [{ kind: 'arc', start: [13, 10], center: [10, 10], direction: 'ccw' }],
          [{ kind: 'arc', start: [33, 10], center: [30, 10], direction: 'ccw' }],
        ],
      },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 5 },
    ])],
    ['sketch:ellipse', () => cad.loftSolid({
      id: 'ell_ex', name: 'ell_ex',
      sections: [
        { profile: { kind: 'ellipse', center: [0, 0], radii: [12, 8] }, z: 0 },
        { profile: { kind: 'ellipse', center: [0, 0], radii: [12, 8] }, z: 12 },
      ],
    }).brep],
    ['sketch:d-shape', () => evalPart([
      {
        id: 'sk', kind: 'sketch', profile: 'loop', segments: [
          { kind: 'line', start: [0, -8] },
          { kind: 'arc', start: [0, 8], center: [0, 0], direction: 'cw' },
        ],
      },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 10 },
    ])],
    ['sketch:draft-box', () => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 16] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 12, draft: 5 },
    ])],

    // --- Sweeps (6) ---
    ['sweep:90-elbow', () => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'circle', radius: 3, center: [0, 0] },
      { id: 'sw', kind: 'sweep', sketch: 'sk', path: [{ kind: 'straight', length: 12 }, { kind: 'bend', radius: 8, angle: 90, toward: 'x' }, { kind: 'straight', length: 12 }] },
    ])],
    ['sweep:s-bend', () => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'circle', radius: 2.5, center: [0, 0] },
      { id: 'sw', kind: 'sweep', sketch: 'sk', path: [{ kind: 'straight', length: 10 }, { kind: 'bend', radius: 7, angle: 90, toward: 'x' }, { kind: 'bend', radius: 7, angle: 90, toward: '-x' }, { kind: 'straight', length: 10 }] },
    ])],
    ['sweep:3d-two-bend', () => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'circle', radius: 2, center: [0, 0] },
      { id: 'sw', kind: 'sweep', sketch: 'sk', path: [{ kind: 'straight', length: 10 }, { kind: 'bend', radius: 7, angle: 90, toward: 'x' }, { kind: 'bend', radius: 7, angle: 90, toward: 'y' }, { kind: 'straight', length: 10 }] },
    ])],
    ['sweep:closed-rrect-analytic', () => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'circle', radius: 2, center: [0, 0] },
      { id: 'sw', kind: 'sweep-curve', sketch: 'sk', path: makeRoundedRectPath() },
    ])],
    ['sweep:closed-lloop-analytic', () => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'circle', radius: 2, center: [0, 0] },
      { id: 'sw', kind: 'sweep-curve', sketch: 'sk', path: makeLLoopPath() },
    ])],
    ['sweep:3d-arc-corner', () => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'circle', radius: 2.5, center: [0, 0] },
      {
        id: 'sw', kind: 'sweep-curve', sketch: 'sk',
        path: { kind: 'curve', id: 'ac', degree: 2, knots: [0, 0, 0, 1, 1, 2, 2, 2], controlPoints: [[12, 0, 0], [12, 12, 0], [0, 12, 0], [0, 12, 10], [0, 12, 20]], weights: [1, SQRT1_2, 1, 1, 1] },
      },
    ])],

    // --- Lofts (5) ---
    ['loft:rect-to-rect', () => cad.loftSolid({
      id: 'lrr', name: 'lrr',
      sections: [{ profile: rect(-10, -8, 10, 8), z: 0 }, { profile: rect(-6, -5, 6, 5), z: 18 }],
    }).brep],
    ['loft:circle-taper', () => cad.loftSolid({
      id: 'lct', name: 'lct',
      sections: [{ profile: circle(10), z: 0 }, { profile: circle(6), z: 20 }],
    }).brep],
    ['loft:3sec-smooth', () => cad.loftSolid({
      id: 'l3s', name: 'l3s', smooth: true,
      sections: [{ profile: circle(10), z: 0 }, { profile: circle(13), z: 12 }, { profile: circle(7), z: 24 }],
    }).brep],
    ['loft:3rail-single-wall', () => {
      const angs = [0, 2 * Math.PI / 3, 4 * Math.PI / 3];
      const mids = [13.5, 7.0, 12.5];
      return cad.loftSolid({
        id: 'l3r', name: 'l3r',
        sections: [{ profile: circle(10), z: 0 }, { profile: circle(8), z: 24 }],
        guides: angs.map((a, i) => quad([10 * Math.cos(a), 10 * Math.sin(a), 0], [mids[i] * Math.cos(a), mids[i] * Math.sin(a), 12], [8 * Math.cos(a), 8 * Math.sin(a), 24])),
      }).brep;
    }],
    ['loft:4rail-elliptic', () => {
      const angs = [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2];
      const mids = [14, 7.5, 13, 8];
      return cad.loftSolid({
        id: 'l4r', name: 'l4r',
        sections: [{ profile: { kind: 'ellipse', center: [0, 0], radii: [12, 10] }, z: 0 }, { profile: circle(8), z: 26 }],
        guides: angs.map((a, i) => quad([12 * Math.cos(a), 10 * Math.sin(a), 0], [mids[i] * Math.cos(a), mids[i] * Math.sin(a), 13], [8 * Math.cos(a), 8 * Math.sin(a), 26])),
      }).brep;
    }],

    // --- Booleans (6) ---
    ['bool:box-minus-cyl', () => cad.booleanAnalytic(makeBox(20, 20, 12, -10, -10, 0, 'b'), makeCyl(5, 16, 0, 0, -2, 'c'), 'difference', { id: 'bmc' })],
    ['bool:box-blind-pocket', () => cad.booleanAnalytic(makeBox(24, 24, 14, -12, -12, 0, 'b'), makeBox(12, 12, 10, -6, -6, 6, 'p'), 'difference', { id: 'bbp' })],
    ['bool:cyl-cyl-tee', () => {
      const main = makeCyl(6, 30, 0, 0, -15, 'm');
      const branch = cad.transformBrep(makeCyl(4, 18, 0, 0, 0, 'br'), { matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0], offset: [0, 0, 0] });
      return cad.booleanAnalytic(main, branch, 'union', { id: 'tee' });
    }],
    ['bool:box-box-l', () => cad.booleanAnalytic(makeBox(20, 10, 10, 0, 0, 0, 'b1'), makeBox(10, 20, 10, 0, 0, 0, 'b2'), 'union', { id: 'bbl' })],
    ['bool:box-intersect-sphere', () => cad.booleanAnalytic(makeBox(16, 16, 16, -8, -8, -8, 'b'), sphere, 'intersection', { id: 'bis' })],
    ['bool:lloop-minus-box', () => {
      const l = evalPart([{ id: 'sk', kind: 'sketch', profile: 'circle', radius: 2, center: [0, 0] }, { id: 'sw', kind: 'sweep-curve', sketch: 'sk', path: makeLLoopPath() }]);
      return cad.booleanAnalytic(l, makeBox(10, 10, 10, 10, -5, -5, 'c'), 'difference', { id: 'lmb' });
    }],

    // --- Finished / Shelled / Domed (7) ---
    ['fin:filleted-box-12e', () => {
      const b = makeBox(20, 16, 12);
      return cad.finishBrepEdges(b, b.edges.map(e => e.name), 2, 'fillet', 'f12');
    }],
    ['fin:chamfered-box-top', () => {
      const b = makeBox(20, 16, 12);
      return cad.finishBrepEdges(b, b.edges.filter(e => e.name.includes('top')).map(e => e.name), 2, 'chamfer', 'ch4');
    }],
    ['fin:pointed-cone-chamfer', () => {
      const rim = cone.edges.find(e => e.name.includes('side0') && e.name.includes('side1')).name;
      return cad.finishBrepEdges(cone, [rim], 1.5, 'chamfer', 'cc');
    }],
    ['fin:shelled-box-open', () => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 16] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 12 },
      { id: 'sh', kind: 'shell', target: 'ex', open: ['ex.top'], thickness: 2 },
    ])],
    ['fin:shelled-box-hollow', () => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 16] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 12 },
      { id: 'sh', kind: 'shell', target: 'ex', open: [], thickness: 2 },
    ])],
    ['fin:shelled-cylinder', () => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'circle', radius: 10, center: [0, 0] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 20 },
      { id: 'sh', kind: 'shell', target: 'ex', open: ['ex.top'], thickness: 2 },
    ])],
    ['fin:shelled-ellipsoid-hollow', () => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'loop', segments: [{ kind: 'line', start: [0, -10] }, { kind: 'arc', start: [0, 10], center: [0, 0], direction: 'cw' }] },
      { id: 'sp', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 },
      { id: 'sc', kind: 'scale', target: 'sp', factor: 1, scaleX: 1, scaleY: 1, scaleZ: 2 },
      { id: 'sh', kind: 'shell', target: 'sc', open: [], thickness: 1.5 },
    ])],
  ];
  return geoms;
}

function runPillar1Exchange() {
  const geoms = build40Geometries();
  const rows = [];
  for (const [name, buildFn] of geoms) {
    const row = { name, build: 'OK', step: 'PASS', iges: 'PASS', stl: 'PASS', notes: [] };
    let brep;
    let srcVol = 0;
    try {
      brep = buildFn();
      const srcChk = cad.checkBrep(brep, { strict: true });
      if (!srcChk.valid) {
        row.build = `INVALID: ${srcChk.issues[0]}`;
        rows.push(row);
        continue;
      }
      srcVol = cad.brepMassProperties(brep, 1).volume;
    } catch (e) {
      row.build = `ERR: ${e.message}`;
      rows.push(row);
      continue;
    }

    // 1. STEP AP242 roundtrip
    try {
      const t0 = performance.now();
      const stp = cad.exportStep(brep, { name });
      const imp = cad.importStep(stp);
      const chk = cad.checkBrep(imp, { strict: true });
      const impVol = cad.brepMassProperties(imp, 1).volume;
      const relErr = Math.abs(impVol - srcVol) / Math.max(1e-9, srcVol);
      const ms = Math.round(performance.now() - t0);
      if (!chk.valid) {
        row.step = `INVALID(${chk.issues[0]})`;
      } else if (relErr >= 1e-3) {
        row.step = `VOL_DRIFT(${(relErr * 100).toFixed(3)}%)`;
      } else if (imp.faces.length !== brep.faces.length) {
        row.step = `PASS_FACEDELTA(${brep.faces.length}->${imp.faces.length}, ${ms}ms)`;
      } else {
        row.step = `PASS(${ms}ms)`;
      }
    } catch (e) {
      row.step = `FAIL(${e.message.slice(0, 90)})`;
    }

    // 2. IGES 5.3 roundtrip (NURBS surfaces batched in <=16 per model per IGES writer limit)
    try {
      const t0 = performance.now();
      const nurbsSurfs = brep.faces.filter(f => f.surface.kind === 'surface').map((f, idx) => ({ ...f.surface, id: `s${idx}` }));
      if (nurbsSurfs.length === 0) {
        row.iges = 'SKIP(faceted)';
      } else {
        let importedCount = 0;
        let unsupportedCount = 0;
        for (let off = 0; off < nurbsSurfs.length; off += 16) {
          const chunk = nurbsSurfs.slice(off, off + 16);
          const { iges } = cad.exportIGES({ version: 0, name: name.replace(/[^A-Za-z0-9_]/g, '_'), lengthUnit: 'mm', objects: chunk }, chunk.map(s => s.id));
          const gen = cad.importGeneralIGES(iges);
          importedCount += (gen.surfaces ?? []).length;
          unsupportedCount += (gen.unsupportedEntities ?? []).length;
        }
        const ms = Math.round(performance.now() - t0);
        if (unsupportedCount > 0) {
          row.iges = `UNSUPPORTED(${unsupportedCount})`;
        } else if (importedCount < nurbsSurfs.length) {
          row.iges = `SURF_DROP(${nurbsSurfs.length}->${importedCount})`;
        } else {
          row.iges = `PASS(${importedCount}s, ${ms}ms)`;
        }
      }
    } catch (e) {
      row.iges = `FAIL(${e.message.slice(0, 90)})`;
    }

    // 3. Binary STL roundtrip + volume verification
    try {
      const t0 = performance.now();
      const mesh = cad.tessellateBrep(brep);
      const stlBytes = cad.encodeBinaryStl(mesh.positions, mesh.indices, name);
      const flatVerts = cad.readStl(stlBytes);
      const triCount = Math.floor(flatVerts.length / 9);
      const sVol = stlVolume(flatVerts);
      const relErr = Math.abs(sVol - srcVol) / Math.max(1e-9, srcVol);
      const ms = Math.round(performance.now() - t0);
      if (triCount < 4) {
        row.stl = `DEGEN_TRIS(${triCount})`;
      } else if (relErr >= 0.03) {
        row.stl = `VOL_DRIFT(${(relErr * 100).toFixed(2)}%)`;
      } else {
        row.stl = `PASS(${triCount}t, ${(relErr * 100).toFixed(2)}%, ${ms}ms)`;
      }
    } catch (e) {
      row.stl = `FAIL(${e.message.slice(0, 90)})`;
    }
    rows.push(row);
  }
  return rows;
}

// ===========================================================================
// PILLAR 2: Adversarial Numerical Stress Audit (18 cases)
// ===========================================================================

function runPillar2Stress() {
  const far = { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [100000, -200000, 50000] };
  const cases = [
    ['far:bool-union-100km', () => {
      const a = cad.transformBrep(makeBox(20, 20, 20, 0, 0, 0, 'a'), far);
      const b = cad.transformBrep(makeBox(20, 20, 20, 10, 0, 0, 'b'), far);
      return cad.booleanAnalytic(a, b, 'union', { id: 'fu' });
    }],
    ['far:bool-diff-100km', () => {
      const a = cad.transformBrep(makeBox(20, 20, 20, 0, 0, 0, 'a'), far);
      const c = cad.transformBrep(makeCyl(5, 30, 10, 10, -5, 'c'), far);
      return cad.booleanAnalytic(a, c, 'difference', { id: 'fd' });
    }],
    ['far:fillet-12e-100km', () => {
      const a = cad.transformBrep(makeBox(20, 16, 12, 0, 0, 0, 'a'), far);
      return cad.finishBrepEdges(a, a.edges.map(e => e.name), 2, 'fillet', 'ff');
    }],
    ['far:shell-hollow-100km', () => {
      const a = cad.transformBrep(makeBox(20, 16, 12, 0, 0, 0, 'a'), far);
      return cad.generalShell(a, 2, new Set(), 'fs');
    }],
    ['far:hollow-fillet-12e-30827', () => {
      const h = evalPart([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [0.6, 0.4] },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: 0.25 },
        { id: 'sh', kind: 'shell', target: 'ex', open: [], thickness: 0.03 },
      ]);
      const m = cad.transformBrep(h, far);
      const outerFaces = new Set(m.shells[0].faces);
      const l2f = new Map(); for (const f of m.faces) for (const l of f.loops) l2f.set(l, f.id);
      const eids = new Set(); for (const co of m.coedges) if (outerFaces.has(l2f.get(co.loop))) eids.add(co.edge);
      const res = cad.finishBrepEdges(m, m.edges.filter(e => eids.has(e.id)).map(e => e.name), 0.05, 'fillet', 'f');
      if (res.shells.length !== 2) throw new Error(`cavity lost: shells=${res.shells.length}`);
      return res;
    }],
    ['coplanar:flush-box-union', () => cad.booleanAnalytic(makeBox(20, 20, 10, 0, 0, 0, 'a'), makeBox(15, 20, 10, 10, 0, 0, 'b'), 'union', { id: 'cu' })],
    ['coplanar:flush-box-diff', () => cad.booleanAnalytic(makeBox(20, 20, 10, 0, 0, 0, 'a'), makeBox(10, 10, 10, 10, 0, 0, 'b'), 'difference', { id: 'cd' })],
    ['coplanar:cyl-on-box-union', () => cad.booleanAnalytic(makeBox(20, 20, 10, -10, -10, 0, 'a'), makeCyl(6, 15, 0, 0, 10, 'c'), 'union', { id: 'ccb' })],
    ['coplanar:box-intersect-flush', () => cad.booleanAnalytic(makeBox(20, 20, 10, 0, 0, 0, 'a'), makeBox(20, 20, 10, 10, 0, 0, 'b'), 'intersection', { id: 'ci' })],
    ['grazing:tangent-cyl-box-union', () => cad.booleanAnalytic(makeBox(20, 20, 10, 0, -10, 0, 'a'), makeCyl(5, 10, 5, 0, 0, 'c'), 'union', { id: 'gtu' })],
    ['grazing:tangent-cyl-box-cut', () => cad.booleanAnalytic(makeBox(20, 20, 10, 0, -10, 0, 'a'), makeCyl(5, 14, 5, 0, -2, 'c'), 'difference', { id: 'gtc' })],
    ['grazing:tangent-cyl-cyl-union', () => cad.booleanAnalytic(makeCyl(5, 12, 0, 0, 0, 'c1'), makeCyl(5, 12, 10, 0, 0, 'c2'), 'union', { id: 'gccu' })],
    ['grazing:overlap-cyl-cyl-cut', () => cad.booleanAnalytic(makeCyl(10, 12, 0, 0, 0, 'c1'), makeCyl(5, 14, 5, 0, -1, 'c2'), 'difference', { id: 'gccc' })],
    ['thin:0.1mm-box-shell', () => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 10 },
      { id: 'sh', kind: 'shell', target: 'ex', open: ['ex.top'], thickness: 0.1 },
    ])],
    ['thin:0.1mm-box-shell-fillet', () => {
      const sh = evalPart([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: 10 },
        { id: 'sh', kind: 'shell', target: 'ex', open: ['ex.top'], thickness: 0.1 },
      ]);
      const e = sh.edges.find(x => x.name && x.name.includes('ex.bottom') && x.name.includes('ex.side0')).name;
      return cad.finishBrepEdges(sh, [e], 0.04, 'fillet', 'tf');
    }],
    ['thin:0.1mm-cyl-shell', () => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'circle', radius: 10, center: [0, 0] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 15 },
      { id: 'sh', kind: 'shell', target: 'ex', open: ['ex.top'], thickness: 0.1 },
    ])],
    ['scale:micro-0.5mm-bool-fillet', () => {
      const b = makeBox(0.5, 0.4, 0.3, 0, 0, 0, 'mb');
      const c = makeCyl(0.1, 0.5, 0.25, 0.2, -0.1, 'mc');
      const cut = cad.booleanAnalytic(b, c, 'difference', { id: 'md' });
      const e = cut.edges.find(x => x.name && x.name.includes('mb.top') && x.name.includes('mb.side0')).name;
      return cad.finishBrepEdges(cut, [e], 0.04, 'fillet', 'mf');
    }],
    ['scale:macro-5000mm-bool-fillet-shell', () => {
      const b = makeBox(5000, 4000, 3000, 0, 0, 0, 'Mb');
      const sh = cad.generalShell(b, 150, new Set(['Mb.top']), 'Ms');
      const e = sh.edges.find(x => x.name && x.name.includes('Mb.bottom') && x.name.includes('Mb.side0')).name;
      return cad.finishBrepEdges(sh, [e], 60, 'fillet', 'Mf');
    }],
  ];

  const results = [];
  for (const [name, fn] of cases) {
    const t0 = performance.now();
    try {
      const brep = fn();
      const chk = cad.checkBrep(brep, { strict: true });
      const ms = Math.round(performance.now() - t0);
      if (!chk.valid) {
        results.push({ name, status: 'INVALID_BREP', ms, detail: chk.issues[0] });
      } else {
        const vol = cad.brepMassProperties(brep, 1).volume;
        results.push({ name, status: vol > 0 ? 'PASS' : 'ZERO_VOL', ms, detail: `vol=${vol.toPrecision(6)}, shells=${brep.shells.length}` });
      }
    } catch (e) {
      const ms = Math.round(performance.now() - t0);
      const isExpectedRefusal = /CAPABILITY|PARAMETER|GEOMETRY/.test(String(e.code ?? '')) && /tangent|touch|overlap|non-manifold|not supported/i.test(e.message);
      results.push({ name, status: isExpectedRefusal ? 'REFUSAL' : 'FAIL', ms, detail: `${e.code ?? 'ERR'}: ${e.message.slice(0, 110)}` });
    }
  }
  return results;
}

// ===========================================================================
// PILLAR 3: Surface Ops (12) & Sheet-Metal Kernel Audit (10)
// ===========================================================================

function runPillar3SurfaceAndSheet() {
  const line = (id, a, b) => ({ kind: 'curve', id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [a, b], weights: [1, 1] });
  const quad = (id, a, m, b) => ({ kind: 'curve', id, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [a, m, b], weights: [1, 1, 1] });

  const surfCases = [
    ['surf:patch-planar', () => cad.surfacePatch({
      id: 'sp1',
      curves: [line('b0', [0, 0, 0], [20, 0, 0]), line('b1', [20, 0, 0], [20, 15, 0]), line('b2', [20, 15, 0], [0, 15, 0]), line('b3', [0, 15, 0], [0, 0, 0])],
    }).brep],
    ['surf:patch-curved-4edge', () => cad.surfacePatch({
      id: 'sp2',
      curves: [
        quad('b0', [0, 0, 0], [10, 0, 4], [20, 0, 0]),
        quad('b1', [20, 0, 0], [20, 10, -3], [20, 20, 0]),
        quad('b2', [20, 20, 0], [10, 20, 4], [0, 20, 0]),
        quad('b3', [0, 20, 0], [0, 10, -3], [0, 0, 0]),
      ],
    }).brep],
    ['surf:ruled-planar', () => cad.ruledSurface({
      id: 'rs1', curves: [line('a', [0, 0, 0], [20, 0, 0])], length: 15, directionMode: 'vector', direction: [0, 1, 0],
    }).brep],
    ['surf:ruled-curved', () => cad.ruledSurface({
      id: 'rs2', curves: [quad('a', [0, 0, 0], [10, 0, 5], [20, 0, 0])], length: 15, directionMode: 'vector', direction: [0, 1, 0],
    }).brep],
    ['surf:trim-planar', () => {
      const sheet = cad.surfacePatch({
        id: 'st1',
        curves: [line('b0', [0, 0, 0], [20, 0, 0]), line('b1', [20, 0, 0], [20, 20, 0]), line('b2', [20, 20, 0], [0, 20, 0]), line('b3', [0, 20, 0], [0, 0, 0])],
      }).brep;
      return cad.trimSurfaceSheet({ id: 'tr1', target: sheet, tool: { kind: 'plane', origin: [10, 0, 0], normal: [1, 0, 0] }, keep: 'negative' }).brep;
    }],
    ['surf:trim-curved', () => {
      const sheet = cad.loftSurfaceSheet({
        id: 'sl1',
        sections: [[quad('c0', [0, 0, 0], [10, 0, 4], [20, 0, 0])], [quad('c1', [0, 20, 0], [10, 20, 4], [20, 20, 0])]],
      }).brep;
      return cad.trimSurfaceSheet({ id: 'tr2', target: sheet, tool: { kind: 'plane', origin: [0, 10, 0], normal: [0, 1, 0] }, keep: 'negative' }).brep;
    }],
    ['surf:extend-planar', () => {
      const sheet = cad.surfacePatch({
        id: 'se1',
        curves: [line('b0', [0, 0, 0], [20, 0, 0]), line('b1', [20, 0, 0], [20, 15, 0]), line('b2', [20, 15, 0], [0, 15, 0]), line('b3', [0, 15, 0], [0, 0, 0])],
      }).brep;
      return cad.extendSurfaceSheet({ id: 'ex1', brep: sheet, side: 'u-max', distance: 8, mode: 'linear' }).brep;
    }],
    ['surf:extend-curved', () => {
      const sheet = cad.loftSurfaceSheet({
        id: 'se2',
        sections: [[quad('c0', [0, 0, 0], [10, 0, 4], [20, 0, 0])], [quad('c1', [0, 20, 0], [10, 20, 4], [20, 20, 0])]],
      }).brep;
      return cad.extendSurfaceSheet({ id: 'ex2', brep: sheet, side: 'v-max', distance: 6, mode: 'linear' }).brep;
    }],
    ['surf:sew-6face-box', () => {
      const quadSurf = (id, p00, p10, p11, p01) => ({
        kind: 'surface', id, degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
        controlPoints: [[p00, p01], [p10, p11]], weights: [[1, 1], [1, 1]],
      });
      const surfaces = [
        quadSurf('f0', [0, 0, 0], [0, 10, 0], [10, 10, 0], [10, 0, 0]),
        quadSurf('f1', [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]),
        quadSurf('f2', [0, 0, 0], [10, 0, 0], [10, 0, 10], [0, 0, 10]),
        quadSurf('f3', [10, 0, 0], [10, 10, 0], [10, 10, 10], [10, 0, 10]),
        quadSurf('f4', [10, 10, 0], [0, 10, 0], [0, 10, 10], [10, 10, 10]),
        quadSurf('f5', [0, 10, 0], [0, 0, 0], [0, 0, 10], [0, 10, 10]),
      ];
      return cad.sewSolid({ id: 'sew_box', surfaces });
    }],
    ['surf:boundary-fill-box', () => {
      const planes = [
        { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, -1] }, { kind: 'plane', origin: [0, 0, 10], normal: [0, 0, 1] },
        { kind: 'plane', origin: [0, 0, 0], normal: [-1, 0, 0] }, { kind: 'plane', origin: [12, 0, 0], normal: [1, 0, 0] },
        { kind: 'plane', origin: [0, 0, 0], normal: [0, -1, 0] }, { kind: 'plane', origin: [0, 14, 0], normal: [0, 1, 0] },
      ];
      return cad.boundaryFillSolid(planes, 'largest', { id: 'bf1' }).brep;
    }],
    ['surf:thicken-planar', () => {
      const sheet = cad.surfacePatch({
        id: 'tp1',
        curves: [line('b0', [0, 0, 0], [20, 0, 0]), line('b1', [20, 0, 0], [20, 15, 0]), line('b2', [20, 15, 0], [0, 15, 0]), line('b3', [0, 15, 0], [0, 0, 0])],
      }).brep;
      return cad.thickenSolid({ id: 'th1', surface: sheet.faces[0].surface, thickness: 2, side: 'normal' });
    }],
    ['surf:thicken-curved-loft', () => {
      const sheet = cad.loftSurfaceSheet({
        id: 'tc1',
        sections: [[quad('c0', [0, 0, 0], [10, 0, 4], [20, 0, 0])], [quad('c1', [0, 20, 0], [10, 20, 4], [20, 20, 0])]],
      }).brep;
      return cad.thickenSolid({ id: 'th2', surface: sheet.faces[0].surface, thickness: 1.5, side: 'normal' });
    }],
  ];

  const surfResults = [];
  for (const [name, fn] of surfCases) {
    const t0 = performance.now();
    try {
      const brep = fn();
      const chk = cad.checkBrep(brep, { strict: true });
      const ms = Math.round(performance.now() - t0);
      surfResults.push({
        name,
        status: chk.valid ? 'PASS' : 'INVALID_BREP',
        ms,
        detail: chk.valid ? `faces=${brep.faces.length}, bodies=${brep.bodies.length}` : chk.issues[0],
      });
    } catch (e) {
      surfResults.push({ name, status: 'FAIL', ms: Math.round(performance.now() - t0), detail: `${e.code ?? 'ERR'}: ${e.message.slice(0, 110)}` });
    }
  }

  // Sheet-Metal audit runs via esbuild-bundled snippet against @barocss/cad-sheet in workspace.
  const sheetSrc = `
import { performance } from 'node:perf_hooks';
import { evaluateCadPart, checkBrep, emptyCadPart, parseDxf, writeDxf } from './packages/barocss-cad/src/index.ts';
import { registerCadSheetOperations, flatPatternOf, flatPatternDxf } from './packages/barocss-cad-sheet/src/index.ts';
registerCadSheetOperations();

const plate = [
  { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
  { id: 'b', kind: 'sheet-base', sketch: 's', thickness: 2, bendRadius: 2, kFactor: 0.44 },
];
const f1EndEdge = 'f1.leg.outer|f1.tip';
const cases = [
  ['sheet:base-flange', plate, 0],
  ['sheet:flange-90', [...plate, { id: 'f1', kind: 'sheet-flange', target: 'b', edge: 'b.side1|b.top', length: 20, angle: 90 }], 1],
  ['sheet:flange-acute-45', [...plate, { id: 'f1', kind: 'sheet-flange', target: 'b', edge: 'b.side1|b.top', length: 20, angle: 45 }], 1],
  ['sheet:flange-obtuse-135', [...plate, { id: 'f1', kind: 'sheet-flange', target: 'b', edge: 'b.side1|b.top', length: 20, angle: 135 }], 1],
  ['sheet:flange-return-z', [
    ...plate,
    { id: 'f1', kind: 'sheet-flange', target: 'b', edge: 'b.side1|b.top', length: 20, angle: 90 },
    { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: f1EndEdge, length: 15, angle: 90, flip: true },
  ], 2],
  ['sheet:flange-adjacent-miter', [
    ...plate,
    { id: 'f1', kind: 'sheet-flange', target: 'b', edge: 'b.side0|b.top', length: 20, angle: 90 },
    { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'b.side1|b.top', length: 20, angle: 90 },
  ], 2],
  ['sheet:hem-closed', [...plate, { id: 'h1', kind: 'sheet-hem', target: 'b', edge: 'b.side1|b.top', style: 'closed', length: 10 }], 1],
  ['sheet:hem-open', [...plate, { id: 'h1', kind: 'sheet-hem', target: 'b', edge: 'b.side1|b.top', style: 'open', length: 10, gap: 2 }], 1],
  ['sheet:jog-90', [...plate, { id: 'j1', kind: 'sheet-jog', target: 'b', edge: 'b.side0|b.top', offset: 12, length: 15, angle: 90 }], 2],
  ['sheet:flange-plus-flat-cutout', [
    ...plate,
    { id: 'f1', kind: 'sheet-flange', target: 'b', edge: 'b.side1|b.top', length: 25, angle: 90 },
    { id: 'fc', kind: 'sheet-flat-cut', target: 'f1', cut: { kind: 'circle', center: [40, 25], radius: 6 } },
  ], 1],
];

const out = [];
for (const [name, features, expectedBends] of cases) {
  const t0 = performance.now();
  try {
    const snap = evaluateCadPart({ ...emptyCadPart(), features });
    const res = snap.outputs.at(-1);
    const chk = checkBrep(res.brep, { strict: true });
    const flat = flatPatternOf(res);
    const dxfDoc = flatPatternDxf(flat);
    const dxfText = writeDxf(dxfDoc, { version: 'AC1015' }).text;
    const parsed = parseDxf(dxfText);
    const ms = Math.round(performance.now() - t0);
    if (!chk.valid) {
      out.push({ name, status: 'INVALID_BREP', ms, detail: chk.issues[0] });
    } else if (flat.bends.length < expectedBends) {
      out.push({ name, status: 'BEND_MISS', ms, detail: 'bends=' + flat.bends.length + ' < ' + expectedBends });
    } else if (!parsed.document.entities.length) {
      out.push({ name, status: 'EMPTY_DXF', ms, detail: '0 entities' });
    } else {
      out.push({ name, status: 'PASS', ms, detail: 'bends=' + flat.bends.length + ', dxfEnts=' + parsed.document.entities.length });
    }
  } catch (e) {
    out.push({ name, status: 'FAIL', ms: Math.round(performance.now() - t0), detail: (e.code || 'ERR') + ': ' + String(e.message).slice(0, 110) });
  }
}
console.log(JSON.stringify(out));
`;
  let sheetResults = [];
  try {
    const tmpBundle = path.join('/tmp', `audit-sheet-${process.pid}.mjs`);
    const esbuildPath = path.join(repoRoot, 'node_modules/esbuild/bin/esbuild');
    execFileSync(esbuildPath, ['--bundle', '--platform=node', '--format=esm', '--loader=ts', `--outfile=${tmpBundle}`], {
      cwd: repoRoot,
      input: sheetSrc,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout = execFileSync(process.execPath, [tmpBundle], { cwd: repoRoot, encoding: 'utf8' });
    fs.rmSync(tmpBundle, { force: true });
    sheetResults = JSON.parse(stdout.trim());
  } catch (e) {
    sheetResults = [{ name: 'sheet:harness', status: 'FAIL', ms: 0, detail: String(e.stderr ?? e.message).slice(0, 200) }];
  }

  return { surfResults, sheetResults };
}

// ===========================================================================
// RUN & REPORT
// ===========================================================================

const tStart = performance.now();
const p1 = runPillar1Exchange();
const p2 = runPillar2Stress();
const { surfResults, sheetResults } = runPillar3SurfaceAndSheet();
const totalSec = ((performance.now() - tStart) / 1000).toFixed(2);

const countOk = (arr, fn) => arr.filter(fn).length;
const p1BuildOk = countOk(p1, r => r.build === 'OK');
const p1StepOk = countOk(p1, r => r.step.startsWith('PASS'));
const p1IgesOk = countOk(p1, r => r.iges.startsWith('PASS'));
const p1StlOk = countOk(p1, r => r.stl.startsWith('PASS'));
const p2Pass = countOk(p2, r => r.status === 'PASS');
const p2Refusal = countOk(p2, r => r.status === 'REFUSAL');
const p2Fail = countOk(p2, r => r.status !== 'PASS' && r.status !== 'REFUSAL');
const surfPass = countOk(surfResults, r => r.status === 'PASS');
const sheetPass = countOk(sheetResults, r => r.status === 'PASS');

console.log(`\n=== PHASE 2 KERNEL EXHAUSTIVE AUDIT (${totalSec}s) ===`);
console.log(`Pillar 1 (40-Geom Exchange): Build ${p1BuildOk}/${p1.length} | STEP ${p1StepOk}/${p1.length} | IGES ${p1IgesOk}/${p1.length} | STL ${p1StlOk}/${p1.length}`);
console.log(`Pillar 2 (18 Stress Cases):  PASS ${p2Pass}/${p2.length} | Typed Refusal ${p2Refusal} | FAIL/INVALID ${p2Fail}`);
console.log(`Pillar 3a (12 Surface Ops):  PASS ${surfPass}/${surfResults.length}`);
console.log(`Pillar 3b (10 Sheet-Metal):  PASS ${sheetPass}/${sheetResults.length}`);

console.log('\n--- Pillar 1 Non-PASS Details ---');
for (const r of p1) {
  if (r.build !== 'OK' || !r.step.startsWith('PASS') || !r.iges.startsWith('PASS') || !r.stl.startsWith('PASS')) {
    console.log(`  ${r.name}: build=${r.build} | step=${r.step} | iges=${r.iges} | stl=${r.stl}`);
  }
}

console.log('\n--- Pillar 2 Stress Results ---');
for (const r of p2) console.log(`  [${r.status}] ${r.name} (${r.ms}ms) ${r.detail}`);

console.log('\n--- Pillar 3a Surface Ops Results ---');
for (const r of surfResults) console.log(`  [${r.status}] ${r.name} (${r.ms}ms) ${r.detail}`);

console.log('\n--- Pillar 3b Sheet-Metal Results ---');
for (const r of sheetResults) console.log(`  [${r.status}] ${r.name} (${r.ms}ms) ${r.detail}`);
