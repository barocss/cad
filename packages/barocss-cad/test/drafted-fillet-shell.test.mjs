import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
  exportStep,
  extrudeSurfaceSheet,
  faceGeometry,
  importStep,
  massPropertiesOf,
  outputOf,
  replaceFaceWithSheet,
} from '../dist/index.js';
import { brepMassProperties } from '../dist/brep/solid-mass.js';
import { finishBrepEdges } from '../dist/blend/edge-finish.js';
import { generalShell } from '../dist/blend/general-shell.js';
import { transformBrep } from '../dist/brep/brep-transform.js';
import { dot, len, scale, sub, unit } from '../dist/core/vec3.js';

const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };

function evalLast(features) {
  const res = evaluateCadPart({ ...emptyCadPart('drafted_fillet_shell'), features });
  return outputOf(res, features[features.length - 1].id);
}

function assertStrictValid(brep, label, expectedShells = 1, expectedGenus = 0) {
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `${label}: strict B-rep failed: ${chk.issues.join('; ')}`);
  assert.equal(brep.bodies.length, 1, `${label}: expected 1 solid body`);
  assert.equal(brep.bodies[0].kind, 'solid', `${label}: expected solid body`);
  assert.equal(brep.shells.length, expectedShells, `${label}: expected ${expectedShells} shell(s)`);
  for (const sh of brep.shells) assert.equal(sh.closed, true, `${label}: shell ${sh.id} not closed`);
  for (const topo of chk.topology) assert.equal(topo.genus, expectedGenus, `${label}: expected genus ${expectedGenus}`);
}

function assertExactWallThickness(outerBrep, shellBrep, t, openSet, label) {
  const outerPlanes = [];
  const outerCyls = [];
  for (const f of outerBrep.faces) {
    let g;
    try { g = faceGeometry(f, 100); } catch { continue; }
    if (g.kind === 'plane') outerPlanes.push({ n: unit(g.n), o: g.o, open: !!(f.name && openSet.has(f.name)) });
    else if (g.kind === 'cylinder') outerCyls.push({ c: g.c, a: unit(g.a), r: g.r, out: g.out });
  }
  let innerFaces = 0;
  for (const f of shellBrep.faces) {
    let g;
    try { g = faceGeometry(f, 100); } catch { continue; }
    if (g.kind === 'plane') {
      const n = unit(g.n);
      const isOuter = outerPlanes.some(op => len(sub(op.n, n)) < 1e-6 && Math.abs(dot(sub(g.o, op.o), op.n)) < 1e-4);
      if (isOuter) continue;
      const match = outerPlanes.find(op => !op.open && len(sub(op.n, scale(n, -1))) < 1e-6);
      assert.ok(match, `${label}: unexpected inner plane ${f.name}`);
      const dist = -dot(sub(g.o, match.o), match.n);
      assert.ok(Math.abs(dist - t) < 1e-7, `${label}: inner plane offset ${dist} != ${t}`);
      innerFaces++;
    } else if (g.kind === 'cylinder') {
      const a = unit(g.a);
      const isOuter = outerCyls.some(oc => oc.out === g.out && Math.abs(oc.r - g.r) < 1e-4 && len(sub(oc.a, a)) < 1e-5);
      if (isOuter) continue;
      const match = outerCyls.find(
        oc => oc.out > 0 && g.out < 0 && len(sub(oc.a, a)) < 1e-5 && len(sub(sub(g.c, oc.c), scale(a, dot(sub(g.c, oc.c), a)))) < 1e-4,
      );
      assert.ok(match, `${label}: unexpected inner cylinder ${f.name}`);
      assert.ok(Math.abs(g.r - (match.r - t)) < 1e-7, `${label}: inner cylinder radius ${g.r} != ${match.r - t}`);
      innerFaces++;
    }
  }
  assert.ok(innerFaces > 0, `${label}: expected inner offset faces`);
}

