import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
  finishBrepEdges,
  parseDxf,
  transformBrep,
  writeDxf,
} from '../dist/index.js';
import { fastTwoSum, twoDiff, twoSum } from '../dist/exact-proof/certified-predicates.js';

// ===========================================================================
// 1. #30832: Exact arithmetic twoSum / fastTwoSum / twoDiff overflow rescaling
// ===========================================================================

test('Wave 14 (#30832): twoSum, fastTwoSum, and twoDiff never return NaN when x is finite and bVirt overflows', () => {
  const a = -3 * 2 ** 970;
  const b = Number.MAX_VALUE;
  const [s, e] = twoSum(a, b);
  assert.equal(Number.isFinite(s), true, `expected finite sum, got ${s}`);
  assert.equal(Number.isFinite(e), true, `expected finite error term, got ${e}`);
  assert.equal(s, a + b);
  // Exact binary64 check via halved values: s/2 + e/2 === a/2 + b/2 exactly.
  const [hs, he] = twoSum(a * 0.5, b * 0.5);
  assert.equal(s, hs * 2);
  assert.equal(e, he * 2);

  // Symmetric order (|a| >= |b| -> fastTwoSum) and twoDiff.
  const [fs, fe] = fastTwoSum(b, a);
  assert.equal(Number.isFinite(fs), true);
  assert.equal(Number.isFinite(fe), true);
  assert.equal(fs, s);
  assert.equal(fe, e);

  const [ds, de] = twoDiff(b, -a);
  assert.equal(Number.isFinite(ds), true);
  assert.equal(Number.isFinite(de), true);
  assert.equal(ds, s);
  assert.equal(de, e);
});

// ===========================================================================
// 2. #30853: DXF MTEXT group 50 rotation in radians (AutoCAD DXF spec)
// ===========================================================================

test('Wave 14 (#30853): parseDxf interprets MTEXT group 50 as radians while preserving group 11/21 precedence and TEXT group 50 degrees', () => {
  const dxfText = [
    '0', 'SECTION',
    '2', 'ENTITIES',
    // MTEXT using group 50 in radians (pi/2 = 90 deg)
    '0', 'MTEXT', '8', '0',
    '10', '5', '20', '10', '40', '2.5',
    '50', String(Math.PI / 2),
    '1', 'RADIAN_90',
    // MTEXT using group 50 = pi/4 (45 deg)
    '0', 'MTEXT', '8', '0',
    '10', '15', '20', '20', '40', '3.0',
    '50', String(Math.PI / 4),
    '1', 'RADIAN_45',
    // MTEXT with both group 11/21 direction (30 deg) and group 50 -> group 11/21 takes precedence
    '0', 'MTEXT', '8', '0',
    '10', '25', '20', '30', '40', '3.0',
    '11', String(Math.cos(Math.PI / 6)), '21', String(Math.sin(Math.PI / 6)),
    '50', '1.5',
    '1', 'DIR_30',
    // TEXT uses group 50 in degrees (90 deg)
    '0', 'TEXT', '8', '0',
    '10', '0', '20', '0', '40', '2.5',
    '50', '90',
    '1', 'TEXT_DEG_90',
    '0', 'ENDSEC',
    '0', 'EOF',
  ].join('\n');

  const parsed = parseDxf(dxfText);
  assert.equal(parsed.document.entities.length, 4);
  const [m90, m45, mDir30, t90] = parsed.document.entities;
  assert.equal(m90.type, 'mtext');
  assert.ok(Math.abs(m90.rotation - 90) < 1e-9, `expected 90 deg, got ${m90.rotation}`);
  assert.equal(m45.type, 'mtext');
  assert.ok(Math.abs(m45.rotation - 45) < 1e-9, `expected 45 deg, got ${m45.rotation}`);
  assert.equal(mDir30.type, 'mtext');
  assert.ok(Math.abs(mDir30.rotation - 30) < 1e-9, `expected 30 deg from group 11/21, got ${mDir30.rotation}`);
  assert.equal(t90.type, 'text');
  assert.ok(Math.abs(t90.rotation - 90) < 1e-9, `expected TEXT 90 deg, got ${t90.rotation}`);

  // Round-trip through writeDxf (AC1015 emits group 11/21) -> parseDxf preserves exact rotation.
  const written = writeDxf(parsed.document, { version: 'AC1015' });
  const reparsed = parseDxf(written.text);
  assert.ok(Math.abs(reparsed.document.entities[0].rotation - 90) < 1e-6);
  assert.ok(Math.abs(reparsed.document.entities[1].rotation - 45) < 1e-6);
});

// ===========================================================================
// 3. #30827: Far-From-Origin Hollow-Solid Fillet Cavity Preservation
// ===========================================================================

test('Wave 14 (#30827): rounding all 12 outer edges of a hollowed 0.6x0.4x0.25 mm block at (100000,-200000,50000) preserves 2 shells and exact cavity', () => {
  const solidDoc = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [0.6, 0.4] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 0.25 },
    ],
  });
  const hollowDoc = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [0.6, 0.4] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 0.25 },
      { id: 'sh', kind: 'shell', target: 'ex', open: [], thickness: 0.03 },
    ],
  });

  const farOffset = { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [100000, -200000, 50000] };
  const movedHollow = transformBrep(hollowDoc.outputs[0].brep, farOffset);
  const movedSolid = transformBrep(solidDoc.outputs[0].brep, farOffset);

  const outerFaceIds = new Set(movedHollow.shells[0].faces);
  const loopToFace = new Map();
  for (const f of movedHollow.faces) for (const l of f.loops) loopToFace.set(l, f.id);
  const outerEdgeIds = new Set();
  for (const co of movedHollow.coedges) if (outerFaceIds.has(loopToFace.get(co.loop))) outerEdgeIds.add(co.edge);
  const outerEdges = movedHollow.edges.filter(e => outerEdgeIds.has(e.id)).map(e => e.name);
  assert.equal(outerEdges.length, 12);

  const filletedHollow = finishBrepEdges(movedHollow, outerEdges, 0.05, 'fillet', 'f1');
  const chk = checkBrep(filletedHollow, { strict: true });
  assert.equal(chk.valid, true, `strict check failed: ${JSON.stringify(chk.issues)}`);
  assert.equal(filletedHollow.shells.length, 2, 'inner cavity shell must remain intact');

  const solidVol = brepMassProperties(filletedHollow, 1).volume;
  // Exact analytical volume: filleted 0.6x0.4x0.25 block (r=0.05) minus intact inner cavity 0.54x0.34x0.19 = 0.02260088 mm^3
  assert.ok(Math.abs(solidVol - 0.02260088) < 1e-6, `expected 0.02260088 mm^3, got ${solidVol}`);

  const filletedOuter = finishBrepEdges(movedSolid, outerEdges, 0.05, 'fillet', 'f1');
  const cavityVol = brepMassProperties(filletedOuter, 1).volume - solidVol;
  const expectedCavity = 0.54 * 0.34 * 0.19;
  assert.ok(Math.abs(cavityVol - expectedCavity) < 1e-6, `cavity ${cavityVol} vs ${expectedCavity}`);
});
