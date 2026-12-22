import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeCurvatureCollapse,
  pruneLocalOffsetSelfIntersections,
  shellSolidResilient,
  evaluateCadPart,
  checkBrep,
  brepMassProperties,
  buildDomeOnFace,
  BrepError,
} from '../dist/index.js';

const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const evalLast = features => evaluateCadPart(doc(features)).outputs.at(-1).brep;

function makeBox(w = 40, d = 30, h = 20) {
  return evalLast([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
    { id: 'e', kind: 'extrude', sketch: 's', height: h },
  ]);
}

function makeFilletedBox(w = 40, d = 30, h = 20, r = 3, edges = ['e.side0|e.side1']) {
  return evalLast([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
    { id: 'e', kind: 'extrude', sketch: 's', height: h },
    { id: 'f', kind: 'fillet', target: 'e', edges, radius: r },
  ]);
}

function makeStadium(L = 30, R = 12, H = 20) {
  return evalLast([
    {
      id: 's', kind: 'sketch', profile: 'loop', segments: [
        { kind: 'line', start: [0, -R] },
        { kind: 'arc', start: [L, -R], center: [L, 0], direction: 'ccw' },
        { kind: 'line', start: [L, R] },
        { kind: 'arc', start: [0, R], center: [0, 0], direction: 'ccw' },
      ],
    },
    { id: 'e', kind: 'extrude', sketch: 's', height: H },
  ]);
}

function makeRoundedRect(w = 40, d = 30, r = 5, h = 20) {
  return evalLast([
    {
      id: 's', kind: 'sketch', profile: 'loop', segments: [
        { kind: 'line', start: [r, 0] },
        { kind: 'arc', start: [w - r, 0], center: [w - r, r], direction: 'ccw' },
        { kind: 'line', start: [w, r] },
        { kind: 'arc', start: [w, d - r], center: [w - r, d - r], direction: 'ccw' },
        { kind: 'line', start: [w - r, d] },
        { kind: 'arc', start: [r, d], center: [r, d - r], direction: 'ccw' },
        { kind: 'line', start: [0, d - r] },
        { kind: 'arc', start: [0, r], center: [r, r], direction: 'ccw' },
      ],
    },
    { id: 'e', kind: 'extrude', sketch: 's', height: h },
  ]);
}

function makeEllipseExtrude(rx = 22, ry = 14, h = 18) {
  return evalLast([
    {
      id: 's', kind: 'sketch', profile: 'equation-curve', mode: 'parametric',
      xExpr: `${rx} * cos(t)`, yExpr: `${ry} * sin(t)`,
      tMin: 0, tMax: 2 * Math.PI, rangeUnit: 'rad', samples: 48, close: 'none',
    },
    { id: 'e', kind: 'extrude', sketch: 's', height: h },
  ]);
}

function makeSplineExtrude(h = 18) {
  return evalLast([
    {
      id: 's', kind: 'sketch', profile: 'equation-curve', mode: 'parametric',
      xExpr: '20 * cos(t) + 2.5 * cos(3 * t)', yExpr: '20 * sin(t) + 2.5 * sin(3 * t)',
      tMin: 0, tMax: 2 * Math.PI, rangeUnit: 'rad', samples: 64, close: 'none',
    },
    { id: 'e', kind: 'extrude', sketch: 's', height: h },
  ]);
}

function makeLBracket(h = 20) {
  return evalLast([
    {
      id: 's', kind: 'sketch', profile: 'polygon',
      points: [[0, 0], [40, 0], [40, 15], [15, 15], [15, 35], [0, 35]],
    },
    { id: 'e', kind: 'extrude', sketch: 's', height: h },
  ]);
}

function assertStrictShelled(res, minRatio = 0.05, maxRatio = 0.99) {
  assert.equal(res.strictValid, true);
  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, chk.issues.join('\n'));
  assert.equal(res.innerShellClosed, true);
  assert.equal(res.selfIntersectionReport.closedInnerShellVerified, true);
  assert.ok(res.shelledVolumeMM3 > res.originalVolumeMM3 * minRatio, `shelledVol ${res.shelledVolumeMM3} too small vs ${res.originalVolumeMM3}`);
  assert.ok(res.shelledVolumeMM3 < res.originalVolumeMM3 * maxRatio, `shelledVol ${res.shelledVolumeMM3} not reduced vs ${res.originalVolumeMM3}`);
}