/**
 * Independent analytical volume oracle for a shelled drafted rectangular box (W x D x H, inward draft θ)
 * with top open (or closed): the inner cavity is itself a drafted frustum of the same draft θ shifted inward
 * by t along every kept wall normal, with fillet radius R_in = R - t.
 */
function independentCavityVolume({ W, D, H, draftDeg, filletKind, R, t, openTop }) {
  const th = draftDeg * Math.PI / 180;
  const insetXY = t * Math.tan(th) + t / Math.cos(th);
  const hIn = openTop ? H - t : H - 2 * t;
  const baseFeats = [
    { id: 'sk', kind: 'sketch', plane: XY, profile: 'rectangle', min: [insetXY, insetXY], max: [W - insetXY, D - insetXY] },
    { id: 'ex', kind: 'extrude', sketch: 'sk', height: hIn, draft: draftDeg },
  ];
  const baseBrep = evalLast(baseFeats).brep;
  const rIn = R - t;
  if (!(rIn > 1e-9)) return massPropertiesOf(evalLast(baseFeats)).volume;
  const vert = baseBrep.edges.map(e => e.name).filter(n => /side\d+\|ex\.side\d+/.test(n));
  const bot = baseBrep.edges.map(e => e.name).filter(n => /bottom/.test(n));
  const edges = filletKind === 'vert' ? vert : filletKind === 'bot' ? bot : [...vert, ...bot];
  return massPropertiesOf(evalLast([...baseFeats, { id: 'fil', kind: 'fillet', target: 'ex', edges, radius: rIn }])).volume;
}

const baseDrafted = evalLast([
  { id: 'sk', kind: 'sketch', plane: XY, profile: 'rectangle', min: [0, 0], max: [60, 40] },
  { id: 'ex', kind: 'extrude', sketch: 'sk', height: 25, draft: 6 },
]).brep;
const vertEdges = baseDrafted.edges.map(e => e.name).filter(n => /side\d+\|ex\.side\d+/.test(n));
const botEdges = baseDrafted.edges.map(e => e.name).filter(n => /bottom/.test(n));
const topEdges = baseDrafted.edges.map(e => e.name).filter(n => /top/.test(n));

test('#1165 Extrude(draft: 6°) -> Fillet(vertical edges) -> Shell(open: top) produces exact valid thin-walled solid', () => {
  for (const [label, edges, checkOracle] of [
    ['1 vertical edge', [vertEdges[0]], false],
    ['all 4 vertical edges', vertEdges, true],
  ]) {
    const outerFeats = [
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 25, draft: 6 },
      { id: 'fil', kind: 'fillet', target: 'ex', edges, radius: 4 },
    ];
    const outer = evalLast(outerFeats);
    const shelled = evalLast([...outerFeats, { id: 'sh', kind: 'shell', target: 'fil', thickness: 2.5, open: ['ex.top'] }]);
    assertStrictValid(shelled.brep, label, 1);
    assertExactWallThickness(outer.brep, shelled.brep, 2.5, new Set(['ex.top']), label);
    const vOuter = massPropertiesOf(outer).volume;
    const vShell = massPropertiesOf(shelled).volume;
    assert.ok(vShell > 0 && vShell < vOuter, `${label}: volume out of range`);
    if (checkOracle) {
      const vExpected = vOuter - independentCavityVolume({ W: 60, D: 40, H: 25, draftDeg: 6, filletKind: 'vert', R: 4, t: 2.5, openTop: true });
      assert.ok(Math.abs(vShell - vExpected) / vExpected < 1e-6, `${label}: volume ${vShell} vs oracle ${vExpected}`);
    }
  }
});

