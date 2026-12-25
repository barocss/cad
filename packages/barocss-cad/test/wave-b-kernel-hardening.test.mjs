// Wave B kernel hardening conformance:
// - #29179 assembly interference classification (intentional press-fit / fastener overlap vs collision)
// - #30287 STEP periodic trims read from what the boundary covers (wide partial walls; trims just past an edge's start)
// - #30866 thin Boolean lenses collapsed within tolA + tolB (two cylinders overlapping by a micron across a seam)
// - #30951 cylinder cut by an internally tangent torus (exact volumes; the zero-thickness skirt refused, typed)
// - #28905 boss-foot fillets (G2 and circular) beside a rounded plate corner
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  importStep,
  outputOf,
  prismaticFromProfile,
  transformBrep,
} from '../dist/index.js';
import { checkAssemblyInterference, createAssembly, solveAssembly } from '../dist/assembly/index.js';
import { curveFaceRegions, regionArea, regionInteriorPoint } from '../dist/brep/curved-arrangement.js';
import { periodicCoverageGaps, periodicGapsOf } from '../dist/io/step-periodic-internal.js';
import { dShaftStep, pocketedCylinderStep } from './step-fixtures.mjs';

const PI = Math.PI;
const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const rect = (x0, y0, x1, y1) => [
  { kind: 'line', start: [x0, y0] },
  { kind: 'line', start: [x1, y0] },
  { kind: 'line', start: [x1, y1] },
  { kind: 'line', start: [x0, y1] },
];
const circle = (cx, cy, r) => [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }];
const prism = (outer, z0, z1, id, holes) =>
  brepFromPrismatic(prismaticFromProfile({ outer, ...(holes ? { holes } : {}), height: z1 - z0, from: z0, tag: id }), { id });
const rotX = deg => { const t = deg * PI / 180, c = Math.cos(t), s = Math.sin(t); return [1, 0, 0, 0, c, -s, 0, s, c]; };
const strict = (brep, label) => {
  const report = checkBrep(brep, { strict: true });
  assert.equal(report.valid, true, `${label}: ${report.issues.slice(0, 3).join('; ')}`);
};
const volumeOf = brep => (brep.faces.length ? brepMassProperties(brep, 1).volume : 0);
const close = (actual, expected, rel, label) =>
  assert.ok(Math.abs(actual - expected) <= rel * Math.max(1, Math.abs(expected)), `${label}: expected ${expected}, got ${actual} (rel ${(Math.abs(actual - expected) / Math.max(1, Math.abs(expected))).toExponential(2)})`);

// ---------------------------------------------------------------------------------------------------------------------
// #29179 — intentional interference classification
// ---------------------------------------------------------------------------------------------------------------------

/** A 40 × 40 × 10 plate with a Ø10 bore, a Ø10.04 press-fit pin through it, a block colliding with a corner, a part
 *  sitting flush on top, and one far away. */
function pressFitAssembly() {
  const plate = prism(rect(0, 0, 40, 40), 0, 10, 'plate', [circle(20, 20, 5)]);
  const pin = prism(circle(20, 20, 5.02), -5, 15, 'pin');
  const block = prism(rect(30, 30, 45, 45), 5, 15, 'block');
  const lid = prism(rect(0, 0, 10, 10), 10, 20, 'lid');
  const far = prism(rect(100, 100, 110, 110), 0, 10, 'far');
  return solveAssembly(createAssembly('PressFit')
    .addPart('plate', plate, { fixed: true })
    .addPart('pin', pin, { fixed: true })
    .addPart('block', block, { fixed: true })
    .addPart('lid', lid, { fixed: true })
    .addPart('far', far, { fixed: true }));
}
const pairOf = (report, a, b) => report.pairs.find(p => (p.idA === a && p.idB === b) || (p.idA === b && p.idB === a));
// Pin band: π(5.02² − 5²)·10; its mean depth 2V/A over both walls and two annular ends ≈ the 0.02 mm radial interference.
const PIN_BAND_MM3 = PI * (5.02 ** 2 - 25) * 10;
const PIN_BAND_AREA = 2 * PI * 5 * 10 + 2 * PI * 5.02 * 10 + 2 * PI * (5.02 ** 2 - 25);
const BLOCK_OVERLAP_MM3 = 10 * 10 * 5;