// === Pillar 1: Curvature-Exceeding Offset Collapse & Sliver-Fillet Collapse ===

test('01: analyzeCurvatureCollapse classifies healthy, sliver-collapse (r-t < 0.01mm), and full-collapse (t >= r)', () => {
  const filleted = makeFilletedBox(40, 30, 20, 3, ['e.side0|e.side1']);

  const healthy = analyzeCurvatureCollapse(filleted, 2, ['e.top']);
  assert.equal(healthy.sliverFaces.length, 0);
  assert.equal(healthy.collapsingFaces.length, 0);
  assert.equal(healthy.collapsible, true);

  const sliver = analyzeCurvatureCollapse(filleted, 2.995, ['e.top']);
  assert.equal(sliver.sliverFaces.length, 1);
  assert.equal(sliver.sliverFaces[0].collapseKind, 'sliver-collapse');
  assert.equal(sliver.sliverFaces[0].collapseTarget, 'sharp-edge');
  assert.equal(sliver.collapsible, true);
  assert.equal(sliver.hasSelfIntersectionRisk, true);

  const full = analyzeCurvatureCollapse(filleted, 4.5, ['e.top']);
  assert.equal(full.collapsingFaces.length, 1);
  assert.equal(full.collapsingFaces[0].collapseKind, 'full-collapse');
  assert.equal(full.collapsingFaces[0].collapseTarget, 'sharp-edge');
  assert.equal(full.collapsible, true);
});

test('02: filleted box (R=3) shells cleanly at exact equality t=3mm (full collapse to sharp inner edge)', () => {
  const body = makeFilletedBox(40, 30, 20, 3, ['e.side0|e.side1']);
  const res = shellSolidResilient(body, { thicknessMM: 3, openFaces: ['e.top'] });
  assertStrictShelled(res);
  assert.equal(res.collapseAnalysis.collapsingFaces.length, 1);
  assert.ok(res.collapsedFaceNames.length >= 1);
});

test('03: filleted box (R=3) shells cleanly at t=4mm > R (curvature-exceeding collapse)', () => {
  const body = makeFilletedBox(40, 30, 20, 3, ['e.side0|e.side1']);
  const res = shellSolidResilient(body, { thicknessMM: 4, openFaces: ['e.top'] });
  assertStrictShelled(res);
  assert.equal(res.collapseAnalysis.collapsingFaces.length, 1);
});

test('04: filleted box (R=3) shells cleanly at t=5mm >> R', () => {
  const body = makeFilletedBox(40, 30, 20, 3, ['e.side0|e.side1']);
  const res = shellSolidResilient(body, { thicknessMM: 5, openFaces: ['e.top'] });
  assertStrictShelled(res);
});

test('05: sliver-fillet collapse at t=2.995mm (r-t = 0.005mm < 0.01mm) succeeds with zero WALL_NEAR_RADIUS false refusal', () => {
  const body = makeFilletedBox(40, 30, 20, 3, ['e.side0|e.side1']);
  const res = shellSolidResilient(body, { thicknessMM: 2.995, openFaces: ['e.top'] });
  assertStrictShelled(res);
  assert.equal(res.routeUsed, 'sliver-collapse');
  assert.equal(res.collapseAnalysis.sliverFaces.length, 1);
});

test('06: 4-corner vertical filleted box (R=3) shells cleanly at sliver band t=2.996mm', () => {
  const body = makeFilletedBox(40, 30, 20, 3, [
    'e.side0|e.side1', 'e.side1|e.side2', 'e.side2|e.side3', 'e.side0|e.side3',
  ]);
  const res = shellSolidResilient(body, { thicknessMM: 2.996, openFaces: ['e.top'] });
  assertStrictShelled(res);
  assert.equal(res.routeUsed, 'sliver-collapse');
  assert.equal(res.collapseAnalysis.sliverFaces.length, 4);
});

test('07: 4-corner vertical filleted box (R=3) shells cleanly at t=4.5mm > R', () => {
  const body = makeFilletedBox(40, 30, 20, 3, [
    'e.side0|e.side1', 'e.side1|e.side2', 'e.side2|e.side3', 'e.side0|e.side3',
  ]);
  const res = shellSolidResilient(body, { thicknessMM: 4.5, openFaces: ['e.top'] });
  assertStrictShelled(res);
  assert.equal(res.collapseAnalysis.collapsingFaces.length, 4);
});