test('#1165 Extrude(draft: 6°) -> Fillet(bottom edges) -> Shell(open: top) avoids SHELL_REGIONS_SHARP and preserves exact wall/volume', () => {
  for (const [label, edges, checkOracle] of [
    ['1 bottom edge', [botEdges[0]], false],
    ['all 4 bottom edges', botEdges, true],
  ]) {
    const outerFeats = [
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 25, draft: 6 },
      { id: 'fil', kind: 'fillet', target: 'ex', edges, radius: 4 },
    ];
    const outer = evalLast(outerFeats);
    const shelled = evalLast([...outerFeats, { id: 'sh', kind: 'shell', target: 'fil', thickness: 2.5, open: ['ex.top'] }]);
    assertStrictValid(shelled.brep, label, 1);
    assertExactWallThickness(outer.brep, shelled.brep, 2.5, new Set(['ex.top']), label);
    if (checkOracle) {
      const vOuter = massPropertiesOf(outer).volume;
      const vShell = massPropertiesOf(shelled).volume;
      const vExpected = vOuter - independentCavityVolume({ W: 60, D: 40, H: 25, draftDeg: 6, filletKind: 'bot', R: 4, t: 2.5, openTop: true });
      assert.ok(Math.abs(vShell - vExpected) / vExpected < 1e-6, `${label}: volume ${vShell} vs oracle ${vExpected}`);
    }
  }
});

test('#1165 Extrude(draft: 6°) -> Fillet(4 vertical + 4 bottom with corner spheres) -> Shell(open: top)', () => {
  const outerFeats = [
    { id: 'sk', kind: 'sketch', plane: XY, profile: 'rectangle', min: [0, 0], max: [60, 40] },
    { id: 'ex', kind: 'extrude', sketch: 'sk', height: 25, draft: 6 },
    { id: 'fil', kind: 'fillet', target: 'ex', edges: [...vertEdges, ...botEdges], radius: 4 },
  ];
  const outer = evalLast(outerFeats);
  const shelled = evalLast([...outerFeats, { id: 'sh', kind: 'shell', target: 'fil', thickness: 2.5, open: ['ex.top'] }]);
  assertStrictValid(shelled.brep, '4 vert + 4 bot', 1);
  assertExactWallThickness(outer.brep, shelled.brep, 2.5, new Set(['ex.top']), '4 vert + 4 bot');
  const vOuter = massPropertiesOf(outer).volume;
  const vShell = massPropertiesOf(shelled).volume;
  const vExpected = vOuter - independentCavityVolume({ W: 60, D: 40, H: 25, draftDeg: 6, filletKind: 'both', R: 4, t: 2.5, openTop: true });
  assert.ok(Math.abs(vShell - vExpected) / vExpected < 1e-6, `4 vert + 4 bot: volume ${vShell} vs oracle ${vExpected}`);
});

test('#1165 closed shell, through-open shell, bottom-open top-filleted shell, outward/steep draft, and R <= t', () => {
  const matrix = [
    { label: 'closed 4 vert', draft: 6, edges: vertEdges, r: 4, t: 2.5, open: [], shells: 2 },
    { label: 'closed 4 bot', draft: 6, edges: botEdges, r: 4, t: 2.5, open: [], shells: 2 },
    { label: 'open top+bottom 4 vert', draft: 6, edges: vertEdges, r: 4, t: 2.5, open: ['ex.top', 'ex.bottom'], shells: 1, genus: 1 },
    { label: 'open bottom 4 top', draft: 6, edges: topEdges, r: 4, t: 2.5, open: ['ex.bottom'], shells: 1 },
    { label: 'outward draft -6° 4 vert', draft: -6, edges: vertEdges, r: 4, t: 2.5, open: ['ex.top'], shells: 1 },
    { label: 'steep draft 15° 4 vert', draft: 15, edges: vertEdges, r: 4, t: 2.5, open: ['ex.top'], shells: 1 },
    { label: 'R=2 < t=2.5 sharp inner', draft: 6, edges: vertEdges, r: 2, t: 2.5, open: ['ex.top'], shells: 1 },
    { label: 'R=2.5 == t=2.5 sharp inner', draft: 6, edges: vertEdges, r: 2.5, t: 2.5, open: ['ex.top'], shells: 1 },
  ];
  for (const c of matrix) {
    const outerFeats = [
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 25, draft: c.draft },
      { id: 'fil', kind: 'fillet', target: 'ex', edges: c.edges, radius: c.r },
    ];
    const outer = evalLast(outerFeats);
    const shelled = evalLast([...outerFeats, { id: 'sh', kind: 'shell', target: 'fil', thickness: c.t, open: c.open }]);
    assertStrictValid(shelled.brep, c.label, c.shells, c.genus ?? 0);
    assertExactWallThickness(outer.brep, shelled.brep, c.t, new Set(c.open), c.label);
  }
});