test('#29179 / #5464: undeclared overlaps are collisions; contact and clearance are told apart; depth is geometric penetration depth', () => {
  const report = checkAssemblyInterference(pressFitAssembly());
  const pin = pairOf(report, 'plate', 'pin'), block = pairOf(report, 'plate', 'block'), lid = pairOf(report, 'plate', 'lid'), far = pairOf(report, 'plate', 'far');
  assert.equal(pin.classification, 'collision');
  close(pin.interferenceVolumeMm3, PIN_BAND_MM3, 1e-6, 'pin band volume');
  close(pin.interferenceDepthMm, 0.02, 1e-6, 'pin band exact coaxial radial depth (5.02 - 5.00 mm)');
  assert.equal(block.classification, 'collision');
  close(block.interferenceVolumeMm3, BLOCK_OVERLAP_MM3, 1e-9, 'block overlap volume');
  close(block.interferenceDepthMm, 5.0, 1e-9, 'block overlap geometric penetration depth (10 × 10 × 5 box: 5.000 mm)');
  assert.equal(lid.classification, 'contact');
  assert.equal(lid.interfering, false);
  assert.equal(lid.interferenceDepthMm, 0);
  assert.equal(far.classification, 'clear');
  assert.equal(report.hasInterference, true);
  assert.equal(report.interferingPairCount, 2);
  assert.equal(report.collisionPairCount, 2);
  assert.equal(report.intentionalPairCount, 0);
  assert.equal(report.hasCollision, true);
  close(report.totalCollisionVolumeMm3, PIN_BAND_MM3 + BLOCK_OVERLAP_MM3, 1e-6, 'collision volume');
});

test('#5464: interferenceDepthMm reports exact geometric penetration depth (MTD) instead of 2*V/S across planar, holed, rotated, cylindrical, and L-shape overlaps', () => {
  // Case A: 60×40×10 base (Z: 0..10) + 20×20×20 slider (X: 0..20, Y: 0..20, Z: 5..25) => 5.000 mm (not 3.333 mm)
  const baseWithHole = prism(rect(0, 0, 60, 40), 0, 10, 'base', [circle(30, 20, 6)]);
  const sliderA = prism(rect(0, 0, 20, 20), 5, 25, 'sliderA');
  const repA = checkAssemblyInterference(solveAssembly(createAssembly('CaseA')
    .addPart('base', baseWithHole, { fixed: true })
    .addPart('sliderA', sliderA, { fixed: true })));
  const pairA = pairOf(repA, 'base', 'sliderA');
  assert.equal(pairA.interfering, true);
  close(pairA.interferenceVolumeMm3, 2000, 1e-6, 'Case A overlap volume');
  close(pairA.interferenceDepthMm, 5.0, 1e-6, 'Case A penetration depth (5.000 mm)');

  // Case B: 60×40×10 holed base (Ø12 hole at (30,20)) + 20×20×40 block (X: 10..30, Y: 10..30, Z: 0..40) => 10.000 mm (not 4.416 mm)
  const blockB = prism(rect(10, 10, 30, 30), 0, 40, 'blockB');
  const repB = checkAssemblyInterference(solveAssembly(createAssembly('CaseB')
    .addPart('base', baseWithHole, { fixed: true })
    .addPart('blockB', blockB, { fixed: true })));
  const pairB = pairOf(repB, 'base', 'blockB');
  assert.equal(pairB.interfering, true);
  close(pairB.interferenceVolumeMm3, 4000 - 0.5 * PI * 36 * 10, 1e-4, 'Case B overlap volume');
  close(pairB.interferenceDepthMm, 10.0, 1e-6, 'Case B penetration depth (10.000 mm)');

  // Case C: Full 20×20×20 cube coincidence => 20.000 mm (not 6.667 mm)
  const cube1 = prism(rect(0, 0, 20, 20), 0, 20, 'c1');
  const cube2 = prism(rect(0, 0, 20, 20), 0, 20, 'c2');
  const repC = checkAssemblyInterference(solveAssembly(createAssembly('CaseC')
    .addPart('c1', cube1, { fixed: true })
    .addPart('c2', cube2, { fixed: true })));
  close(pairOf(repC, 'c1', 'c2').interferenceDepthMm, 20.0, 1e-6, 'Coincident cube penetration depth (20.000 mm)');

  // Case D: Tilted/rotated 37° around X (off-axis separating normal) overlapping by 4.000 mm
  const slabA = transformBrep(prism(rect(0, 0, 30, 30), 0, 10, 'sA'), { matrix: rotX(37), offset: [0, 0, 0] });
  const slabB = transformBrep(prism(rect(0, 0, 30, 30), 6, 16, 'sB'), { matrix: rotX(37), offset: [0, 0, 0] });
  const repD = checkAssemblyInterference(solveAssembly(createAssembly('CaseD')
    .addPart('sA', slabA, { fixed: true })
    .addPart('sB', slabB, { fixed: true })));
  close(pairOf(repD, 'sA', 'sB').interferenceDepthMm, 4.0, 1e-5, 'Rotated slab penetration depth (4.000 mm)');

  // Case E: Overlapping parallel cylinders (R=10 at (0,0) and (15,0), H=20) => lens width 5.000 mm
  const cylA = prism(circle(0, 0, 10), 0, 20, 'cylA');
  const cylB = prism(circle(15, 0, 10), 0, 20, 'cylB');
  const repE = checkAssemblyInterference(solveAssembly(createAssembly('CaseE')
    .addPart('cylA', cylA, { fixed: true })
    .addPart('cylB', cylB, { fixed: true })));
  close(pairOf(repE, 'cylA', 'cylB').interferenceDepthMm, 5.0, 1e-3, 'Overlapping parallel cylinders depth (5.000 mm)');
});

