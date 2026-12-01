import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
  exportStep,
  faceGeometry,
  importStep,
  massPropertiesOf,
  outputOf,
} from '../dist/index.js';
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