test('#1165 non-rectangular drafted hexagon and non-convex drafted L-shape with fillet + shell', () => {
  const hexLoop = Array.from({ length: 6 }, (_, i) => ({
    kind: 'line',
    start: [30 * Math.cos(i * Math.PI / 3), 30 * Math.sin(i * Math.PI / 3)],
  }));
  const hexBase = evalLast([
    { id: 'sk', kind: 'sketch', plane: XY, profile: 'loop', segments: hexLoop },
    { id: 'ex', kind: 'extrude', sketch: 'sk', height: 25, draft: 6 },
  ]).brep;
  const hexVert = hexBase.edges.map(e => e.name).filter(n => /side\d+\|ex\.side\d+/.test(n));
  const hexShelled = evalLast([
    { id: 'sk', kind: 'sketch', plane: XY, profile: 'loop', segments: hexLoop },
    { id: 'ex', kind: 'extrude', sketch: 'sk', height: 25, draft: 6 },
    { id: 'fil', kind: 'fillet', target: 'ex', edges: hexVert, radius: 4 },
    { id: 'sh', kind: 'shell', target: 'fil', thickness: 2.5, open: ['ex.top'] },
  ]);
  assertStrictValid(hexShelled.brep, 'drafted hexagon', 1);

  const lLoop = [[0, 0], [60, 0], [60, 20], [25, 20], [25, 45], [0, 45]].map(start => ({ kind: 'line', start }));
  const lShelled = evalLast([
    { id: 'sk', kind: 'sketch', plane: XY, profile: 'loop', segments: lLoop },
    { id: 'ex', kind: 'extrude', sketch: 'sk', height: 25, draft: 5 },
    { id: 'fil', kind: 'fillet', target: 'ex', edges: ['ex.side0|ex.side5'], radius: 4 },
    { id: 'sh', kind: 'shell', target: 'fil', thickness: 2.5, open: ['ex.top'] },
  ]);
  assertStrictValid(lShelled.brep, 'non-convex drafted L-shape', 1);
});

test('#1165 downstream Hole on shelled floor and STEP export/import round-trip', () => {
  for (const [label, edges] of [['4 vert', vertEdges], ['4 bot', botEdges]]) {
    const shellFeats = [
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 25, draft: 6 },
      { id: 'fil', kind: 'fillet', target: 'ex', edges, radius: 4 },
      { id: 'sh', kind: 'shell', target: 'fil', thickness: 2.5, open: ['ex.top'] },
    ];
    const shelled = evalLast(shellFeats);
    const vShell = massPropertiesOf(shelled).volume;

    // Downstream through-hole on bottom floor
    const holed = evalLast([
      ...shellFeats,
      { id: 'hl', kind: 'hole', target: 'sh', face: 'ex.bottom', center: [30, 20], radius: 4, through: true },
    ]);
    const holeChk = checkBrep(holed.brep, { strict: true });
    assert.equal(holeChk.valid, true, `${label} hole invalid: ${holeChk.issues}`);
    assert.equal(holeChk.topology[0].genus, 1, `${label} through-hole should have genus 1`);
    const vDrop = vShell - massPropertiesOf(holed).volume;
    assert.ok(Math.abs(vDrop - Math.PI * 16 * 2.5) < 1e-6, `${label} hole volume drop ${vDrop}`);

    // STEP export + import round-trip
    const stepText = exportStep(shelled.brep, { name: 'drafted_shell' });
    const imported = importStep(stepText);
    const impBrep = imported.brep ?? imported.bodies?.[0]?.brep ?? imported;
    const impChk = checkBrep(impBrep, { strict: true });
    assert.equal(impChk.valid, true, `${label} STEP round-trip invalid: ${impChk.issues}`);
    assert.equal(impBrep.faces.length, shelled.brep.faces.length, `${label} STEP face count mismatch`);
  }
});