test('08: closed hollow shell of filleted box at t=4mm > R produces 2 closed shells (outer + inner cavity)', () => {
  const body = makeFilletedBox(40, 30, 20, 3, ['e.side0|e.side1']);
  const res = shellSolidResilient(body, { thicknessMM: 4 });
  assertStrictShelled(res);
  assert.equal(res.brep.shells.length, 2);
});

test('09: globally over-thick cylinder (R=5, t=6) reports collapsible=false and refuses cleanly', () => {
  const cyl = evalLast([
    { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 },
    { id: 'e', kind: 'extrude', sketch: 'c', height: 20 },
  ]);
  const analysis = analyzeCurvatureCollapse(cyl, 6, ['e.top']);
  assert.equal(analysis.collapsible, false);
  assert.throws(() => shellSolidResilient(cyl, { thicknessMM: 6, openFaces: ['e.top'] }));
});

// === Pillar 2: Local Self-Intersection Trimming & SSI Diagnostics ===

test('10: pruneLocalOffsetSelfIntersections computes pairwise SSI across collapsed-fillet support faces', () => {
  const body = makeFilletedBox(40, 30, 20, 3, ['e.side0|e.side1']);
  const report = pruneLocalOffsetSelfIntersections(body, 4, ['e.top']);
  assert.ok(report.pairsChecked >= 1);
  assert.ok(report.ssiChainsComputed >= 1);
  assert.equal(report.closedInnerShellVerified, true);
  assert.ok(report.pairs.some(p => p.viaCollapsedFace !== undefined));
});

test('11: pruneLocalOffsetSelfIntersections inspects curved/reentrant pairs on 4-corner filleted box', () => {
  const body = makeFilletedBox(40, 30, 20, 3, [
    'e.side0|e.side1', 'e.side1|e.side2', 'e.side2|e.side3', 'e.side0|e.side3',
  ]);
  const report = pruneLocalOffsetSelfIntersections(body, 4, ['e.top']);
  assert.ok(report.pairsChecked >= 4);
  assert.ok(report.ssiChainsComputed >= 4);
  assert.equal(report.closedInnerShellVerified, true);
});

test('12: L-bracket concave corner shell succeeds with both sharp and arc joins', () => {
  const lbr = makeLBracket(20);
  const sharpRes = shellSolidResilient(lbr, { thicknessMM: 2, openFaces: ['e.top'], join: 'sharp' });
  assertStrictShelled(sharpRes);

  const arcRes = shellSolidResilient(lbr, { thicknessMM: 2, openFaces: ['e.top'], join: 'arc' });
  assertStrictShelled(arcRes);
});

// === Pillar 3: 2D-Curved Extrusion, Multi-Face-Removed, Thick-Wall & Dome Shell Gate ===

test('13: 2D-curved parametric ellipse extrusion shells cleanly with top open', () => {
  const ell = makeEllipseExtrude(22, 14, 18);
  const res = shellSolidResilient(ell, { thicknessMM: 2, openFaces: ['e.top'] });
  assertStrictShelled(res);
});

test('14: 2D-curved parametric ellipse extrusion shells cleanly with top + bottom open (elliptical tube)', () => {
  const ell = makeEllipseExtrude(22, 14, 18);
  const res = shellSolidResilient(ell, { thicknessMM: 2, openFaces: ['e.top', 'e.bottom'] });
  assertStrictShelled(res);
});

test('15: 2D-curved parametric ellipse extrusion shells cleanly as closed hollow body', () => {
  const ell = makeEllipseExtrude(22, 14, 18);
  const res = shellSolidResilient(ell, { thicknessMM: 1.5 });
  assertStrictShelled(res);
  assert.equal(res.brep.shells.length, 2);
});

test('16: 2D-curved closed NURBS spline extrusion shells cleanly with top open', () => {
  const spl = makeSplineExtrude(18);
  const res = shellSolidResilient(spl, { thicknessMM: 1.5, openFaces: ['e.top'] });
  assertStrictShelled(res);
});