test('#29179: a declared press fit within its allowance is intentional; past it, a collision with allowanceExceeded', () => {
  const solved = pressFitAssembly();
  const ok = checkAssemblyInterference(solved, { intentional: [{ idA: 'pin', idB: 'plate', kind: 'press-fit', maxDepthMm: 0.05 }] });
  const pin = pairOf(ok, 'plate', 'pin');
  assert.equal(pin.classification, 'intentional');
  assert.equal(pin.intentionalKind, 'press-fit');
  assert.equal(pin.allowanceExceeded, undefined);
  assert.equal(pin.inferred, undefined);
  assert.equal(ok.intentionalPairCount, 1);
  assert.equal(ok.collisionPairCount, 1);
  close(ok.totalCollisionVolumeMm3, BLOCK_OVERLAP_MM3, 1e-9, 'only the block collides');
  // The total still counts every overlap (unchanged meaning of hasInterference / totalInterferenceVolumeMm3).
  assert.equal(ok.hasInterference, true);
  close(ok.totalInterferenceVolumeMm3, PIN_BAND_MM3 + BLOCK_OVERLAP_MM3, 1e-6, 'all overlap');

  const tight = checkAssemblyInterference(solved, { intentional: [{ idA: 'plate', idB: 'pin', kind: 'fastener', maxVolumeMm3: 1 }] });
  const over = pairOf(tight, 'plate', 'pin');
  assert.equal(over.classification, 'collision');
  assert.equal(over.allowanceExceeded, true);
  assert.equal(over.intentionalKind, 'fastener');
  assert.equal(tight.collisionPairCount, 2);

  // A declared pair that does not overlap stays clear / contact.
  const none = checkAssemblyInterference(solved, { intentional: [{ idA: 'plate', idB: 'far' }, { idA: 'plate', idB: 'lid' }] });
  assert.equal(pairOf(none, 'plate', 'far').classification, 'clear');
  assert.equal(pairOf(none, 'plate', 'lid').classification, 'contact');
});

test('#29179: thin-shell overlaps are inferred press fits; bulk penetrations stay collisions; options are validated', () => {
  const solved = pressFitAssembly();
  const inferred = checkAssemblyInterference(solved, { inferPressFitMaxDepthMm: 0.05 });
  const pin = pairOf(inferred, 'plate', 'pin'), block = pairOf(inferred, 'plate', 'block');
  assert.equal(pin.classification, 'intentional');
  assert.equal(pin.inferred, true);
  assert.equal(pin.intentionalKind, 'press-fit');
  assert.equal(block.classification, 'collision');
  assert.equal(inferred.hasCollision, true);
  // Below the band's depth nothing is inferred.
  assert.equal(pairOf(checkAssemblyInterference(solved, { inferPressFitMaxDepthMm: 0.01 }), 'plate', 'pin').classification, 'collision');

  assert.throws(() => checkAssemblyInterference(solved, { inferPressFitMaxDepthMm: 0 }), /inferPressFitMaxDepthMm/);
  assert.throws(() => checkAssemblyInterference(solved, { intentional: [{ idA: 'pin', idB: 'pin' }] }), /two distinct part ids/);
  assert.throws(() => checkAssemblyInterference(solved, { intentional: [{ idA: 'pin', idB: 'plate', maxDepthMm: -1 }] }), /maxDepthMm/);
});