test('#5348: 3-pt arc (R=35.1) circular (Ø12) curved-pipe shell 1.5mm succeeds with strict B-Rep & exact annular volume, and refuses t >= 6mm', () => {
  const chord = Math.hypot(36.8, 47.2);
  const R = 35.1;
  const h = Math.sqrt(R * R - (chord / 2) ** 2);
  const cx = 18.4 + (47.2 / chord) * h;
  const cz = 25.2 - (36.8 / chord) * h;
  const a0 = Math.atan2(1.6 - cz, 0 - cx);
  const a1 = Math.atan2(48.8 - cz, 36.8 - cx);
  let sweepAngle = a1 - a0;
  if (sweepAngle > Math.PI) sweepAngle -= 2 * Math.PI;
  if (sweepAngle < -Math.PI) sweepAngle += 2 * Math.PI;
  const half = sweepAngle / 2;
  const wm = Math.cos(half);
  const am = a0 + half;
  const p0 = [0, 0, 1.6];
  const p2 = [36.8, 0, 48.8];
  const p1 = [cx + (R / wm) * Math.cos(am), 0, cz + (R / wm) * Math.sin(am)];
  const path = { degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [p0, p1, p2], weights: [1, wm, 1] };
  const baseFeatures = [
    { id: 'sec', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6, plane: XY },
    { id: 'pipe', kind: 'sweep-curve', sketch: 'sec', path },
  ];
  const arcLen = R * Math.abs(sweepAngle);

  // Closed hollow curved pipe (t = 1.5 mm)
  const closed = evalLast([
    ...baseFeatures,
    { id: 'sh', kind: 'shell', target: 'pipe', thickness: 1.5, open: [] },
  ]);
  assertStrictValid(closed.brep, '#5348 closed curved-pipe shell', 2, 0);
  const expClosed = Math.PI * 36 * arcLen - Math.PI * 4.5 * 4.5 * (arcLen - 3);
  const volClosed = massPropertiesOf(closed).volume;
  assert.ok(Math.abs(volClosed - expClosed) / expClosed < 2e-3, `closed pipe volume ${volClosed} vs ${expClosed}`);

  // Open-ends hollow curved pipe (t = 1.5 mm)
  const opened = evalLast([
    ...baseFeatures,
    { id: 'sh', kind: 'shell', target: 'pipe', thickness: 1.5, open: ['pipe.start', 'pipe.end'] },
  ]);
  assertStrictValid(opened.brep, '#5348 open curved-pipe shell', 1, 1);
  const expOpen = Math.PI * (36 - 4.5 * 4.5) * arcLen;
  const volOpen = massPropertiesOf(opened).volume;
  assert.ok(Math.abs(volOpen - expOpen) / expOpen < 1e-4, `open pipe volume ${volOpen} vs ${expOpen}`);

  // Over-thick wall (t = 6.0 mm >= pipe radius 6 mm) must still be refused
  assert.throws(
    () => evalLast([
      ...baseFeatures,
      { id: 'sh', kind: 'shell', target: 'pipe', thickness: 6.0, open: [] },
    ]),
    /OFFSET_FOLDS|WALL_TOO_THIN|turns over/i,
  );
});

