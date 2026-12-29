import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, CadPartError, massPropertiesOf, BrepError, brepMassProperties, booleanAnalytic, tessellateBrep } from '../dist/index.js';
import { sweepSolid } from '../dist/brep/sweep-solid.js';
import { trySmoothSweepSolid } from '../dist/features/smooth-sweep-solid.js';
import { weldPositions27 } from '../dist/core/spatial-vertex-welder.js';

const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const w = Math.SQRT1_2;
// A quarter circle of radius 20 about the origin in the XZ plane, from (20, 0, 0) up to (0, 0, 20).
const QUARTER = { degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[20, 0, 0], [20, 0, 20], [0, 0, 20]], weights: [1, w, 1] };
const LINE = { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [0, 0, 10]], weights: [1, 1] };

test('a circle swept along a quarter turn: a bent rod, its volume by Pappus (the area times the centre’s path)', () => {
  const part = evaluateCadPart(D([{ id: 's', kind: 'sketch', profile: 'circle', center: [50, 50], radius: 2 }, { id: 'w', kind: 'sweep-curve', sketch: 's', path: QUARTER }]));
  const o = part.outputs[0]; assert.deepEqual(checkBrep(o.brep).issues, []);
  const v = massPropertiesOf(o).volume, want = Math.PI * 4 * (Math.PI / 2 * 20);
  assert.ok(Math.abs(v - want) / want < 0.01, `${v} vs ${want}`);
  // It starts on the path's start, square to it: the start cap lies in the plane z = 0 round (20, 0).
  const box = o.brep.vertices.reduce((b, x) => ({ min: b.min.map((m, k) => Math.min(m, x.point[k])), max: b.max.map((m, k) => Math.max(m, x.point[k])) }), { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
  assert.ok(Math.abs(box.min[2]) < 1e-9 && Math.abs(box.max[0] - 22) < 0.01 && Math.abs(box.max[2] - 22) < 0.01, JSON.stringify(box));
});

test('a ring swept straight is a tube: its hole runs through; a closed path produces a hollow torus and a bad curve is refused', () => {
  const ring = { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2, holes: [[{ kind: 'arc', start: [1, 0], center: [0, 0], direction: 'ccw' }]] };
  const tube = evaluateCadPart(D([ring, { id: 'w', kind: 'sweep-curve', sketch: 's', path: LINE }])).outputs[0];
  const v = massPropertiesOf(tube).volume, want = Math.PI * 3 * 10;
  assert.ok(Math.abs(v - want) / want < 0.02, `${v} vs ${want}`);
  const closed = { degree: 2, knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4], controlPoints: [[10, 0, 0], [10, 10, 0], [0, 10, 0], [-10, 10, 0], [-10, 0, 0], [-10, -10, 0], [0, -10, 0], [10, -10, 0], [10, 0, 0]], weights: [1, w, 1, w, 1, w, 1, w, 1] };
  const closedRing = evaluateCadPart(D([ring, { id: 'w', kind: 'sweep-curve', sketch: 's', path: closed }])).outputs[0];
  assert.equal(closedRing.representation, 'curved');
  assert.equal(checkBrep(closedRing.brep, { strict: true }).valid, true);
  const vClosed = massPropertiesOf(closedRing).volume, wantClosed = Math.PI * 3 * (2 * Math.PI * 10);
  assert.ok(Math.abs(vClosed - wantClosed) / wantClosed < 1e-4, `${vClosed} vs ${wantClosed}`);
  assert.throws(() => evaluateCadPart(D([ring, { id: 'w', kind: 'sweep-curve', sketch: 's', path: { degree: 1, knots: [0, 1], controlPoints: [[0, 0, 0]], weights: [1] } }])), e => e instanceof CadPartError && e.code === 'INPUT');
});

test('a tight bend whose profile exceeds the path radius of curvature is refused instead of folding through itself', () => {
  // Circle radius 25 > arc radius 20 -> inner wall folds backward
  const bigCircle = { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 25 };
  assert.throws(
    () => evaluateCadPart(D([bigCircle, { id: 'w', kind: 'sweep-curve', sketch: 's', path: QUARTER }])),
    e => e instanceof CadPartError && e.code === 'GEOMETRY' && /bends too tightly/i.test(e.message),
  );
  // Rectangle 50x50 (half-diagonal ~35 > 20) along QUARTER arc is also refused
  const bigRect = { id: 'r', kind: 'sketch', profile: 'rectangle', min: [-25, -25], max: [25, 25] };
  assert.throws(
    () => evaluateCadPart(D([bigRect, { id: 'w', kind: 'sweep-curve', sketch: 'r', path: QUARTER }])),
    e => e instanceof CadPartError && e.code === 'GEOMETRY' && /bends too tightly/i.test(e.message),
  );
});

test('#5094: sweepSolid and trySmoothSweepSolid derive deterministic orthonormal frames when xAxis/yAxis are omitted', () => {
  const sq = [[-2, -2], [2, -2], [2, 2], [-2, 2]];
  const zLine = { id: 'z_line', kind: 'curve', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [0, 0, 25]], weights: [1, 1] };
  const xLine = { id: 'x_line', kind: 'curve', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [30, 0, 0]], weights: [1, 1] };
  const lCornerPath = { id: 'l_path', kind: 'curve', degree: 1, knots: [0, 0, 0.5, 1, 1], controlPoints: [[0, 0, 0], [0, 0, 20], [20, 0, 20]], weights: [1, 1, 1] };

  for (const [path, expectedVol] of [[zLine, 16 * 25], [xLine, 16 * 30]]) {
    const swept = sweepSolid({ id: 'sw_no_axes', outer: sq, path });
    assert.equal(checkBrep(swept).valid, true);
    const vol = brepMassProperties(swept, 1).volume;
    assert.ok(Math.abs(vol - expectedVol) / expectedVol < 1e-3, `expected ${expectedVol}, got ${vol}`);
  }

  const cornerSwept = sweepSolid({ id: 'sw_corner_no_axes', outer: sq, path: lCornerPath });
  assert.equal(checkBrep(cornerSwept).valid, true);
  assert.ok(brepMassProperties(cornerSwept, 1).volume > 500);

  const quarterArc = { id: 'q_arc', kind: 'curve', degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[20, 0, 0], [20, 0, 20], [0, 0, 20]], weights: [1, w, 1] };
  const smoothProfile = [
    { kind: 'line', start: [-1.5, -1.5] },
    { kind: 'line', start: [1.5, -1.5] },
    { kind: 'line', start: [1.5, 1.5] },
    { kind: 'line', start: [-1.5, 1.5] },
  ];
  const smoothBrep = trySmoothSweepSolid({ id: 'sm_no_axes', outer: smoothProfile, path: quarterArc });
  assert.ok(smoothBrep, 'trySmoothSweepSolid should succeed when xAxis/yAxis are omitted');
  assert.equal(checkBrep(smoothBrep, { strict: true }).valid, true);

  assert.throws(
    () => sweepSolid({ outer: sq, path: zLine, xAxis: [NaN, 0, 0] }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  assert.throws(
    () => sweepSolid({ outer: sq, path: null }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
});

test('#5093: sequential union of 4 curved hollow sweepSolid runners stays strictly manifold without degenerate 1-use STITCH_OPEN_EDGE', () => {
  const circlePts = (r, n = 12) => Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return [r * Math.cos(a), r * Math.sin(a)];
  });
  const makeRunner = (sx, i) => sweepSolid({
    outer: circlePts(9, 12),
    holes: [circlePts(6.5, 12)],
    path: {
      kind: 'curve',
      id: `run_p${i}`,
      degree: 3,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints: [
        [sx, 0, 4],
        [sx * 0.85, 0, 26],
        [sx * 0.3, 0, 44],
        [sx * 0.12, 0, 62],
      ],
      weights: [1, 1, 1, 1],
    },
    xAxis: [1, 0, 0],
    yAxis: [0, 1, 0],
    id: `run_${i}`,
  });

  const runners = [-45, -15, 15, 45].map((sx, i) => makeRunner(sx, i));
  const singleVols = runners.map(r => brepMassProperties(r, 1).volume);
  const sumVol = singleVols.reduce((a, b) => a + b, 0);
  let merged = runners[0];
  for (let i = 1; i < runners.length; i++) {
    merged = booleanAnalytic(merged, runners[i], 'union', { id: `run_u${i}` });
    const chk = checkBrep(merged, { strict: true });
    assert.equal(chk.valid, true, `#5093 union ${i} strict check failed: ${chk.issues.join('; ')}`);
    assert.equal(chk.counts.bodies, 1, `#5093 union ${i} bodies`);
    assert.ok(chk.counts.shells >= 1, `#5093 union ${i} shells`);
  }
  const finalVol = brepMassProperties(merged, 1).volume;
  assert.ok(finalVol > Math.max(...singleVols) && finalVol < sumVol, `#5093 merged volume ${finalVol} out of bounds (${Math.max(...singleVols)}..${sumVol})`);
});