test('17: 2D-curved closed NURBS spline extrusion shells cleanly with top + bottom open', () => {
  const spl = makeSplineExtrude(18);
  const res = shellSolidResilient(spl, { thicknessMM: 1.5, openFaces: ['e.top', 'e.bottom'] });
  assertStrictShelled(res);
});

test('18: stadium (line+arc) extrusion shells cleanly with top open and with curved arc wall opened', () => {
  const stad = makeStadium(30, 12, 20);
  const topOpen = shellSolidResilient(stad, { thicknessMM: 2, openFaces: ['e.top'] });
  assertStrictShelled(topOpen);

  const curvedWall = stad.faces.find(f => f.name?.includes('side1'))?.name ?? 'e.side1';
  const arcOpen = shellSolidResilient(stad, { thicknessMM: 2, openFaces: ['e.top', curvedWall] });
  assertStrictShelled(arcOpen);
  assert.ok(arcOpen.shelledVolumeMM3 < topOpen.shelledVolumeMM3);
});

test('19: rounded rectangle extrusion shells cleanly with corner arc wall opened + top open', () => {
  const rr = makeRoundedRect(40, 30, 5, 20);
  const res = shellSolidResilient(rr, { thicknessMM: 2, openFaces: ['e.top', 'e.side1'] });
  assertStrictShelled(res);
});

test('20: multi-face-removed box (2 adjacent faces and 3 faces open)', () => {
  const box = makeBox(40, 30, 20);
  const open2 = shellSolidResilient(box, { thicknessMM: 2, openFaces: ['e.top', 'e.side0'] });
  assertStrictShelled(open2);

  const open3 = shellSolidResilient(box, { thicknessMM: 2, openFaces: ['e.top', 'e.side0', 'e.side1'] });
  assertStrictShelled(open3);
  assert.ok(open3.shelledVolumeMM3 < open2.shelledVolumeMM3);
});

test('21: multi-face-removed filleted enclosure with thick wall t=4mm > R=3mm', () => {
  const body = makeFilletedBox(40, 30, 20, 3, ['e.side0|e.side1', 'e.side1|e.side2']);
  const res = shellSolidResilient(body, { thicknessMM: 4, openFaces: ['e.top', 'e.side3'] });
  assertStrictShelled(res);
});

test('22: per-face variable wall thickness (thick floor 4mm, thinner walls 2mm)', () => {
  const box = makeBox(40, 30, 20);
  const res = shellSolidResilient(box, {
    thicknessMM: 2,
    openFaces: ['e.top'],
    perFaceThickness: { 'e.bottom': 4 },
  });
  assertStrictShelled(res);
  assert.equal(res.routeUsed, 'per-face');
  // 40*30*20 - 36*26*16 = 24000 - 14976 = 9024 mm^3
  assert.ok(Math.abs(res.shelledVolumeMM3 - 9024) < 1e-3, `expected 9024, got ${res.shelledVolumeMM3}`);
});