test('#5348: Union(Box, Cyl) -> Split(X=32) cutting plane accepts inward offset-face (-4 mm)', () => {
  const out = evalLast([
    { id: 'sk_b', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'bx', kind: 'extrude', sketch: 'sk_b', height: 30 },
    { id: 'sk_c', kind: 'sketch', profile: 'circle', center: [40, 40], radius: 15 },
    { id: 'cy', kind: 'extrude', sketch: 'sk_c', height: 40 },
    { id: 'u', kind: 'union', target: 'bx', tool: 'cy' },
    { id: 'sp', kind: 'split', target: 'u', axis: 'x', at: 32 },
    { id: 'off', kind: 'offset-face', target: 'sp/0', face: 'sp.cut.side1', distance: -4 },
  ]);
  assertStrictValid(out.brep, '#5348 split cutting plane offset-face', 1, 0);
  const maxX = Math.max(...out.brep.vertices.map(v => v.point[0]));
  assert.ok(Math.abs(maxX - 28) < 1e-4, `expected cut face shifted to X=28, got ${maxX}`);
  const vol = massPropertiesOf(out).volume;
  assert.ok(vol > 33000 && vol < 36000, `expected trimmed volume near 34520 mm³, got ${vol}`);
});

test('#5415: Draft angle re-edit (+12° -> -8° -> +15°) preserves side slanted edge TNP expect for downstream Fillet R3 & Shell 2 mm', () => {
  // Capture +12° side slanted edge signatures (`n1.side1|n2.draft.bottom`, `n1.side3|n2.draft.bottom`)
  const rad12 = (12 * Math.PI) / 180;
  const expectAtPlus12 = {
    'n1.side1|n2.draft.bottom': {
      kind: 'line',
      at: [50 - 15 * Math.tan(rad12), 0, 15],
      dir: [-Math.sin(rad12), 0, -Math.cos(rad12)],
      size: 30 / Math.cos(rad12),
    },
    'n1.side3|n2.draft.bottom': {
      kind: 'line',
      at: [50 - 15 * Math.tan(rad12), 40, 15],
      dir: [-Math.sin(rad12), 0, -Math.cos(rad12)],
      size: 30 / Math.cos(rad12),
    },
  };

  const evalChain = angle => evalLast([
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
    { id: 'n1', kind: 'extrude', sketch: 'n0', height: 30 },
    { id: 'n2', kind: 'draft', target: 'n1', faces: ['n1.side2'], angle, pull: '-z', neutral: 30 },
    { id: 'n3', kind: 'fillet', target: 'n2', edges: ['n1.side1|n2.draft.bottom', 'n1.side3|n2.draft.bottom'], radius: 3, expect: expectAtPlus12 },
    { id: 'n4', kind: 'shell', target: 'n3', thickness: 2, open: ['n1.top'] },
  ]);

  const out12 = evalChain(12);
  const outNeg8 = evalChain(-8);
  const out15 = evalChain(15);

  for (const [label, out] of [['+12°', out12], ['-8°', outNeg8], ['+15°', out15]]) {
    assertStrictValid(out.brep, `#5415 drafted side-edge fillet+shell at ${label}`, 1, 0);
  }
  const v12 = massPropertiesOf(out12).volume;
  const vNeg8 = massPropertiesOf(outNeg8).volume;
  const v15 = massPropertiesOf(out15).volume;
  assert.ok(vNeg8 > v12 && v12 > v15, `expected shell volume monotonic with outward expansion: V(-8°)=${vNeg8.toFixed(1)} > V(+12°)=${v12.toFixed(1)} > V(+15°)=${v15.toFixed(1)}`);

  // Adversarial counterexample: a genuinely perpendicular (90°) edge expectation must STILL refuse with [REFERENCE_MOVED]
  assert.throws(
    () => evalLast([
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
      { id: 'n1', kind: 'extrude', sketch: 'n0', height: 30 },
      { id: 'n2', kind: 'draft', target: 'n1', faces: ['n1.side2'], angle: -8, pull: '-z', neutral: 30 },
      {
        id: 'n3',
        kind: 'fillet',
        target: 'n2',
        edges: ['n1.side1|n2.draft.bottom'],
        radius: 3,
        expect: { 'n1.side1|n2.draft.bottom': { kind: 'line', at: [50, 20, 30], dir: [0, 1, 0], size: 40 } },
      },
    ]),
    err => err && /REFERENCE_MOVED/.test(err.message),
    'perpendicular (90°) expectation on a drafted edge must still refuse with [REFERENCE_MOVED]',
  );
});