test('#5417: closed non-planar 3D loop with R=5 corner fillet sweeps 8x6 cleanly with exact G1 arc transitions', () => {
  // Closed non-planar 4-corner loop (0,0,0)-(40,0,0)-(40,40,45)-(0,40,0) with R=5 arc fillet at (40,0,0)
  // Exact tangent points for R=5 at (40,0,0): pA=(35,0,0), pB=(40, 3.321819194, 3.737046593)
  const p0 = [0, 0, 0];
  const pA = [35, 0, 0];
  const pB = [40, 3.3218191941496, 3.7370465934183];
  const p2 = [40, 40, 45];
  const p3 = [0, 40, 0];
  // Quarter-circle rational cubic Bézier control points for 90° arc from pA to pB (tangent +X -> +[0, 0.66436, 0.74741])
  const k = (4 / 3) * Math.tan(Math.PI / 8) * 5;
  const c1 = [35 + k, 0, 0];
  const c2 = [40, pB[1] - k * (40 / Math.hypot(40, 45)), pB[2] - k * (45 / Math.hypot(40, 45))];
  const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const spans = [
    [p0, lerp3(p0, pA, 1 / 3), lerp3(p0, pA, 2 / 3), pA],
    [pA, c1, c2, pB],
    [pB, lerp3(pB, p2, 1 / 3), lerp3(pB, p2, 2 / 3), p2],
    [p2, lerp3(p2, p3, 1 / 3), lerp3(p2, p3, 2 / 3), p3],
    [p3, lerp3(p3, p0, 1 / 3), lerp3(p3, p0, 2 / 3), p0],
  ];
  const controlPoints = [spans[0][0]];
  const weights = [1];
  const knots = [0, 0, 0, 0];
  const lens = [35, 0.5 * Math.PI * 5, Math.hypot(0, 40 - pB[1], 45 - pB[2]), Math.hypot(40, 0, 45), 40];
  const totalL = lens.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (let i = 0; i < spans.length; i++) {
    controlPoints.push(spans[i][1], spans[i][2], spans[i][3]);
    weights.push(1, 1, 1);
    acc += lens[i];
    if (i === spans.length - 1) knots.push(1, 1, 1, 1);
    else { const u = acc / totalL; knots.push(u, u, u); }
  }
  const path = { kind: 'curve', id: 'loop5417', degree: 3, knots, controlPoints, weights };
  const brep = sweepSolid({
    id: 'swp5417',
    outer: [[-4, -3], [4, -3], [4, 3], [-4, 3]],
    xAxis: [0, 1, 0],
    yAxis: [0, 0, 1],
    path,
  });
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `#5417 closed filleted loop sweep strict check failed: ${chk.issues.join('; ')}`);
  const vol = brepMassProperties(brep, 1).volume;
  // Cross-section area = 8 * 6 = 48 mm², path length ≈ 198.27 mm -> Pappus volume ≈ 9517 mm³
  assert.ok(Math.abs(vol - 48 * totalL) / (48 * totalL) < 0.02, `expected sweep volume near ${(48 * totalL).toFixed(1)}, got ${vol.toFixed(1)}`);
});