test('23: domed cylinder solid shells cleanly with bottom open (dome shell gate)', () => {
  const cyl = evalLast([
    { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
    { id: 'e', kind: 'extrude', sketch: 'c', height: 15 },
  ]);
  const domed = buildDomeOnFace({ brep: cyl, face: 'e.top', height: 6, shape: 'spherical' }).brep;
  assert.equal(checkBrep(domed, { strict: true }).valid, true);
  const res = shellSolidResilient(domed, { thicknessMM: 1.5, openFaces: ['e.bottom'] });
  assertStrictShelled(res);
});

test('24: thick-wall holed block shells cleanly and invalid thickness throws BrepError', () => {
  const holed = evalLast([
    {
      id: 's', kind: 'sketch', profile: 'rectangle', min: [-20, -15], max: [20, 15],
      holes: [[{ kind: 'arc', start: [5, 0], center: [0, 0], direction: 'cw' }]],
    },
    { id: 'e', kind: 'extrude', sketch: 's', height: 20 },
  ]);
  const res = shellSolidResilient(holed, { thicknessMM: 3, openFaces: ['e.top'] });
  assertStrictShelled(res);

  assert.throws(
    () => shellSolidResilient(holed, { thicknessMM: 0 }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  assert.throws(
    () => analyzeCurvatureCollapse(holed, -1),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
});

test('25: holed block (40x30x20, Ø12 through-hole) -> Fillet R2 all 16 sharp edges -> Shell 2mm open top opens cleanly with genus 1 and exact wall volume', () => {
  const holed = evalLast([
    { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [-20, -15], max: [20, 15] },
    { id: 'e1', kind: 'extrude', sketch: 'sk1', height: 20 },
    { id: 'h1', kind: 'hole', target: 'e1', face: 'e1.top', center: [0, 0], radius: 6, depth: 20 },
  ]);
  const loopToFace = new Map();
  for (const f of holed.faces) for (const lid of f.loops) loopToFace.set(lid, f.id);
  const edgeToFaces = new Map();
  for (const c of holed.coedges) {
    const fid = loopToFace.get(c.loop);
    if (!edgeToFaces.has(c.edge)) edgeToFaces.set(c.edge, new Set());
    edgeToFaces.get(c.edge).add(fid);
  }
  const faceById = new Map(holed.faces.map(f => [f.id, f]));
  const sharpEdgeNames = holed.edges.filter(e => {
    const fids = [...(edgeToFaces.get(e.id) ?? [])];
    if (fids.length !== 2) return false;
    const f0 = faceById.get(fids[0]), f1 = faceById.get(fids[1]);
    return !(f0.analytic?.kind === 'cylinder' && f1.analytic?.kind === 'cylinder');
  }).map(e => e.name);
  assert.equal(sharpEdgeNames.length, 16, 'expected 16 sharp edges on holed block');

  const filleted = evalLast([
    { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [-20, -15], max: [20, 15] },
    { id: 'e1', kind: 'extrude', sketch: 'sk1', height: 20 },
    { id: 'h1', kind: 'hole', target: 'e1', face: 'e1.top', center: [0, 0], radius: 6, depth: 20 },
    { id: 'f1', kind: 'fillet', target: 'h1', edges: sharpEdgeNames, radius: 2 },
  ]);
  const filletedVol = brepMassProperties(filleted, 1).volume;
  // Exact inner cavity when R = t = 2: 36x26x18 prism minus center boss Ø16 (R=8) x 18
  const expectedShellVol = filletedVol - (36 * 26 * 18 - Math.PI * 64 * 18);

  // Path A: evaluateCadPart (generalShell)
  const shelledPart = evalLast([
    { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [-20, -15], max: [20, 15] },
    { id: 'e1', kind: 'extrude', sketch: 'sk1', height: 20 },
    { id: 'h1', kind: 'hole', target: 'e1', face: 'e1.top', center: [0, 0], radius: 6, depth: 20 },
    { id: 'f1', kind: 'fillet', target: 'h1', edges: sharpEdgeNames, radius: 2 },
    { id: 'sh1', kind: 'shell', target: 'f1', open: ['e1.top'], thickness: 2 },
  ]);
  const chkPart = checkBrep(shelledPart, { strict: true });
  assert.equal(chkPart.valid, true, `strict checkBrep failed: ${chkPart.issues.join('; ')}`);
  assert.equal(chkPart.topology[0]?.genus, 1, `expected genus 1 (single through-hole), got ${chkPart.topology[0]?.genus}`);
  const z20PlanesPart = shelledPart.faces.filter(
    f => f.analytic?.kind === 'plane' && Math.abs(f.analytic.origin[2] - 20) < 0.05 && Math.abs(f.analytic.normal[2]) > 0.9,
  );
  assert.equal(z20PlanesPart.length, 0, 'top face Z=20 must be completely open (zero partial crescent remnants)');
  const volPart = brepMassProperties(shelledPart, 1).volume;
  assert.ok(Math.abs(volPart - expectedShellVol) < 1e-2, `expected wall volume ~${expectedShellVol.toFixed(2)}, got ${volPart.toFixed(2)}`);

  // Path B: shellSolidResilient directly on the filleted B-rep
  const res = shellSolidResilient(filleted, { thicknessMM: 2, openFaces: ['e1.top'] });
  assertStrictShelled(res);
  assert.equal(checkBrep(res.brep, { strict: true }).topology[0]?.genus, 1);
  assert.ok(Math.abs(res.shelledVolumeMM3 - expectedShellVol) < 1e-2, `expected wall volume ~${expectedShellVol.toFixed(2)}, got ${res.shelledVolumeMM3.toFixed(2)}`);
});
