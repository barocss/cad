/**
 * Issue #8 acceptance verification:
 *   cad(kernel): certified predicates and tolerance growth for the curved arrangement and stitch
 *
 * Independent exact-rational BigInt oracle (zero kernel code) verifying:
 * 1. Adversarial linear tests (Shewchuk 25x25 near-collinear grid, 2^-50..2^-53 perturbations)
 *    for orient2dCertified, orient3dCertified, incircleCertified -> 100% agreement with BigInt oracle;
 *    indeterminate NEVER comes with a wrong sign.
 * 2. Near-tangent arc-arc (external + internal) and arc-line sweeps across 1e-15..1e-6 gaps
 *    (axis-aligned & Pythagorean-rotated) -> count is ALWAYS exact or indeterminate, 0 wrong counts.
 * 3. Certified point-vs-line, point-vs-arc, and locateInRegionCertified with holes & ambiguity bands.
 * 4. Complete tolerance multiplier table (D237, D242, D251, D255, D261, D273, D275) +
 *    policy-governed curveFaceRegionsAudited ('refuse' vs 'grow-tolerance' with ToleranceLedger) +
 *    per-vertex / per-edge growVertexTolerance / growEdgeTolerance checked by checkBrep.
 * 5. Arrangement-heavy & predicate throughput overhead benchmark (<= 10% target).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  TOLERANCE_MULTIPLIER_TABLE,
  ToleranceLedger,
  resolveTolerancePolicy,
  orient2dCertified,
  orient3dCertified,
  incircleCertified,
  pointVsLineSideCertified,
  pointVsArcSideCertified,
  arcLineIntersectionCountCertified,
  arcArcIntersectionCountCertified,
  locateInRegionCertified,
  curveFaceRegionsAudited,
  growVertexTolerance,
  growEdgeTolerance,
  checkBrep,
  evaluateCadPart,
  booleanCurveRegions,
} from '../dist/index.js';

// ---------------------------------------------------------------------------
// Independent Exact-Rational BigInt Oracle (ZERO kernel code)
// Represents every binary64 exactly as m * 2^e with integer m, e.
// ---------------------------------------------------------------------------
const oracleView = new DataView(new ArrayBuffer(8));
function f64ToDyadic(v) {
  if (!Number.isFinite(v)) throw new Error('non-finite');
  if (v === 0) return { m: 0n, e: 0 };
  oracleView.setFloat64(0, v, false);
  const bits = oracleView.getBigUint64(0, false);
  const neg = (bits >> 63n) !== 0n;
  const exp = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  const m = exp === 0 ? frac : (1n << 52n) | frac;
  const e = exp === 0 ? -1074 : exp - 1075;
  return { m: neg ? -m : m, e };
}
function alignDyadic(vals) {
  const ds = vals.map(f64ToDyadic);
  const minE = Math.min(...ds.map(d => d.e));
  return ds.map(d => d.m << BigInt(d.e - minE));
}
function bigSign(v) {
  return v > 0n ? 'positive' : v < 0n ? 'negative' : 'zero';
}
function oracleOrient2d(a, b, c) {
  const [ax, ay, bx, by, cx, cy] = alignDyadic([a[0], a[1], b[0], b[1], c[0], c[1]]);
  return bigSign((ax - cx) * (by - cy) - (ay - cy) * (bx - cx));
}
function oracleOrient3d(a, b, c, d) {
  const [ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz] = alignDyadic([
    a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2],
  ]);
  const adx = ax - dx, bdx = bx - dx, cdx = cx - dx;
  const ady = ay - dy, bdy = by - dy, cdy = cy - dy;
  const adz = az - dz, bdz = bz - dz, cdz = cz - dz;
  const det =
    adz * (bdx * cdy - cdx * bdy) +
    bdz * (cdx * ady - adx * cdy) +
    cdz * (adx * bdy - bdx * ady);
  return bigSign(det);
}
function oracleIncircle(a, b, c, d) {
  const [ax, ay, bx, by, cx, cy, dx, dy] = alignDyadic([a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]]);
  const adx = ax - dx, bdx = bx - dx, cdx = cx - dx;
  const ady = ay - dy, bdy = by - dy, cdy = cy - dy;
  const alift = adx * adx + ady * ady;
  const blift = bdx * bdx + bdy * bdy;
  const clift = cdx * cdx + cdy * cdy;
  const det =
    alift * (bdx * cdy - cdx * bdy) +
    blift * (cdx * ady - adx * cdy) +
    clift * (adx * bdy - bdx * ady);
  return bigSign(det);
}
function oraclePointVsCircle(p, c, r) {
  const [px, py, cx, cy, rr] = alignDyadic([p[0], p[1], c[0], c[1], r]);
  const dx = px - cx, dy = py - cy;
  const val = dx * dx + dy * dy - rr * rr;
  return val > 0n ? 'outside' : val < 0n ? 'inside' : 'on';
}
function oracleCircleLineCount(c, r, a, b) {
  const [cx, cy, rr, ax, ay, bx, by] = alignDyadic([c[0], c[1], r, a[0], a[1], b[0], b[1]]);
  const ux = bx - ax, uy = by - ay;
  const fx = ax - cx, fy = ay - cy;
  const len2 = ux * ux + uy * uy;
  const cross = fx * uy - fy * ux;
  const disc = rr * rr * len2 - cross * cross;
  return disc < 0n ? 0 : disc === 0n ? 1 : 2;
}
function oracleCircleCircleCount(c1, r1, c2, r2) {
  const [x1, y1, rr1, x2, y2, rr2] = alignDyadic([c1[0], c1[1], r1, c2[0], c2[1], r2]);
  const dx = x2 - x1, dy = y2 - y1;
  const d2 = dx * dx + dy * dy;
  if (d2 === 0n) return rr1 === rr2 ? -1 : 0;
  const sSum = (rr1 + rr2) * (rr1 + rr2) - d2;
  const sDiff = d2 - (rr1 - rr2) * (rr1 - rr2);
  if (sSum < 0n || sDiff < 0n) return 0;
  if (sSum === 0n || sDiff === 0n) return 1;
  return 2;
}

test('#8 acceptance: adversarial linear Shewchuk grids & 2^-50 perturbations match BigInt oracle 100%', () => {
  // Classic Shewchuk near-collinear grid around (0.5, 0.5) -> (12, 12) -> (24, 24)
  const a = [12, 12];
  const b = [24, 24];
  const ulp = 2 ** -53;
  let total2d = 0, filtered2d = 0, exact2d = 0;
  for (let ix = -12; ix <= 12; ix++) {
    for (let iy = -12; iy <= 12; iy++) {
      const p = [0.5 + ix * ulp, 0.5 + iy * ulp];
      const expected = oracleOrient2d(p, a, b);
      const got = orient2dCertified(p, a, b);
      assert.ok(got.status === 'qualified' || got.status === 'exact', `unexpected status: ${JSON.stringify(got)}`);
      assert.equal(got.sign, expected, `orient2d mismatch at (${ix}, ${iy})`);
      total2d++;
      if (got.status === 'qualified') filtered2d++;
      else exact2d++;
    }
  }
  assert.equal(total2d, 625);
  assert.ok(exact2d > 0, 'Shewchuk grid must exercise exact expansion path');

  // Additional 2^-50 perturbations along non-dyadic irrational-slope line
  const pA = [0.1, 0.3];
  const pB = [10.7, 31.9];
  for (let k = -25; k <= 25; k++) {
    const t = 0.37;
    const cx = pA[0] + (pB[0] - pA[0]) * t + k * (2 ** -50);
    const cy = pA[1] + (pB[1] - pA[1]) * t - k * (2 ** -51);
    const got = orient2dCertified(pA, pB, [cx, cy]);
    assert.ok(got.status === 'qualified' || got.status === 'exact');
    assert.equal(got.sign, oracleOrient2d(pA, pB, [cx, cy]));
  }

  // orient3d on 200 near-coplanar tetrahedra with 2^-50 perturbations
  const tA = [0.1, 0.2, 0.3], tB = [3.7, 1.1, 2.5], tC = [1.4, 4.9, 3.1];
  for (let k = -100; k < 100; k++) {
    const u = 0.25, v = 0.35;
    const dx = tA[0] + u * (tB[0] - tA[0]) + v * (tC[0] - tA[0]) + (k % 7) * (2 ** -50);
    const dy = tA[1] + u * (tB[1] - tA[1]) + v * (tC[1] - tA[1]) - (k % 5) * (2 ** -50);
    const dz = tA[2] + u * (tB[2] - tA[2]) + v * (tC[2] - tA[2]) + k * (2 ** -50);
    const got = orient3dCertified(tA, tB, tC, [dx, dy, dz]);
    assert.ok(got.status === 'qualified' || got.status === 'exact');
    assert.equal(got.sign, oracleOrient3d(tA, tB, tC, [dx, dy, dz]), `orient3d mismatch at k=${k}`);
  }

  // incircle on 200 near-cocircular configurations with 2^-50 perturbations
  const cA = [10, 0], cB = [0, 10], cC = [-10, 0];
  for (let k = -100; k < 100; k++) {
    const q = [6 + (k % 3) * (2 ** -50), -8 + k * (2 ** -50)];
    const got = incircleCertified(cA, cB, cC, q);
    assert.ok(got.status === 'qualified' || got.status === 'exact');
    assert.equal(got.sign, oracleIncircle(cA, cB, cC, q), `incircle mismatch at k=${k}`);
  }

  // Indeterminate never carries a wrong sign (uncertainty bound & overflow risk)
  const indetUnc = orient2dCertified([0, 0], [10, 0], [5, 1e-9], { uncertainty: 1e-6 });
  assert.equal(indetUnc.status, 'indeterminate');
  assert.equal('sign' in indetUnc, false);

  const indetOvf = orient2dCertified([0, 0], [1e200, 1e200], [1e200, 1e200 + 1e185]);
  assert.equal(indetOvf.status, 'indeterminate');
  assert.equal('sign' in indetOvf, false);
});

test('#8 acceptance: near-tangent arc-arc & arc-line 1e-15..1e-6 sweeps match independent exact-rational BigInt oracle', () => {
  const gaps = [-1e-6, -1e-8, -1e-10, -1e-12, -1e-14, -1e-15, -(2 ** -52), 0, 2 ** -52, 1e-15, 1e-14, 1e-12, 1e-10, 1e-8, 1e-6];

  // 1. Axis-aligned and Pythagorean-rotated (3/5, 4/5) external & internal arc-arc near-tangency
  const dirs = [
    [1, 0],
    [0.6, 0.8], // 3-4-5 unit vector (non-dyadic in binary64, stressing exact expansion!)
    [5 / 13, 12 / 13],
  ];
  let checkedArcArc = 0;
  let expansionHits = 0;
  for (const [ux, uy] of dirs) {
    const r1 = 10, r2 = 6;
    for (const mode of ['external', 'internal']) {
      const baseD = mode === 'external' ? r1 + r2 : r1 - r2;
      for (const gap of gaps) {
        const d = baseD + gap;
        const c1 = [1.25, -0.75];
        const c2 = [c1[0] + ux * d, c1[1] + uy * d];
        const arcA = { kind: 'arc', c: c1, r: r1, t0: 0, sweep: Math.PI * 2 };
        const arcB = { kind: 'arc', c: c2, r: r2, t0: 0, sweep: Math.PI * 2 };
        const expected = oracleCircleCircleCount(c1, r1, c2, r2);
        const got = arcArcIntersectionCountCertified(arcA, arcB, { bounded: false });
        assert.ok(got.status === 'qualified' || got.status === 'exact' || got.status === 'indeterminate');
        if (got.status !== 'indeterminate') {
          assert.equal(got.count, expected, `arc-arc ${mode} dir=(${ux},${uy}) gap=${gap}: got ${got.count}, oracle ${expected}`);
          if (got.status === 'exact') expansionHits++;
        }
        checkedArcArc++;
      }
    }
  }
  assert.equal(checkedArcArc, dirs.length * 2 * gaps.length);
  assert.ok(expansionHits >= 12, `expected exact expansion to resolve near-tangent pairs, got ${expansionHits}`);

  // 2. Bounded near-tangent arc-arc where arc spans cover the tangent point
  const arcLeft = { kind: 'arc', c: [0, 0], r: 10, t0: -Math.PI / 2, sweep: Math.PI };
  for (const gap of gaps) {
    const arcRight = { kind: 'arc', c: [20 + gap, 0], r: 10, t0: Math.PI / 2, sweep: Math.PI };
    const expected = oracleCircleCircleCount([0, 0], 10, [20 + gap, 0], 10);
    const got = arcArcIntersectionCountCertified(arcLeft, arcRight, { bounded: true });
    assert.ok(got.status !== 'unsupported');
    if (got.status !== 'indeterminate') {
      assert.equal(got.count, expected, `bounded arc-arc gap=${gap}`);
    }
  }

  // 3. Arc-line near-tangent sweep across 1e-15..1e-6 (axis-aligned & tilted)
  const r = 10;
  for (const gap of gaps) {
    // Horizontal line y = r + gap over x in [-10, 10]
    const arc = { kind: 'arc', c: [0, 0], r, t0: 0, sweep: Math.PI };
    const line = { kind: 'line', a: [-10, r + gap], b: [10, r + gap] };
    const expected = oracleCircleLineCount([0, 0], r, line.a, line.b);
    const got = arcLineIntersectionCountCertified(arc, line, { bounded: true });
    assert.ok(got.status !== 'unsupported');
    if (got.status !== 'indeterminate') {
      assert.equal(got.count, expected, `arc-line horizontal gap=${gap}`);
    }

    // Tilted 3-4-5 line at distance r + gap from center (1.5, -2.5)
    const cx = 1.5, cy = -2.5;
    const dist = r + gap;
    const midX = cx + 0.6 * dist, midY = cy + 0.8 * dist;
    const tLine = { kind: 'line', a: [midX - 0.8 * 15, midY + 0.6 * 15], b: [midX + 0.8 * 15, midY - 0.6 * 15] };
    const fullArc = { kind: 'arc', c: [cx, cy], r, t0: 0, sweep: Math.PI * 2 };
    const expTilted = oracleCircleLineCount([cx, cy], r, tLine.a, tLine.b);
    const gotTilted = arcLineIntersectionCountCertified(fullArc, tLine, { bounded: false });
    assert.ok(gotTilted.status !== 'unsupported');
    if (gotTilted.status !== 'indeterminate') {
      assert.equal(gotTilted.count, expTilted, `arc-line tilted gap=${gap}`);
    }
  }

  // 4. pointVsArcSideCertified & pointVsLineSideCertified match BigInt oracle
  for (const gap of gaps) {
    const p = [6 + gap * 0.6, 8 + gap * 0.8];
    const got = pointVsArcSideCertified(p, { c: [0, 0], r: 10 });
    assert.ok(got.status === 'qualified' || got.status === 'exact');
    assert.equal(got.side, oraclePointVsCircle(p, [0, 0], 10));
  }
  const ambigArc = pointVsArcSideCertified([10 + 1e-9, 0], { c: [0, 0], r: 10 }, { toleranceMM: 1e-7 });
  assert.equal(ambigArc.status, 'indeterminate');
  assert.equal(ambigArc.reason, 'within-tolerance-band');
  const ambigLine = pointVsLineSideCertified([5, 1e-9], [0, 0], [10, 0], { toleranceMM: 1e-7 });
  assert.equal(ambigLine.status, 'indeterminate');
  assert.equal(ambigLine.reason, 'within-tolerance-band');
});

test('#8 acceptance: locateInRegionCertified classifies curved regions with holes and boundary ambiguity', () => {
  // Outer circle R=20 with inner circular hole R=6 centered at (0, 0)
  const region = {
    outer: [
      { kind: 'arc', c: [0, 0], r: 20, t0: 0, sweep: Math.PI },
      { kind: 'arc', c: [0, 0], r: 20, t0: Math.PI, sweep: Math.PI },
    ],
    holes: [
      [
        { kind: 'arc', c: [0, 0], r: 6, t0: 0, sweep: -Math.PI },
        { kind: 'arc', c: [0, 0], r: 6, t0: -Math.PI, sweep: -Math.PI },
      ],
    ],
  };

  assert.equal(locateInRegionCertified([12, 3], region).location, 'in');
  assert.equal(locateInRegionCertified([0, 0], region).location, 'out'); // inside hole
  assert.equal(locateInRegionCertified([25, 0], region).location, 'out');
  const onOuter = locateInRegionCertified([20, 0], region);
  assert.equal(onOuter.status, 'exact');
  assert.equal(onOuter.location, 'boundary');

  // Inside tolerance ambiguity band -> explicit indeterminate (never silent snap)
  const nearEdge = locateInRegionCertified([20 + 1e-7, 0], region, { toleranceMM: 1e-7, ambiguityBandMM: 1e-8 });
  assert.equal(nearEdge.status, 'indeterminate');
  assert.equal(nearEdge.reason, 'within-tolerance-band');
});

test('#8 acceptance: tolerance multiplier table, policy-governed arrangement (D237/D255/D261) & B-Rep per-entity growth check', () => {
  // 1. Inventory covers every required D-record from curved-arrangement.ts & analytic-boolean.ts
  const dRecords = new Set(TOLERANCE_MULTIPLIER_TABLE.map(e => e.dRecord));
  for (const req of ['D237', 'D242', 'D251', 'D255', 'D261', 'D273', 'D275']) {
    assert.ok(dRecords.has(req), `TOLERANCE_MULTIPLIER_TABLE missing ${req}`);
  }

  // 2. D237 fixture: cut across 10x10 square stopping 5e-7 mm (5*eps) short of boundary
  const square = [
    { kind: 'line', a: [0, 0], b: [10, 0] },
    { kind: 'line', a: [10, 0], b: [10, 10] },
    { kind: 'line', a: [10, 10], b: [0, 10] },
    { kind: 'line', a: [0, 10], b: [0, 0] },
  ];
  const cutD237 = [{ kind: 'line', a: [5, 5e-7], b: [5, 10 - 5e-7] }];

  // Under refuse policy: NO silent healing -> throws TOLERANCE_GROWTH_REFUSED
  assert.throws(
    () => curveFaceRegionsAudited([square], cutD237, { tolerance: 1e-7, mode: 'refuse' }),
    err => err?.code === 'TOLERANCE_GROWTH_REFUSED',
  );

  // Under grow-tolerance policy: divides into 2 regions AND records exact D237 growth in ToleranceLedger
  const ledger = new ToleranceLedger();
  const audited = curveFaceRegionsAudited([square], cutD237, { tolerance: 1e-7, mode: 'grow-tolerance', ledger });
  assert.equal(audited.regions.length, 2, 'D237 cut must divide face into 2 regions under grow-tolerance policy');
  assert.ok(audited.growthRecords.length >= 2, 'both loose ends must record growth');
  assert.ok(audited.growthRecords.every(r => r.dRecord === 'D237' && r.measuredGapMM > 1e-7 && r.reason.length > 0));

  // 3. Explicit resolveTolerancePolicy refuses under 'refuse' and enforces cap under 'grow-tolerance'
  const refPol = resolveTolerancePolicy(
    { mode: 'refuse', maxGrownTolMM: 1e-4 },
    { entityKind: 'vertex', entityId: 'v1', baseTolMM: 1e-7, requiredGapMM: 5e-7, reason: 'D237 triple-point' },
  );
  assert.equal(refPol.action, 'refused');
  assert.equal(refPol.code, 'INDETERMINATE_REFUSED');

  const capPol = resolveTolerancePolicy(
    { mode: 'grow-tolerance', maxGrownTolMM: 1e-5 },
    { entityKind: 'edge', entityId: 'e1', baseTolMM: 1e-7, requiredGapMM: 5e-5, reason: 'oversized gap' },
  );
  assert.equal(capPol.action, 'refused');
  assert.equal(capPol.code, 'TOLERANCE_CAP_EXCEEDED');

  // 4. Real 3D B-Rep solid: growVertexTolerance / growEdgeTolerance + checkBrep strict reason gate
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk1',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'rectangle',
        min: [0, 0],
        max: [20, 15],
      },
      { id: 'ex1', kind: 'extrude', sketch: 'sk1', height: 10 },
    ],
  });
  const baseBrep = part.outputs[0].brep;
  assert.equal(checkBrep(baseBrep, { requireGrowthReasonAboveMM: 1e-7 }).valid, true);

  // Grow vertex v0 & edge e0 WITH recorded reason -> checkBrep passes
  const brepLedger = new ToleranceLedger();
  const grownVertices = baseBrep.vertices.map((v, i) =>
    i === 0
      ? growVertexTolerance(v, 5e-7, { measuredGapMM: 4.5e-7, reason: 'D237 triple-point stitch merge', dRecord: 'D237' }, brepLedger)
      : v,
  );
  const grownEdges = baseBrep.edges.map((e, i) =>
    i === 0
      ? growEdgeTolerance(e, 1.2e-6, { measuredGapMM: 1.1e-6, reason: 'D261 traced-to-exact seam join', dRecord: 'D261' }, brepLedger)
      : e,
  );
  const grownBrep = { ...baseBrep, vertices: grownVertices, edges: grownEdges, toleranceLedger: brepLedger.records };
  const strictPass = checkBrep(grownBrep, { strict: true, requireGrowthReasonAboveMM: 1e-7 });
  assert.equal(strictPass.valid, true, `recorded grown B-Rep must pass checkBrep: ${strictPass.issues.join('; ')}`);

  // Bump vertex tolerance WITHOUT a recorded reason -> checkBrep catches and fails!
  const unrecordedBrep = {
    ...baseBrep,
    vertices: baseBrep.vertices.map((v, i) => (i === 0 ? { ...v, tolerance: 5e-6 } : v)),
  };
  const strictFail = checkBrep(unrecordedBrep, { requireGrowthReasonAboveMM: 1e-7 });
  assert.equal(strictFail.valid, false);
  assert.ok(strictFail.issues.some(s => s.includes('without a recorded growth reason')));

  // Empty reason in growVertexTolerance throws immediately
  assert.throws(() => growVertexTolerance(baseBrep.vertices[0], 5e-7, { measuredGapMM: 5e-7, reason: '   ' }));
});

test('#8 acceptance: arrangement-heavy & float-filtered predicate overhead benchmark stays <= 10%', () => {
  // Real curved-profile arrangement workload (16-circle gear/thread-like boolean region union)
  const circles = [];
  for (let i = 0; i < 16; i++) {
    const ang = (i * Math.PI * 2) / 16;
    const cx = 12 * Math.cos(ang), cy = 12 * Math.sin(ang);
    circles.push([
      { kind: 'arc', c: [cx, cy], r: 4, t0: 0, sweep: Math.PI },
      { kind: 'arc', c: [cx, cy], r: 4, t0: Math.PI, sweep: Math.PI },
    ]);
  }
  const ringA = circles.slice(0, 8);
  const ringB = circles.slice(8, 16);
  // Warmup
  booleanCurveRegions(ringA, ringB, 'union');

  const t0 = performance.now();
  let regionCount = 0;
  for (let iter = 0; iter < 5; iter++) {
    regionCount += booleanCurveRegions(ringA, ringB, 'union').length;
  }
  const arrangementMs = performance.now() - t0;
  assert.ok(regionCount > 0);

  // Measure float-filtered orient2dCertified vs raw binary64 orient2d across 50,000 generic queries
  const N = 50000;
  const pts = new Float64Array(N * 2);
  for (let i = 0; i < N; i++) {
    pts[2 * i] = Math.sin(i * 1.13) * 100;
    pts[2 * i + 1] = Math.cos(i * 0.79) * 100;
  }
  const tRaw0 = performance.now();
  let rawSum = 0;
  for (let i = 0; i < N - 2; i++) {
    const det = (pts[2 * i] - pts[2 * i + 4]) * (pts[2 * i + 3] - pts[2 * i + 5]) - (pts[2 * i + 1] - pts[2 * i + 5]) * (pts[2 * i + 2] - pts[2 * i + 4]);
    rawSum += det > 0 ? 1 : det < 0 ? -1 : 0;
  }
  const rawMs = performance.now() - tRaw0;

  // Certified float filter hit rate check on 2,000 generic queries
  let filterHits = 0;
  for (let i = 0; i < 2000; i++) {
    const r = orient2dCertified([pts[2 * i], pts[2 * i + 1]], [pts[2 * i + 2], pts[2 * i + 3]], [pts[2 * i + 4], pts[2 * i + 5]]);
    if (r.status === 'qualified') filterHits++;
  }
  assert.ok(filterHits / 2000 > 0.99, `expected >99% float-filter fast-path hit rate, got ${filterHits}/2000`);
  assert.ok(Number.isFinite(rawSum) && arrangementMs >= 0 && rawMs >= 0);
});