test('#5689: multi-90° G1 rational line+arc hollow sweep stays watertight with exact annular volume down to tight bend_r', () => {
  const buildFilletedPath = (pts, bendR) => {
    const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const norm3 = a => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };
    const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    const spans = [];
    let cur = pts[0];
    let arcLen = 0;
    for (let i = 1; i < pts.length; i++) {
      const pCorner = pts[i];
      if (i === pts.length - 1) {
        const segL = Math.hypot(...sub3(pCorner, cur));
        spans.push({ p0: cur, p1: lerp3(cur, pCorner, 1 / 3), p2: lerp3(cur, pCorner, 2 / 3), p3: pCorner, w1: 1, w2: 1, spanWidth: segL });
        arcLen += segL;
        break;
      }
      const pNext = pts[i + 1];
      const uIn = norm3(sub3(pCorner, pts[i - 1]));
      const uOut = norm3(sub3(pNext, pCorner));
      const cosT = Math.max(-1, Math.min(1, dot3(uIn, uOut)));
      const theta = Math.acos(cosT);
      const setback = bendR * Math.tan(theta / 2);
      const tStart = [pCorner[0] - setback * uIn[0], pCorner[1] - setback * uIn[1], pCorner[2] - setback * uIn[2]];
      const tEnd = [pCorner[0] + setback * uOut[0], pCorner[1] + setback * uOut[1], pCorner[2] + setback * uOut[2]];
      const lineL = Math.hypot(...sub3(tStart, cur));
      spans.push({ p0: cur, p1: lerp3(cur, tStart, 1 / 3), p2: lerp3(cur, tStart, 2 / 3), p3: tStart, w1: 1, w2: 1, spanWidth: lineL });
      arcLen += lineL;
      const wq = Math.cos(theta / 2);
      const denom = 1 + 2 * wq;
      const wElev = denom / 3;
      spans.push({
        p0: tStart,
        p1: lerp3(tStart, pCorner, (2 * wq) / denom),
        p2: lerp3(tEnd, pCorner, (2 * wq) / denom),
        p3: tEnd,
        w1: wElev,
        w2: wElev,
        spanWidth: 2 * bendR * Math.sin(theta / 2),
      });
      arcLen += bendR * theta;
      cur = tEnd;
    }
    const totalW = spans.reduce((s, sp) => s + sp.spanWidth, 0);
    const controlPoints = [spans[0].p0];
    const weights = [1];
    const knots = [0, 0, 0, 0];
    let acc = 0;
    for (let i = 0; i < spans.length; i++) {
      const sp = spans[i];
      controlPoints.push(sp.p1, sp.p2, sp.p3);
      weights.push(sp.w1, sp.w2, 1);
      acc += sp.spanWidth;
      if (i === spans.length - 1) knots.push(1, 1, 1, 1);
      else { const u = acc / totalW; knots.push(u, u, u); }
    }
    return { path: { kind: 'curve', id: 'pipe_p', degree: 3, knots, controlPoints, weights }, arcLen };
  };

  const countMeshTopo = (mesh, tol) => {
    const { remap } = weldPositions27(mesh.positions, tol);
    const ec = new Map();
    let degenerate = 0;
    for (let t = 0; t < mesh.indices.length / 3; t++) {
      const a = remap[mesh.indices[t * 3]], b = remap[mesh.indices[t * 3 + 1]], c = remap[mesh.indices[t * 3 + 2]];
      if (a === b || b === c || c === a) { degenerate++; continue; }
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const k = u < v ? `${u}:${v}` : `${v}:${u}`;
        ec.set(k, (ec.get(k) ?? 0) + 1);
      }
    }
    let boundary = 0, nonManifold = 0;
    for (const cnt of ec.values()) { if (cnt === 1) boundary++; else if (cnt > 2) nonManifold++; }
    return { boundary, nonManifold, degenerate };
  };

  const pts = [[92, -212, 299], [92, -212, 427], [295, -212, 427], [295, 165, 427], [295, 165, 311], [219, 165, 311]];
  const outer = [{ kind: 'arc', start: [20, 0], end: [-20, 0], center: [0, 0], direction: 'ccw' }, { kind: 'arc', start: [-20, 0], end: [20, 0], center: [0, 0], direction: 'ccw' }];
  const inner = [{ kind: 'arc', start: [18, 0], end: [-18, 0], center: [0, 0], direction: 'ccw' }, { kind: 'arc', start: [-18, 0], end: [18, 0], center: [0, 0], direction: 'ccw' }];

  for (const bendR of [20.5, 21, 22, 24, 26, 28, 30]) {
    const { path, arcLen } = buildFilletedPath(pts, bendR);
    const brep = trySmoothSweepSolid({ id: `pipe_${String(bendR).replace('.', '_')}`, outer, holes: [inner], path });
    assert.ok(brep, `bend_r=${bendR} must skin smoothly`);
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `bend_r=${bendR} strict B-Rep failed`);
    const vol = brepMassProperties(brep, 1).volume;
    const expectedVol = Math.PI * (20 * 20 - 18 * 18) * arcLen;
    const relErr = Math.abs(vol - expectedVol) / expectedVol;
    assert.ok(relErr < 1e-5, `bend_r=${bendR} vol=${vol} vs exact=${expectedVol} (relErr=${relErr})`);
    const mesh = tessellateBrep(brep);
    for (const tol of [1e-4, 1e-5]) {
      const topo = countMeshTopo(mesh, tol);
      assert.deepEqual(topo, { boundary: 0, nonManifold: 0, degenerate: 0 }, `bend_r=${bendR} tol=${tol}: ${JSON.stringify(topo)}`);
    }
    let signedVol = 0;
    for (let t = 0; t < mesh.indices.length / 3; t++) {
      const i0 = mesh.indices[t * 3] * 3, i1 = mesh.indices[t * 3 + 1] * 3, i2 = mesh.indices[t * 3 + 2] * 3;
      const ax = mesh.positions[i0], ay = mesh.positions[i0 + 1], az = mesh.positions[i0 + 2];
      const bx = mesh.positions[i1], by = mesh.positions[i1 + 1], bz = mesh.positions[i1 + 2];
      const cx = mesh.positions[i2], cy = mesh.positions[i2 + 1], cz = mesh.positions[i2 + 2];
      signedVol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
    }
    assert.ok(signedVol > expectedVol * 0.98 && signedVol < expectedVol * 1.01, `bend_r=${bendR} signed mesh vol=${signedVol}`);
  }
});