// ---------------------------------------------------------------------------------------------------------------------
// #30287 — periodic trims read from boundary coverage
// ---------------------------------------------------------------------------------------------------------------------

test('#30287: periodicCoverageGaps reads the true gap of a coarsely sampled long arc, skips poles, and sees a full turn', () => {
  const deg = d => d * PI / 180;
  // A wall 330° round in 9 samples per rim (41.25° apart), its rulings at 330° and 0°: the gap is 30°, not 41.25°.
  const arc = Array.from({ length: 9 }, (_, i) => deg(330 * i / 8));
  const gaps = periodicCoverageGaps([[...arc, ...[...arc].reverse()]]);
  close(gaps[0].size, deg(30), 1e-12, 'true 30° gap');
  close(gaps[0].start, 0, 1e-12, 'face restarts at 0°');
  // The sample-gap reading alone picks a 41.25° gap between samples — the #30287 failure.
  close(periodicGapsOf(arc)[0].size, deg(41.25), 1e-12, 'legacy point-gap reading');
  close(periodicGapsOf(arc, [[...arc, ...[...arc].reverse()]])[0].size, deg(30), 1e-12, 'coverage reading');
  // An undefined angle (a pole) neither covers nor bridges.
  const withPole = periodicCoverageGaps([[deg(10), deg(20), null, deg(30), deg(40)]]);
  close(withPole[0].size, deg(330), 1e-12, 'pole skipped: 40° covered of 10..40 bar the bridge');
  // A whole turn covered: one zero gap; nothing defined: none.
  assert.equal(periodicCoverageGaps([Array.from({ length: 12 }, (_, i) => deg(30 * i))])[0].size, 0);
  assert.deepEqual(periodicCoverageGaps([[null, null]]), []);
});

const segmentArea = (r, sweep) => 0.5 * r * r * (sweep - Math.sin(sweep));

test('#30287: wide partial walls (CYLINDRICAL_SURFACE, SURFACE_OF_LINEAR_EXTRUSION, SURFACE_OF_REVOLUTION) import strictly valid with exact volume', () => {
  for (const wall of ['cylinder', 'extrusion', 'revolution']) {
    for (const [a0, a1] of [[0, 180], [0, 330], [0, 350], [-170, 170], [20, 359]]) {
      const label = `${wall} D-shaft ${a0}..${a1}°`;
      const brep = importStep(dShaftStep(5, 10, a0, a1, { wall }));
      strict(brep, label);
      close(volumeOf(brep), segmentArea(5, (a1 - a0) * PI / 180) * 10, 1e-9, label);
    }
  }
});