test('#5448: arch replace-face -> 4-edge top-rim fillet (R2) -> closed/open shell (t=1, 2, 3 mm) preserves trimmed torus offset and stays fast', () => {
  const boxBrep = evalLast([
    { id: 'sk', kind: 'sketch', plane: XY, profile: 'rectangle', min: [-20, -15], max: [20, 15] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 25 },
  ]).brep;

  // Oversize shallow arch cylinder (80x80x5.08 mm, R ≈ 160.02 mm)
  const R = (40 * 40 + 5.08 * 5.08) / (2 * 5.08);
  const halfAng = Math.asin(40 / R);
  const arcCurve = {
    kind: 'curve', id: 'arch_arc', degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[-40, 0, 18], [0, 0, 18 + 40 * Math.tan(halfAng)], [40, 0, 18]],
    weights: [1, Math.cos(halfAng), 1],
  };
  const archSheet = extrudeSurfaceSheet({ id: 'arch', curves: [arcCurve], axis: [0, 1, 0], direction: 'symmetric', distance: 40 }).brep;
  const replaced = replaceFaceWithSheet(boxBrep, 'box.top', archSheet, { id: 'rep' });
  assertStrictValid(replaced, '#5448 replace-face arch', 1, 0);
  const vRep = brepMassProperties(replaced, 1).volume;
  // Exact arch-capped box volume: 30 * ( (23.08 - R)*40 + 20*sqrt(R^2 - 400) + R^2*asin(20/R) )
  const exactRepVol = 30 * ((23.08 - R) * 40 + 20 * Math.sqrt(R * R - 400) + R * R * Math.asin(20 / R));
  assert.ok(Math.abs(vRep - exactRepVol) < 0.2, `replaced arch vol ${vRep} vs exact ${exactRepVol}`);

  const topFace = replaced.faces.find(f => f.analytic?.kind === 'cylinder');
  assert.ok(topFace, 'arch cylinder face must exist');
  const topEdges = replaced.edges
    .filter(e => replaced.coedges.filter(c => c.edge === e.id).some(c => replaced.loops.find(l => l.id === c.loop)?.face === topFace.id))
    .map(e => e.name);
  assert.equal(topEdges.length, 4, 'expected 4 top rim edges');

  // Warm-up + timed 4-edge fillet (disjoint batching + adaptive NURBS tabulation)
  finishBrepEdges(replaced, topEdges, 2, 'fillet', 'f_warm');
  const t0 = performance.now();
  const filleted = finishBrepEdges(replaced, topEdges, 2, 'fillet', 'fillet1');
  const filletMs = performance.now() - t0;
  assertStrictValid(filleted, '#5448 filleted arch', 1, 0);
  const vFil = brepMassProperties(filleted, 1).volume;
  assert.ok(Math.abs(vFil - 27089.6) < 2, `filleted vol ${vFil} expected ~27089.6`);
  assert.equal(filleted.faces.filter(f => f.analytic?.kind === 'torus').length, 2, 'expected 2 torus fillet faces');
  assert.equal(filleted.faces.filter(f => f.analytic?.kind === 'cylinder').length, 3, 'expected 1 arch + 2 cylinder fillet faces');
  assert.ok(filletMs < 2000, `4-edge arch fillet took ${filletMs.toFixed(1)} ms (regression guard)`);

  // Shell t=1 mm (< R=2): must preserve 2 concentric inner torus faces (minorRadius = R - t = 1 mm) and 2 closed shells
  const sh1Closed = generalShell(filleted, 1, new Set(), 'sh1_closed');
  assertStrictValid(sh1Closed, '#5448 shell t=1 closed', 2, 0);
  assertExactWallThickness(filleted, sh1Closed, 1, new Set(), '#5448 shell t=1 closed');
  const innerTori1 = sh1Closed.faces.filter(f => f.analytic?.kind === 'torus' && f.name?.startsWith('sh1_closed'));
  assert.equal(innerTori1.length, 2, 't=1 < R=2 closed shell must contain 2 concentric inner torus faces');
  for (const tf of innerTori1) {
    assert.ok(Math.abs(tf.analytic.minorRadius - 1) < 1e-6, `inner torus minorRadius ${tf.analytic.minorRadius} != 1`);
  }
  const vSh1 = brepMassProperties(sh1Closed, 1).volume;
  assert.ok(vSh1 > 4900 && vSh1 < 5300, `t=1 closed shell vol ${vSh1} out of expected range`);

  // Shell t=2 mm (= R=2): closed, bottom-open, and side0-open (issue #5448 primary case)
  const sh2Closed = generalShell(filleted, 2, new Set(), 'sh2_closed');
  assertStrictValid(sh2Closed, '#5448 shell t=2 closed', 2, 0);
  assertExactWallThickness(filleted, sh2Closed, 2, new Set(), '#5448 shell t=2 closed');
  const sh2Open = generalShell(filleted, 2, new Set(['box.bottom']), 'sh2_open');
  assertStrictValid(sh2Open, '#5448 shell t=2 bottom-open', 1, 0);
  assertExactWallThickness(filleted, sh2Open, 2, new Set(['box.bottom']), '#5448 shell t=2 bottom-open');
  const sh2Side = generalShell(filleted, 2, new Set(['box.side0']), 'sh2_side');
  assertStrictValid(sh2Side, '#5448 shell t=2 side0-open', 1, 0);

  const vSh2Closed = brepMassProperties(sh2Closed, 1).volume;
  const vSh2Open = brepMassProperties(sh2Open, 1).volume;
  const vSh2Side = brepMassProperties(sh2Side, 1).volume;
  assert.ok(vSh2Closed > vSh2Side && vSh2Side > vSh2Open && vSh2Open > 0,
    `expected V(closed)=${vSh2Closed.toFixed(1)} > V(side0-open)=${vSh2Side.toFixed(1)} > V(bottom-open)=${vSh2Open.toFixed(1)} > 0`);

  // Shell t=3 mm (> R=2) and simultaneous 4 vertical + 4 top rim fillets -> shell 2 mm
  const sh3Open = generalShell(filleted, 3, new Set(['box.bottom']), 'sh3_open');
  assertStrictValid(sh3Open, '#5448 shell t=3 bottom-open', 1, 0);
  assert.ok(brepMassProperties(sh3Open, 1).volume > vSh2Open, 't=3 shell volume must exceed t=2');

  const vertEdges = replaced.edges.map(e => e.name).filter(n => /side\d+\|box\.side\d+/.test(n));
  const f8 = finishBrepEdges(replaced, [...vertEdges, ...topEdges], 2, 'fillet', 'f8');
  assertStrictValid(f8, '#5448 8-edge arch fillet', 1, 0);
  const sh8 = generalShell(f8, 2, new Set(['box.bottom']), 'sh8_open');
  assertStrictValid(sh8, '#5448 8-edge arch fillet shell 2mm', 1, 0);

  // Pillar 2 (tilted/off-origin frame): rotate & translate filleted arch solid and verify identical volume under shell
  const c = Math.cos(0.45), s = Math.sin(0.45);
  const tilted = transformBrep(filleted, { matrix: [c, 0, s, 0, 1, 0, -s, 0, c], offset: [37, -19, 11] });
  const shTilted = generalShell(tilted, 2, new Set(['box.bottom']), 'sh2_tilted');
  assertStrictValid(shTilted, '#5448 tilted off-origin arch shell', 1, 0);
  assert.ok(Math.abs(brepMassProperties(shTilted, 1).volume - vSh2Open) < 1e-2, 'tilted shell volume must match axis-aligned volume');

  // Pillar 3 (non-finite & excessive thickness refusal)
  assert.throws(() => generalShell(filleted, Number.NaN, new Set(), 'sh_nan'), /thickness|finite|positive/i);
  assert.throws(() => generalShell(filleted, 20, new Set(), 'sh_huge'), /SHELL_NO_HOLLOW|no hollow/i);
});