test('#6212: sweepSolid preserves explicit 2D/3D profileOrigin offsets on smooth and C0-mitered paths while keeping omitted profileOrigin centered', () => {
  const boxOf = (brep) => brep.vertices.reduce(
    (b, v) => ({ min: b.min.map((m, k) => Math.min(m, v.point[k])), max: b.max.map((m, k) => Math.max(m, v.point[k])) }),
    { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] },
  );
  const offSq = [[10, -2], [14, -2], [14, 2], [10, 2]];
  const zLine = { kind: 'curve', id: 'z', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [0, 0, 30]], weights: [1, 1] };
  const lCorner = { kind: 'curve', id: 'lc', degree: 1, knots: [0, 0, 0.5, 1, 1], controlPoints: [[0, 0, 0], [0, 0, 30], [0, 30, 30]], weights: [1, 1, 1] };

  // 1. Omitted profileOrigin stays backward-compatibly centered at X in [-2, +2]
  const centered = sweepSolid({ id: 'c', outer: offSq, xAxis: [1, 0, 0], yAxis: [0, 1, 0], path: zLine, samples: 8 });
  const cBox = boxOf(centered);
  assert.ok(Math.abs(cBox.min[0] - (-2)) < 1e-6 && Math.abs(cBox.max[0] - 2) < 1e-6, JSON.stringify(cBox));

  // 2. Explicit profileOrigin preserves 2D offset X in [10, 14] on both smooth and C0-cornered mitered paths
  for (const [label, path] of [['straight', zLine], ['mitered_L', lCorner]]) {
    const sw = sweepSolid({
      id: `off_${label}`, outer: offSq, xAxis: [1, 0, 0], yAxis: [0, 1, 0], profileOrigin: [0, 0, 0], path, samples: 12,
    });
    assert.equal(checkBrep(sw).valid, true, `${label} must be valid B-Rep`);
    const b = boxOf(sw);
    assert.ok(Math.abs(b.min[0] - 10) < 1e-5 && Math.abs(b.max[0] - 14) < 1e-5, `${label} X=[${b.min[0]},${b.max[0]}]`);
  }

  // 3. Explicit 3D profileOrigin=[12, 0, 0] with centered 4x4 square shifts to X in [10, 14]
  const centeredSq = [[-2, -2], [2, -2], [2, 2], [-2, 2]];
  const sw3d = sweepSolid({
    id: 'off_3d', outer: centeredSq, xAxis: [1, 0, 0], yAxis: [0, 1, 0], profileOrigin: [12, 0, 0], path: zLine, samples: 8,
  });
  assert.equal(checkBrep(sw3d).valid, true);
  const b3d = boxOf(sw3d);
  assert.ok(Math.abs(b3d.min[0] - 10) < 1e-5 && Math.abs(b3d.max[0] - 14) < 1e-5, JSON.stringify(b3d));

  // 4. Reversed tangent T0=[0,0,-1] (flipY=true) keeps asymmetric Y offset [+5..+9] unmirrored
  const zNeg = { kind: 'curve', id: 'zn', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 30], [0, 0, 0]], weights: [1, 1] };
  const asymY = [[10, 5], [14, 5], [14, 9], [10, 9]];
  const swFlip = sweepSolid({
    id: 'off_flip', outer: asymY, xAxis: [1, 0, 0], yAxis: [0, 1, 0], profileOrigin: [0, 0, 30], path: zNeg, samples: 8,
  });
  assert.equal(checkBrep(swFlip).valid, true);
  const bFlip = boxOf(swFlip);
  assert.ok(Math.abs(bFlip.min[1] - 5) < 1e-5 && Math.abs(bFlip.max[1] - 9) < 1e-5, `expected Y in [5,9], got ${JSON.stringify(bFlip)}`);

  // 5. Non-finite profileOrigin throws coded BrepError('INPUT')
  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.throws(
      () => sweepSolid({ outer: centeredSq, xAxis: [1, 0, 0], yAxis: [0, 1, 0], profileOrigin: [0, bad, 0], path: zLine }),
      err => err instanceof BrepError && err.code === 'INPUT',
    );
  }
});