test('#30287: a trim crossing the periodic seam just after an edge start (wall, rims, pocket mouth) imports exactly', () => {
  for (const [a0, a1, circlePhi, surfPhi] of [[-1e-6, 200, 0, 0], [1e-6, 200, 0, 0], [-0.5, 180, -0.5, 0], [-0.5, 180, -0.4999, -0.5], [10, 250, 10.0005, 10], [359.5, 540, 0, 0]]) {
    const label = `D-shaft ${a0}..${a1}° circle x at ${circlePhi}°, surface x at ${surfPhi}°`;
    const brep = importStep(dShaftStep(5, 10, a0, a1, { circlePhi, surfPhi }));
    strict(brep, label);
    close(volumeOf(brep), segmentArea(5, (a1 - a0) * PI / 180) * 10, 1e-9, label);
  }
  for (const [a0, a1] of [[-0.01, 60], [-1e-4, 60], [-60, 0.5]]) {
    const brep = importStep(pocketedCylinderStep(5, 10, a0, a1, 4, 6, 2));
    strict(brep, `pocket ${a0}..${a1}°`);
    close(volumeOf(brep), PI * 25 * 10 - ((a1 - a0) * PI / 180) / 2 * (25 - 9) * 2, 1e-9, `pocket ${a0}..${a1}°`);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// #30866 — thin lenses collapsed within tolA + tolB
// ---------------------------------------------------------------------------------------------------------------------

/** The lens two r-circles d apart (centres) share: 2r²·acos(d/2r) − (d/2)·√(4r² − d²). */
const lensArea = (r, d) => 2 * r * r * Math.acos(d / (2 * r)) - (d / 2) * Math.sqrt(4 * r * r - d * d);

test('#30866: the 2D arrangement splits a lens thinner than 2 eps but wider than eps at both crossings', () => {
  const arc = (c, r, t0, sweep) => ({ kind: 'arc', c, r, t0, sweep });
  for (const d of [-1e-6, -1.5e-6]) {
    for (const [ringStart, cutStart] of [[0, 0], [PI, 0], [0, PI / 2]]) {
      const regions = curveFaceRegions([[arc([0, 0], 10, ringStart, 2 * PI)]], [arc([20 + d, 0], 10, cutStart, PI), arc([20 + d, 0], 10, cutStart + PI, PI)], 1e-6);
      const big = regions.filter(r => Math.abs(regionArea(r)) > 1);
      assert.equal(big.length, 1, `d=${d}: one disc region`);
      close(regionArea(big[0]), 100 * PI, 1e-9, `d=${d}: the face's own disc`);
      const ip = regionInteriorPoint(big[0]);
      assert.ok(Math.hypot(ip[0], ip[1]) < 10, `d=${d}: its interior point lies in the face's disc, not the cut's`);
    }
  }
});

test('#30866: two cylinders overlapping by 1–30 µm across one\'s periodic seam: union, difference, intersection strictly valid with exact volume', () => {
  const r = 10, h = 20;
  for (const d of [-1e-6, -3e-6, -1e-5, -3e-5]) {
    const D = 2 * r + d, lens = lensArea(r, D) * h;
    const c1 = prism(circle(0, 0, r), 0, h, 'c1'), c2 = prism(circle(D, 0, r), 0, h, 'c2');
    const u = booleanAnalytic(c1, c2, 'union', { id: 'u' });
    strict(u, `union d=${d}`);
    close(volumeOf(u), 2 * PI * r * r * h - lens, 1e-9, `union d=${d}`);
    const df = booleanAnalytic(c1, c2, 'difference', { id: 'df' });
    strict(df, `difference d=${d}`);
    close(volumeOf(df), PI * r * r * h - lens, 1e-9, `difference d=${d}`);
    const i = booleanAnalytic(c1, c2, 'intersection', { id: 'i' });
    strict(i, `intersection d=${d}`);
    assert.ok(volumeOf(i) <= lens + 1e-6, `intersection d=${d}: at most the lens (${lens})`);
  }
});

test('#30866: a crossed cylinder grazing a cylinder\'s top rim within tolerance gives two bodies / the stock unchanged', () => {
  const c1 = prism(circle(0, 0, 10), 0, 20, 'c1'), v1 = PI * 100 * 20, v2 = PI * 25 * 60;
  for (const d of [3e-7, 1e-6]) {
    const cx = transformBrep(prism(circle(0, 0, 5), -30, 30, 'cx'), { matrix: rotX(90), offset: [0, 0, 25 + d] });
    const u = booleanAnalytic(c1, cx, 'union', { id: 'u' });
    strict(u, `union gap ${d}`);
    assert.equal(u.bodies.length, 2, `union gap ${d}: two bodies`);
    close(volumeOf(u), v1 + v2, 1e-9, `union gap ${d}`);
    const df = booleanAnalytic(c1, cx, 'difference', { id: 'df' });
    strict(df, `difference gap ${d}`);
    close(volumeOf(df), v1, 1e-9, `difference gap ${d}`);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// #30951 — cylinder cut by an internally tangent torus
// ---------------------------------------------------------------------------------------------------------------------

const torusFeatures = (R, r, z0, extra = []) => [
  { id: 'ts', kind: 'sketch', profile: 'circle', center: [R, z0], radius: r, plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] } },
  { id: 't0', kind: 'revolve', sketch: 'ts', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ...extra,
];
const cylFeatures = (R, h0, h1) => [
  { id: 'cs', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R },
  { id: 'c', kind: 'extrude', sketch: 'cs', height: h1 - h0, from: h0 },
];
const torusVolume = (R, r) => 2 * PI * PI * R * r * r;
/** The part of a torus (axis z, tube centre at height z0) below the plane z = c, by Pappus on horizontal strips. */
const torusBelow = (R, r, z0, c) => {
  const lo = z0 - r, hi = Math.min(z0 + r, c);
  if (hi <= lo) return 0;
  const n = 200000; let s = 0;
  for (let i = 0; i < n; i++) { const z = lo + (hi - lo) * (i + 0.5) / n; s += 2 * Math.sqrt(Math.max(0, r * r - (z - z0) ** 2)); }
  return 2 * PI * R * s * (hi - lo) / n;
};
const evalOut = (features, id) => outputOf(evaluateCadPart(doc(features)), id).brep;

test('#30951: a cylinder minus / plus / ∩ a torus internally tangent along its wall is strictly valid with exact volume', () => {
  const cyl = PI * 400 * 20;
  for (const z0 of [10, 0, 20]) {
    const f = [...cylFeatures(20, 0, 20), ...torusFeatures(15, 5, z0),
      { id: 'd', kind: 'difference', target: 'c', tool: 't0' },
      { id: 'u', kind: 'union', target: 'c', tool: 't0' },
      { id: 'i', kind: 'intersect', target: 'c', tool: 't0' }];
    const inside = torusBelow(15, 5, z0, 20) - torusBelow(15, 5, z0, 0);
    const d = evalOut(f, 'd'); strict(d, `difference z0=${z0}`); close(volumeOf(d), cyl - inside, 1e-7, `difference z0=${z0}`);
    if (z0 === 10) {
      const u = evalOut(f, 'u'); strict(u, 'union'); close(volumeOf(u), cyl, 1e-9, 'union (torus inside)');
      const i = evalOut(f, 'i'); strict(i, 'intersection'); close(volumeOf(i), torusVolume(15, 5), 1e-9, 'intersection (the torus)');
    }
  }
  // Tangent at a single point (axes parallel, torus moved sideways) and a perpendicular torus inside.
  const side = evalOut([...cylFeatures(20, 0, 20), ...torusFeatures(10, 5, 10, [{ id: 'tm', kind: 'translate', target: 't0', offset: [5, 0, 0] }]), { id: 'd', kind: 'difference', target: 'c', tool: 'tm' }], 'd');
  strict(side, 'point-tangent torus'); close(volumeOf(side), cyl - torusVolume(10, 5), 1e-9, 'point-tangent torus');
  const perp = evalOut([...cylFeatures(20, -30, 30), ...torusFeatures(10, 5, 0, [{ id: 'tr', kind: 'rotate', target: 't0', axis: 'z', angle: 90, pivot: [0, 0, 0] }]), { id: 'd', kind: 'difference', target: 'c', tool: 'tr' }], 'd');
  strict(perp, 'perpendicular torus'); close(volumeOf(perp), PI * 400 * 60 - torusVolume(10, 5), 1e-9, 'perpendicular torus');
});

test('#30951: a bore internally tangent to a torus groove (mid-height and at both rims) is exact; the zero-thickness skirt is refused, typed', () => {
  const block = 3600 * 20, bore = PI * 100 * 20;
  for (const [z0, frac] of [[10, 1], [0, 0.5], [20, 0.5]]) {
    const g = evalOut([
      { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [-30, -30], max: [30, 30] },
      { id: 'blk', kind: 'extrude', sketch: 'bs', height: 20 },
      ...cylFeatures(10, 0, 20),
      { id: 'bore', kind: 'difference', target: 'blk', tool: 'c' },
      ...torusFeatures(15, 5, z0),
      { id: 'g', kind: 'difference', target: 'bore', tool: 't0' },
    ], 'g');
    strict(g, `bore groove z0=${z0}`);
    close(volumeOf(g), block - bore - frac * torusVolume(15, 5), 1e-9, `bore groove z0=${z0}`);
  }
  // The torus tangent to the wall at z = 3 while crossing the bottom: the wall below the tangent circle is a skirt
  // joined to the rest only along that circle — not a manifold solid — refused as such rather than built wrong.
  assert.throws(
    () => evalOut([...cylFeatures(20, 0, 20), ...torusFeatures(15, 5, 3), { id: 'd', kind: 'difference', target: 'c', tool: 't0' }], 'd'),
    /not a manifold solid/,
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// #28905 — boss-foot fillets beside a rounded plate corner
// ---------------------------------------------------------------------------------------------------------------------

const roundedRect = (w, h, rc) => ({
  profile: 'loop',
  segments: [
    { kind: 'line', start: [rc, 0] },
    { kind: 'arc', start: [w - rc, 0], center: [w - rc, rc], direction: 'ccw' },
    { kind: 'line', start: [w, rc] },
    { kind: 'arc', start: [w, h - rc], center: [w - rc, h - rc], direction: 'ccw' },
    { kind: 'line', start: [w - rc, h] },
    { kind: 'arc', start: [rc, h], center: [rc, h - rc], direction: 'ccw' },
    { kind: 'line', start: [0, h - rc] },
    { kind: 'arc', start: [0, rc], center: [rc, rc], direction: 'ccw' },
  ],
});
const bossOnPlate = (bx, by, br) => [
  { id: 'ps', kind: 'sketch', ...roundedRect(60, 40, 8) },
  { id: 'p', kind: 'extrude', sketch: 'ps', height: 10 },
  { id: 'bs', kind: 'sketch', profile: 'circle', center: [bx, by], radius: br },
  { id: 'b', kind: 'extrude', sketch: 'bs', height: 15, from: 10 },
  { id: 'u', kind: 'union', target: 'p', tool: 'b' },
];
const footEdges = brep => brep.edges.filter(e => e.name.includes('b.side') && e.name.includes('p.top')).map(e => e.name);
// Plate 60 × 40 × 10 with 8 mm corners, plus a 6 mm boss 15 high.
const PLATE_AND_BOSS = (2400 - (4 - PI) * 64) * 10 + PI * 36 * 15;
/** A circular concave fillet ρ round a boss of radius R: Pappus, section ρ²(1 − π/4) at R + ρ(10 − 3π)/(3(4 − π)). */
const footFilletVolume = (R, rho) => 2 * PI * (R + rho * (10 - 3 * PI) / (3 * (4 - PI))) * rho * rho * (1 - PI / 4);

test('#28905: G2 and circular boss-foot fillets running beside a rounded plate corner are strictly valid; circular volume exact', () => {
  for (const [bx, by] of [[30, 20], [50, 30]]) {
    const base = bossOnPlate(bx, by, 6), u = evalOut(base, 'u');
    strict(u, `boss at ${bx},${by}`);
    close(volumeOf(u), PLATE_AND_BOSS, 1e-9, `boss at ${bx},${by}`);
    const foot = footEdges(u);
    assert.ok(foot.length >= 1, 'foot edges found');
    const circular = evalOut([...base, { id: 'f', kind: 'fillet', target: 'u', edges: foot, radius: 3 }], 'f');
    strict(circular, `circular foot fillet at ${bx},${by}`);
    close(volumeOf(circular) - PLATE_AND_BOSS, footFilletVolume(6, 3), 1e-4, `circular foot fillet volume at ${bx},${by}`);
    const g2 = evalOut([...base, { id: 'f', kind: 'fillet', target: 'u', edges: foot, radius: 3, section: { kind: 'g2', tension: 0.5 } }], 'f');
    strict(g2, `G2 foot fillet at ${bx},${by}`);
    assert.ok(volumeOf(g2) > PLATE_AND_BOSS, 'a concave G2 fillet adds material');
  }
});

test('#28905: a foot fillet rolling off the plate where the boss is flush with the rounded corner is refused with a structured diagnostic', () => {
  const base = bossOnPlate(52, 32, 8), u = evalOut(base, 'u');
  strict(u, 'flush corner boss');
  assert.throws(
    () => evalOut([...base, { id: 'f', kind: 'fillet', target: 'u', edges: footEdges(u), radius: 2, section: { kind: 'g2', tension: 0.5 } }], 'f'),
    error => /CONTACT_LEAVES_FACE/.test(String(error.message ?? error)),
  );
});
