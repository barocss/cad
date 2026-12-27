import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, checkOutput, evaluateCadPart, exportStep, importStep, loadCadPart, massPropertiesOf, outputOf, saveCadPart, tessellateBrep, writeDxf } from '@barocss/cad';
import { flatPatternDxf, flatPatternOf, registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

function doc(features, parameters = {}) {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features };
}

function openMeshEdges(brep) {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 });
  const P = mesh.positions, I = mesh.indices;
  const key = i => `${Math.round(P[3 * i] * 1e6)},${Math.round(P[3 * i + 1] * 1e6)},${Math.round(P[3 * i + 2] * 1e6)}`;
  const counts = new Map();
  for (let t = 0; t < I.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = key(I[t + k]), b = key(I[t + ((k + 1) % 3)]);
      const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
      counts.set(edge, (counts.get(edge) ?? 0) + 1);
    }
  }
  let open = 0;
  for (const n of counts.values()) if (n !== 2) open++;
  return open;
}

function faceVerts(brep, faceNamePrefix) {
  const faceIds = new Set(brep.faces.filter(f => f.name === faceNamePrefix || f.name?.startsWith(`${faceNamePrefix}#`)).map(f => f.id));
  const loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const edges = new Map(brep.edges.map(e => [e.id, e]));
  const pts = [];
  for (const ce of brep.coedges) {
    if (!faceIds.has(loopFace.get(ce.loop))) continue;
    for (const p of edges.get(ce.edge).curve.controlPoints) pts.push(p);
  }
  return pts;
}

function near(a, b, tol = 1e-5, label = '') {
  assert.ok(Math.abs(a - b) <= tol, `${label ? `${label}: ` : ''}${a} != ${b} (diff ${Math.abs(a - b)})`);
}

function assertValidSolid(out, label = '') {
  const brep = checkBrep(out.brep, { strict: true });
  assert.equal(brep.valid, true, `${label} strict brep invalid: ${brep.issues.join('; ')}`);
  assert.deepEqual(brep.issues, []);
  const chk = checkOutput(out);
  assert.equal(chk.valid, true, `${label} checkOutput invalid: ${chk.issues.join('; ')}`);
  assert.equal(openMeshEdges(out.brep), 0, `${label} open mesh edges`);
}

test('sheet-flange cornerOverlap (butt / partial / full): 3D reach, clearances, strict B-rep, and flat pattern DXF', () => {
  const W = 80, H = 50, T = 2, R = 2, K = 0.4, L = 24;
  for (const cornerOverlap of ['butt', 'partial', 'full']) {
    const gap = 0.3;
    const snap = evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [W, H] },
      { id: 'p', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: R, kFactor: K },
      { id: 'f1', kind: 'sheet-flange', target: 'p', edge: 'p.side1|p.top', length: L, cornerOverlap, cornerGap: gap, ...(cornerOverlap === 'partial' ? { overlapRatio: 0.6 } : {}) },
      { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'p.side0|p.top', length: L, cornerOverlap, cornerGap: gap, ...(cornerOverlap === 'partial' ? { overlapRatio: 0.6 } : {}) },
    ]));
    const out = outputOf(snap, 'f2');
    assertValidSolid(out, cornerOverlap);
    assert.equal(out.sheet.bends.length, 2);
    assert.equal(out.sheet.bends[1].cornerOverlap, cornerOverlap);
    assert.equal(out.sheet.bends[1].cornerGap, gap);

    // Check F2 (bottom edge y=0, leg along +X up to corner x=W) exact overlap along X!
    const f2OuterPts = faceVerts(out.brep, 'f2.leg.outer');
    const maxF2X = Math.max(...f2OuterPts.map(p => p[0]));
    const f1OuterPts = faceVerts(out.brep, 'f1.leg.outer');
    const maxF1MinY = Math.min(...f1OuterPts.map(p => p[1]));

    if (cornerOverlap === 'full') {
      near(maxF2X, W, 1e-5, 'full overlap reaches F1 outer wall (W)');
      near(maxF1MinY, T + gap, 1e-5, 'full underlap stops at T + gap');
    } else if (cornerOverlap === 'partial') {
      near(maxF2X, W - T + 0.6 * T, 1e-5, 'partial overlap covers 0.6*T');
      near(maxF1MinY, T + gap, 1e-5, 'partial underlap stops at T + gap');
    } else {
      const expectedButt = W - T - gap / Math.SQRT2;
      near(maxF2X, expectedButt, 1e-5, 'butt F2 stops at diagonal gap');
      near(maxF1MinY, T + gap / Math.SQRT2, 1e-5, 'butt F1 stops at diagonal gap');
    }

    const flat = flatPatternOf(out);
    assert.equal(flat.bends.length, 2);
    const dxf = flatPatternDxf(flat, { profile: 'shop' });
    const dxfText = writeDxf(dxf).text;
    assert.ok(dxfText.includes('OUTER_CUT') && dxfText.includes('BEND_UP'));
  }
});

test('sheet-flange cornerOverlap supports 4-sided closed tray, all flange positions, and non-90° bend angles', () => {
  const W = 90, H = 60, T = 1.5, R = 1.5, K = 0.42, L = 20;
  for (const position of ['material-inside', 'material-outside', 'bend-outside']) {
    const snap = evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [W, H] },
      { id: 'p', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: R, kFactor: K },
      { id: 'f1', kind: 'sheet-flange', target: 'p', edge: 'p.side0|p.top', length: L, position, cornerOverlap: 'full', cornerGap: 0.2 },
      { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'p.side1|p.top', length: L, position, cornerOverlap: 'full', cornerGap: 0.2 },
      { id: 'f3', kind: 'sheet-flange', target: 'f2', edge: 'p.side2|p.top', length: L, position, cornerOverlap: 'full', cornerGap: 0.2 },
      { id: 'f4', kind: 'sheet-flange', target: 'f3', edge: 'p.side3|p.top', length: L, position, cornerOverlap: 'full', cornerGap: 0.2 },
    ]));
    const out = outputOf(snap, 'f4');
    assertValidSolid(out, position);
    assert.equal(out.sheet.bends.length, 4, `${position} 4 bends`);
    const flat = flatPatternOf(out);
    assert.equal(flat.bends.length, 4, `${position} flat bends`);
    const mp = massPropertiesOf(out);
    assert.ok(mp.volume > 0);
  }

  // Non-90° angled corner (flared 60° pan and inward 115° return box) with mitered closed corners:
  for (const angle of [60, 115]) {
    const snap = evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [70, 50] },
      { id: 'p', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.4 },
      { id: 'f1', kind: 'sheet-flange', target: 'p', edge: 'p.side1|p.top', length: 18, angle, cornerOverlap: 'full', cornerGap: 0.25 },
      { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'p.side0|p.top', length: 18, angle, cornerOverlap: 'full', cornerGap: 0.25 },
    ]));
    const out = outputOf(snap, 'f2');
    assertValidSolid(out, `angle ${angle}`);
    const flat = flatPatternOf(out);
    assert.equal(flat.bends.length, 2, `angle ${angle} flat`);
  }
});

test('sheet-flange cornerOverlap refusals and backward compatibility', () => {
  const base = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
    { id: 'p', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.4 },
    { id: 'f1', kind: 'sheet-flange', target: 'p', edge: 'p.side1|p.top', length: 30, angle: 135 },
  ];
  // Without cornerOverlap, inward-leaning flanges overlap at the corner -> FLANGES_COLLIDE:
  assert.throws(
    () => evaluateCadPart(doc([...base, { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'p.side0|p.top', length: 30, angle: 135 }])),
    e => e.code === 'FLANGES_COLLIDE',
  );
  // With cornerOverlap, they close cleanly without collision!
  const closedSnap = evaluateCadPart(doc([...base, { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'p.side0|p.top', length: 30, angle: 135, cornerOverlap: 'full', cornerGap: 0.25 }]));
  assertValidSolid(outputOf(closedSnap, 'f2'), '135deg closed');

  assert.throws(
    () => evaluateCadPart(doc([...base, { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'p.side0|p.top', length: 20, cornerOverlap: 'full', cornerGap: 0 }])),
    e => e.code === 'GAP_SIZE',
  );
  assert.throws(
    () => evaluateCadPart(doc([...base, { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'p.side0|p.top', length: 20, cornerOverlap: 'partial', overlapRatio: 1 }])),
    e => e.code === 'PARAMETER',
  );
});

test('sheet-perforate: hex, round, square, and slotted sketch-bounded arrays + bendMargin + flat pattern DXF & STEP', () => {
  const T = 1.5, R = 2, K = 0.4;
  // 1. Round & Hex bounded by rectangular & circular sketches on a flanged tray:
  const hexFeatures = [
    { id: 'baseSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 70] },
    { id: 'plate', kind: 'sheet-base', sketch: 'baseSk', thickness: T, bendRadius: R, kFactor: K },
    { id: 'f1', kind: 'sheet-flange', target: 'plate', edge: 'plate.side0|plate.top', length: 22, cornerOverlap: 'full', cornerGap: 0.2 },
    { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'plate.side1|plate.top', length: 22, cornerOverlap: 'full', cornerGap: 0.2 },
    { id: 'perfWin', kind: 'sketch', profile: 'rectangle', min: [15, 15], max: [80, 52] },
    { id: 'perf', kind: 'sheet-perforate', target: 'f2', face: 'plate.top', boundarySketch: 'perfWin', pattern: 'hex', holeSize: 6, pitch: 9, margin: 3, bendMargin: 5, angle: 0 },
  ];
  const snapHex = evaluateCadPart(doc(hexFeatures));
  const hexOut = outputOf(snapHex, 'perf');
  assertValidSolid(hexOut, 'hex perforate');
  const perfRep = hexOut.sheet.perforations?.[0];
  assert.ok(perfRep && perfRep.pattern === 'hex' && perfRep.holeCount >= 6, `got holeCount=${perfRep?.holeCount}`);

  // All hole vertices must stay strictly inside [15+3, 80-3] x [15+3, 52-3] (no clipped edge notches):
  const holeFaces = hexOut.brep.faces.filter(f => f.name?.startsWith('perf.hole'));
  assert.equal(holeFaces.length, perfRep.holeCount * 6);
  const edgesMap = new Map(hexOut.brep.edges.map(e => [e.id, e]));
  const loopFace = new Map(hexOut.brep.loops.map(l => [l.id, l.face]));
  const hIds = new Set(holeFaces.map(f => f.id));
  for (const ce of hexOut.brep.coedges) {
    if (!hIds.has(loopFace.get(ce.loop))) continue;
    for (const pt of edgesMap.get(ce.edge).curve.controlPoints) {
      assert.ok(pt[0] >= 18 - 1e-4 && pt[0] <= 77 + 1e-4, `hex hole x=${pt[0]} breached sketch margin`);
      assert.ok(pt[1] >= 18 - 1e-4 && pt[1] <= 49 + 1e-4, `hex hole y=${pt[1]} breached sketch margin`);
    }
  }

  const flat = flatPatternOf(hexOut);
  assert.equal(flat.bends.length, 2);
  // 1 outer loop + perfRep.holeCount inner cut loops:
  assert.equal(flat.loops.length, 1 + perfRep.holeCount);
  assert.equal(flat.loops.filter(l => !l.outer).length, perfRep.holeCount);
  const dxf = flatPatternDxf(flat, { profile: 'shop' });
  assert.equal(dxf.entities.filter(e => e.layer === 'INNER_CUT').length, perfRep.holeCount * 6);

  // Rigid transform carries perforations cleanly + STEP round-trip:
  const movedSnap = evaluateCadPart(doc([
    ...hexFeatures,
    { id: 'mv', kind: 'translate', target: 'perf', offset: [10, 20, 30] },
  ]));
  const movedOut = outputOf(movedSnap, 'mv');
  assert.equal(movedOut.sheet.perforations?.[0]?.holeCount, perfRep.holeCount);
  assert.equal(flatPatternOf(movedOut).loops.length, 1 + perfRep.holeCount);

  const stepText = exportStep(hexOut.brep, { name: 'perforated-tray' });
  const imported = importStep(stepText);
  assert.equal(imported.bodies.length, 1);
  assert.equal(checkBrep(imported, { strict: true }).valid, true);

  // 2. Round, Square, and Slotted patterns (circle sketch, inline profiles, whole-face perforation):
  const circSnap = evaluateCadPart(doc([
    { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] },
    { id: 'pl', kind: 'sheet-base', sketch: 'bs', thickness: 2, bendRadius: 2, kFactor: 0.4 },
    { id: 'cSk', kind: 'sketch', profile: 'circle', center: [40, 30], radius: 22 },
    { id: 'pRound', kind: 'sheet-perforate', target: 'pl', face: 'pl.top', boundarySketch: 'cSk', pattern: 'round', holeSize: 5, pitch: 8, margin: 2 },
  ]));
  const roundOut = outputOf(circSnap, 'pRound');
  assertValidSolid(roundOut, 'round perforate');
  const roundFlat = flatPatternOf(roundOut);
  const roundCount = roundOut.sheet.perforations[0].holeCount;
  assert.ok(roundCount >= 5);
  assert.equal(roundFlat.loops.filter(l => !l.outer).length, roundCount);
  const roundDxf = flatPatternDxf(roundFlat, { profile: 'shop' });
  assert.equal(roundDxf.entities.filter(e => e.layer === 'INNER_CUT' && e.type === 'circle').length, roundCount);

  const sqSlotSnap = evaluateCadPart(doc([
    { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [90, 70] },
    { id: 'pl', kind: 'sheet-base', sketch: 'bs', thickness: 1.5, bendRadius: 1.5, kFactor: 0.4 },
    { id: 'f1', kind: 'sheet-flange', target: 'pl', edge: 'pl.side0|pl.top', length: 20, cornerOverlap: 'butt', cornerGap: 0.25 },
    {
      id: 'pSq',
      kind: 'sheet-perforate',
      target: 'f1',
      face: 'pl.top',
      profiles: [[
        { kind: 'line', start: [8, 8] },
        { kind: 'line', start: [42, 8] },
        { kind: 'line', start: [42, 62] },
        { kind: 'line', start: [8, 62] },
      ]],
      pattern: 'square',
      holeSize: 6,
      pitch: 10,
      margin: 2,
      angle: 15,
    },
    {
      id: 'pSlot',
      kind: 'sheet-perforate',
      target: 'pSq',
      face: 'pl.top',
      profiles: [[
        { kind: 'line', start: [48, 8] },
        { kind: 'line', start: [82, 8] },
        { kind: 'line', start: [82, 62] },
        { kind: 'line', start: [48, 62] },
      ]],
      pattern: 'slotted',
      holeSize: 4,
      slotLength: 10,
      pitch: 13,
      pitchY: 8,
      margin: 2,
      bendMargin: 5,
    },
  ]));
  const sqSlotOut = outputOf(sqSlotSnap, 'pSlot');
  assertValidSolid(sqSlotOut, 'square+slotted perforate');
  assert.equal(sqSlotOut.sheet.perforations.length, 2);
  const sqSlotFlat = flatPatternOf(sqSlotOut);
  const totalHoles = sqSlotOut.sheet.perforations[0].holeCount + sqSlotOut.sheet.perforations[1].holeCount;
  assert.equal(sqSlotFlat.loops.filter(l => !l.outer).length, totalHoles);

  // 3. Whole-face perforation (no boundarySketch) respecting bendMargin near bent flanges:
  const wholeSnap = evaluateCadPart(doc([
    { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] },
    { id: 'pl', kind: 'sheet-base', sketch: 'bs', thickness: 1.5, bendRadius: 1.5, kFactor: 0.4 },
    { id: 'f1', kind: 'sheet-flange', target: 'pl', edge: 'pl.side0|pl.top', length: 20, cornerOverlap: 'butt', cornerGap: 0.2 },
    { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'pl.side1|pl.top', length: 20, cornerOverlap: 'butt', cornerGap: 0.2 },
    { id: 'pw', kind: 'sheet-perforate', target: 'f2', face: 'pl.top', pattern: 'round', holeSize: 6, pitch: 10, margin: 4, bendMargin: 7 },
  ]));
  const wholeOut = outputOf(wholeSnap, 'pw');
  assertValidSolid(wholeOut, 'whole-face perforate with bendMargin');
  assert.ok(wholeOut.sheet.perforations[0].holeCount >= 6);
  const wholeFlat = flatPatternOf(wholeOut);
  assert.equal(wholeFlat.bends.length, 2);
  assert.equal(wholeFlat.loops.length, 1 + wholeOut.sheet.perforations[0].holeCount);
});

test('sheet-perforate refuses degenerate, off-face, overlapping-pitch, and zero-hole specs cleanly', () => {
  const base = [
    { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
    { id: 'pl', kind: 'sheet-base', sketch: 'bs', thickness: 2, bendRadius: 2, kFactor: 0.4 },
  ];
  assert.throws(
    () => evaluateCadPart(doc([
      ...base,
      { id: 'badSk', kind: 'sketch', profile: 'rectangle', min: [40, 10], max: [60, 30] },
      { id: 'p', kind: 'sheet-perforate', target: 'pl', face: 'pl.top', boundarySketch: 'badSk', pattern: 'round', holeSize: 4, pitch: 8, margin: 1 },
    ])),
    e => e.code === 'PERFORATE_BOUNDARY_OFF_FACE',
  );
  assert.throws(
    () => evaluateCadPart(doc([
      ...base,
      { id: 'smallSk', kind: 'sketch', profile: 'rectangle', min: [10, 10], max: [18, 18] },
      { id: 'p', kind: 'sheet-perforate', target: 'pl', face: 'pl.top', boundarySketch: 'smallSk', pattern: 'round', holeSize: 8, pitch: 12, margin: 2 },
    ])),
    e => e.code === 'PERFORATE_NO_HOLES',
  );
  assert.throws(
    () => evaluateCadPart(doc([
      ...base,
      { id: 'okSk', kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [45, 35] },
      { id: 'p', kind: 'sheet-perforate', target: 'pl', face: 'pl.top', boundarySketch: 'okSk', pattern: 'round', holeSize: 6, pitch: 5, margin: 1 },
    ])),
    e => e.code === 'PERFORATE_PITCH_TOO_SMALL',
  );
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'ex', kind: 'extrude', sketch: 'bs', height: 5 },
      { id: 'p', kind: 'sheet-perforate', target: 'ex', face: 'ex.top', pattern: 'round', holeSize: 4, pitch: 8, margin: 1 },
    ])),
    e => e.code === 'NOT_A_SHEET',
  );
});

test('Issue #1404: sheet-perforate enforces exact round margin along oblique straight sketch and face edges', () => {
  const rotatedSquare = (size, angleDeg, cx = 30, cy = 30) => {
    const h = size / 2;
    const rad = (angleDeg * Math.PI) / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    return [[-h, -h], [h, -h], [h, h], [-h, h]].map(([lx, ly]) => ({
      kind: 'line',
      start: [cx + lx * c - ly * s, cy + lx * s + ly * c],
    }));
  };

  const baseSheet = [
    { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 60] },
    { id: 'p', kind: 'sheet-base', sketch: 'bs', thickness: 2, bendRadius: 2, kFactor: 0.4 },
  ];

  // Below-margin controls (true circle-to-edge clearance < 2.0 mm) must refuse via boundarySketch, inline profiles, and whole-face oblique edges:
  for (const [size, angleDeg] of [[13.96, 7.5], [13.96, 0], [13.90, 7.5], [13.96, 22.5], [13.96, 37]]) {
    const segs = rotatedSquare(size, angleDeg);
    assert.throws(
      () => evaluateCadPart(doc([
        ...baseSheet,
        { id: 'sqSk', kind: 'sketch', profile: 'loop', segments: segs },
        { id: 'perf', kind: 'sheet-perforate', target: 'p', face: 'p.top', boundarySketch: 'sqSk', pattern: 'round', holeSize: 10, pitch: 20, margin: 2, angle: 0 },
      ])),
      e => e.code === 'PERFORATE_NO_HOLES',
      `boundarySketch ${size}mm @ ${angleDeg}deg must refuse PERFORATE_NO_HOLES`,
    );
    assert.throws(
      () => evaluateCadPart(doc([
        ...baseSheet,
        { id: 'perf', kind: 'sheet-perforate', target: 'p', face: 'p.top', profiles: [segs], pattern: 'round', holeSize: 10, pitch: 20, margin: 2, angle: 0 },
      ])),
      e => e.code === 'PERFORATE_NO_HOLES',
      `inline profiles ${size}mm @ ${angleDeg}deg must refuse PERFORATE_NO_HOLES`,
    );
  }

  // Whole-face perforation without boundarySketch on a rotated 13.96×13.96 plate also refuses:
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 'rotPlateSk', kind: 'sketch', profile: 'loop', segments: rotatedSquare(13.96, 7.5) },
      { id: 'rotPlate', kind: 'sheet-base', sketch: 'rotPlateSk', thickness: 2, bendRadius: 2, kFactor: 0.4 },
      { id: 'perf', kind: 'sheet-perforate', target: 'rotPlate', face: 'rotPlate.top', pattern: 'round', holeSize: 10, pitch: 20, margin: 2, angle: 0 },
    ])),
    e => e.code === 'PERFORATE_NO_HOLES',
  );

  // Passing rotated and unrotated controls (14.04 mm -> 2.02 mm exact clearance):
  for (const angleDeg of [0, 7.5]) {
    const segs = rotatedSquare(14.04, angleDeg);
    const snap = evaluateCadPart(doc([
      ...baseSheet,
      { id: 'sqSk', kind: 'sketch', profile: 'loop', segments: segs },
      { id: 'perf', kind: 'sheet-perforate', target: 'p', face: 'p.top', boundarySketch: 'sqSk', pattern: 'round', holeSize: 10, pitch: 20, margin: 2, angle: 0 },
    ]));
    const out = outputOf(snap, 'perf');
    assertValidSolid(out, `14.04mm @ ${angleDeg}deg`);
    assert.equal(out.sheet.perforations?.[0]?.holeCount, 1);

    // Native Kernel save/load round-trip agrees:
    const loaded = loadCadPart(saveCadPart(snap));
    const loadedOut = outputOf(loaded, 'perf');
    assertValidSolid(loadedOut, `loaded 14.04mm @ ${angleDeg}deg`);
    assert.equal(loadedOut.sheet.perforations?.[0]?.holeCount, 1);
    assert.deepEqual(loadedOut.brep, out.brep);

    // Flat pattern and DXF cut entities agree (one INNER_CUT circle at (30,30), r=5):
    const flat = flatPatternOf(out);
    assert.equal(flat.loops.length, 2);
    assert.equal(flat.loops.filter(l => !l.outer).length, 1);
    const dxf = flatPatternDxf(flat, { profile: 'shop' });
    const innerCuts = dxf.entities.filter(e => e.layer === 'INNER_CUT');
    assert.equal(innerCuts.length, 1);
    assert.equal(innerCuts[0].type, 'circle');
    near(innerCuts[0].center[0], 30, 1e-6, 'DXF circle cx');
    near(innerCuts[0].center[1], 30, 1e-6, 'DXF circle cy');
    near(innerCuts[0].radius, 5, 1e-6, 'DXF circle radius');
  }

  // Slotted end-cap midpoint control (11.25° lies halfway between old 22.5° cap samples):
  const slotRad = (11.25 * Math.PI) / 180;
  const slotHalfShift = 3 * Math.cos(slotRad);
  const slotFailSize = 2 * (slotHalfShift + 6.98); // true clearance 1.98 mm < 2 mm
  const slotPassSize = 2 * (slotHalfShift + 7.02); // true clearance 2.02 mm >= 2 mm
  assert.throws(
    () => evaluateCadPart(doc([
      ...baseSheet,
      { id: 'slotFailSk', kind: 'sketch', profile: 'loop', segments: rotatedSquare(slotFailSize, 11.25) },
      { id: 'perf', kind: 'sheet-perforate', target: 'p', face: 'p.top', boundarySketch: 'slotFailSk', pattern: 'slotted', holeSize: 10, slotLength: 16, pitch: 30, margin: 2, angle: 0 },
    ])),
    e => e.code === 'PERFORATE_NO_HOLES',
  );
  const slotPassSnap = evaluateCadPart(doc([
    ...baseSheet,
    { id: 'slotPassSk', kind: 'sketch', profile: 'loop', segments: rotatedSquare(slotPassSize, 11.25) },
    { id: 'perf', kind: 'sheet-perforate', target: 'p', face: 'p.top', boundarySketch: 'slotPassSk', pattern: 'slotted', holeSize: 10, slotLength: 16, pitch: 30, margin: 2, angle: 0 },
  ]));
  const slotPassOut = outputOf(slotPassSnap, 'perf');
  assertValidSolid(slotPassOut, 'slotted pass 11.25deg');
  assert.equal(slotPassOut.sheet.perforations?.[0]?.holeCount, 1);
});

test('Issue #30546: material-inside inward return flanges close coplanar miter corners cleanly across butt/partial/full and 4-wall enclosed boxes', () => {
  const W = 100, D = 80, T = 2, R = 2, K = 0.44, H = 30, lip = 16, gap = 0.4;

  // 1. 2-wall L-return across butt, partial, and full cornerOverlap modes:
  for (const cornerOverlap of ['butt', 'partial', 'full']) {
    const extra = cornerOverlap === 'partial' ? { overlapRatio: 0.6 } : {};
    const snap = evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [W, D] },
      { id: 'p', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: R, kFactor: K },
      { id: 'f1', kind: 'sheet-flange', target: 'p', edge: 'p.side0|p.top', length: H, position: 'material-inside', cornerOverlap, cornerGap: gap, ...extra },
      { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'p.side1|p.top', length: H, position: 'material-inside', cornerOverlap, cornerGap: gap, ...extra },
      // Unambiguous f2.tip|f2.leg.inner edge selection (regression for makeRightHandedPrism face-name permutation):
      { id: 'r1', kind: 'sheet-flange', target: 'f2', edge: 'f1.tip|f1.leg.inner', length: lip, position: 'material-inside', cornerOverlap, cornerGap: gap, ...extra },
      { id: 'r2', kind: 'sheet-flange', target: 'r1', edge: 'f2.tip|f2.leg.inner', length: lip, position: 'material-inside', cornerOverlap, cornerGap: gap, ...extra },
    ]));
    const out = outputOf(snap, 'r2');
    assertValidSolid(out, `L-return ${cornerOverlap}`);
    assert.equal(out.sheet.bends.length, 4, `L-return ${cornerOverlap} bends`);

    // Verify symmetric 45° miter gap between coplanar return lips r1 & r2 at the corner (W, 0):
    // For corner (x=W, y=0) with inward directions (-1, 0) and (0, +1), the miter bisector is (W - x) - y = 0.
    // On r1's miter face, (W - x) - y >= gap / sqrt(2); on r2's miter face, y - (W - x) >= gap / sqrt(2).
    const r1Pts = faceVerts(out.brep, 'r1.leg.outer');
    const r2Pts = faceVerts(out.brep, 'r2.leg.outer');
    const minDiagR1 = Math.min(...r1Pts.map(pt => (W - pt[0]) - pt[1]));
    const minDiagR2 = Math.min(...r2Pts.map(pt => pt[1] - (W - pt[0])));
    // Perpendicular distance from diagonal is ((W - x) - y) / sqrt(2), so total perpendicular gap = (minDiagR1 + minDiagR2) / sqrt(2):
    const measuredGap = (minDiagR1 + minDiagR2) / Math.SQRT2;
    near(measuredGap, gap, 1e-4, `L-return ${cornerOverlap} perpendicular miter gap`);

    // Flat pattern and shop DXF unfold cleanly with all 4 bends:
    const flat = flatPatternOf(out);
    assert.equal(flat.bends.length, 4, `L-return ${cornerOverlap} flat bends`);
    const dxfText = writeDxf(flatPatternDxf(flat, { profile: 'shop' })).text;
    assert.ok(dxfText.includes('OUTER_CUT') && dxfText.includes('BEND_UP'));
  }

  // 2. 4-wall enclosed electronics tray with 4 inward return lips (8 bends total):
  const snap4 = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [W, D] },
    { id: 'p', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: R, kFactor: K },
    { id: 'f1', kind: 'sheet-flange', target: 'p', edge: 'p.side0|p.top', length: H, position: 'material-inside', cornerOverlap: 'butt', cornerGap: gap },
    { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'p.side1|p.top', length: H, position: 'material-inside', cornerOverlap: 'butt', cornerGap: gap },
    { id: 'f3', kind: 'sheet-flange', target: 'f2', edge: 'p.side2|p.top', length: H, position: 'material-inside', cornerOverlap: 'butt', cornerGap: gap },
    { id: 'f4', kind: 'sheet-flange', target: 'f3', edge: 'p.side3|p.top', length: H, position: 'material-inside', cornerOverlap: 'butt', cornerGap: gap },
    { id: 'r1', kind: 'sheet-flange', target: 'f4', edge: 'f1.tip|f1.leg.inner', length: 14, position: 'material-inside', cornerOverlap: 'butt', cornerGap: gap },
    { id: 'r2', kind: 'sheet-flange', target: 'r1', edge: 'f2.tip|f2.leg.inner', length: 14, position: 'material-inside', cornerOverlap: 'butt', cornerGap: gap },
    { id: 'r3', kind: 'sheet-flange', target: 'r2', edge: 'f3.tip|f3.leg.inner', length: 14, position: 'material-inside', cornerOverlap: 'butt', cornerGap: gap },
    { id: 'r4', kind: 'sheet-flange', target: 'r3', edge: 'f4.tip|f4.leg.inner', length: 14, position: 'material-inside', cornerOverlap: 'butt', cornerGap: gap },
  ]));
  const out4 = outputOf(snap4, 'r4');
  assertValidSolid(out4, '4-wall enclosed box with 4 inward return lips');
  assert.equal(out4.sheet.bends.length, 8);
  const flat4 = flatPatternOf(out4);
  assert.equal(flat4.bends.length, 8);
  const mp4 = massPropertiesOf(out4);
  assert.ok(mp4.volume > 0);
  const step4 = importStep(exportStep(out4.brep, { name: 'box4-return' }));
  assert.equal(step4.bodies.length, 1);
  assert.equal(checkBrep(step4, { strict: true }).valid, true);
});

test('#5398: post-flange 2-bend corner relief (square & round, tilted frame, none & butt), multi-flange thickness 2->3 mm rebuild, rollback path-flange, and excessive thickness guard', () => {
  // 1. Post-flange 2-bend corner relief on adjacent 90 deg flanges (both none and butt modes, square and round)
  for (const mode of ['none', 'butt']) {
    const baseFeatures = [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
      { id: 'p', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
      { id: 'f1', kind: 'sheet-flange', target: 'p', edge: 'p.side0|p.top', length: 30 },
      { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'p.side1|p.top', length: 30, ...(mode === 'butt' ? { cornerOverlap: 'butt', cornerGap: 0.2 } : {}) },
    ];
    const baseOut = outputOf(evaluateCadPart(doc(baseFeatures)), 'f2');
    const baseVol = massPropertiesOf(baseOut).volume;
    const verticalEdge = mode === 'butt' ? 'f2.end#2|f2.leg.outer' : 'f2.end|f2.leg.outer';

    for (const shape of ['square', 'round']) {
      const snap = evaluateCadPart(doc([
        ...baseFeatures,
        { id: 'cr', kind: 'sheet-corner-relief', target: 'f2', corner: verticalEdge, shape, size: 4 },
      ]));
      const out = outputOf(snap, 'cr');
      assertValidSolid(out, `post-flange 2-bend relief ${mode}/${shape}`);
      const cutVol = baseVol - massPropertiesOf(out).volume;
      assert.ok(cutVol > 100, `post-flange relief ${mode}/${shape} must remove corner bend volume (got ${cutVol})`);
      const flat = flatPatternOf(out);
      assert.equal(flat.bends.length, 2, `post-flange relief ${mode}/${shape} flat bends`);
    }

    // Unrelated edge far from the 2-bend corner must refuse with EDGE_NOT_SHEET
    assert.throws(
      () => evaluateCadPart(doc([...baseFeatures, { id: 'crBad', kind: 'sheet-corner-relief', target: 'f2', corner: 'f1.leg.outer|f1.tip', shape: 'square', size: 4 }])),
      e => e.code === 'EDGE_NOT_SHEET',
    );
    // Oversized relief reaching past the plate must refuse with CORNER_NOT_CLEAR
    assert.throws(
      () => evaluateCadPart(doc([...baseFeatures, { id: 'crBig', kind: 'sheet-corner-relief', target: 'f2', corner: verticalEdge, shape: 'square', size: 150 }])),
      e => e.code === 'CORNER_NOT_CLEAR',
    );
  }

  // 2. Post-flange 2-bend corner relief on a tilted off-origin affine sketch plane (Pillar 2)
  const tiltedFeatures = [
    {
      id: 'sk',
      kind: 'sketch',
      plane: { origin: [15, -10, 8], normal: [-0.8, 0, 0.6], xAxis: [0.6, 0, 0.8] },
      profile: 'rectangle',
      min: [0, 0],
      max: [80, 50],
    },
    { id: 'p', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
    { id: 'f1', kind: 'sheet-flange', target: 'p', edge: 'p.side0|p.top', length: 24 },
    { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'p.side1|p.top', length: 24, cornerOverlap: 'butt', cornerGap: 0.2 },
    { id: 'cr', kind: 'sheet-corner-relief', target: 'f2', corner: 'f2.end#2|f2.leg.outer', shape: 'round', size: 4 },
  ];
  const tiltedOut = outputOf(evaluateCadPart(doc(tiltedFeatures)), 'cr');
  assertValidSolid(tiltedOut, 'tilted post-flange 2-bend round corner relief');
  assert.equal(flatPatternOf(tiltedOut).bends.length, 2);

  // 3. Parent sheet-base thickness edit (2 -> 3 mm) with pre-existing round corner relief (size 4), 2 adjacent butt flanges, and rolled hem
  const buildAtThickness = T => outputOf(evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
    { id: 'p', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: 2, kFactor: 0.44 },
    { id: 'cr', kind: 'sheet-corner-relief', target: 'p', corner: 'p.side0|p.side1', shape: 'round', size: 4 },
    { id: 'f1', kind: 'sheet-flange', target: 'cr', edge: 'p.side0|p.top', length: 30 },
    { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'p.side1|p.top', length: 30, cornerOverlap: 'butt', cornerGap: 0.2 },
    { id: 'h1', kind: 'sheet-hem', target: 'f2', edge: 'f1.leg.inner|f1.tip', hemType: 'rolled', radius: 3, angle: 250 },
  ])), 'h1');
  const outT2 = buildAtThickness(2);
  const outT3 = buildAtThickness(3);
  assertValidSolid(outT2, 'multi-flange + relief + hem at T=2');
  assertValidSolid(outT3, 'multi-flange + relief + hem at T=3');
  assert.equal(outT3.sheet.thickness, 3);
  assert.equal(outT3.sheet.bends.length, 3);
  assert.ok(massPropertiesOf(outT3).volume > 1.45 * massPropertiesOf(outT2).volume, 'T=3 volume must scale up proportionally from T=2');

  // 4. Rollback-inserted sheet-path-flange before 2 adjacent flanges (both bend-outside & material-inside)
  for (const pos of ['bend-outside', 'material-inside']) {
    const pfOut = outputOf(evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
      { id: 'p', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
      { id: 'pf', kind: 'sheet-path-flange', target: 'p', edges: ['p.side2|p.top'], height: 18, position: pos },
      { id: 'f1', kind: 'sheet-flange', target: 'pf', edge: 'p.side0|p.top', length: 30 },
      { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'p.side1|p.top', length: 30, cornerOverlap: 'butt', cornerGap: 0.2 },
    ])), 'f2');
    assertValidSolid(pfOut, `rollback path-flange (${pos}) + 2 flanges`);
    assert.equal(pfOut.sheet.bends.length, 3);
    assert.equal(flatPatternOf(pfOut).bends.length, 3);
  }

  // 5. Excessive sheet-base thickness guard (SHEET_THICKNESS_EXCEEDS_SPAN)
  for (const badT of [61, 100]) {
    assert.throws(
      () => evaluateCadPart(doc([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
        { id: 'p', kind: 'sheet-base', sketch: 'sk', thickness: badT, bendRadius: 2, kFactor: 0.44 },
      ])),
      e => e.code === 'SHEET_THICKNESS_EXCEEDS_SPAN',
      `T=${badT} on 100x60 sheet must refuse with SHEET_THICKNESS_EXCEEDS_SPAN`,
    );
  }
  // Curved circular blank of diameter 40 mm with T = 41 mm also refused via exact arc bounds
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
      { id: 'p', kind: 'sheet-base', sketch: 'sk', thickness: 41, bendRadius: 2, kFactor: 0.44 },
    ])),
    e => e.code === 'SHEET_THICKNESS_EXCEEDS_SPAN',
  );
  // Slender 10:1 sheet (100 x 10 mm) with valid thin gauge T = 2 mm succeeds
  const slenderOut = outputOf(evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 10] },
    { id: 'p', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
  ])), 'p');
  assertValidSolid(slenderOut, '10:1 slender sheet T=2');
  assert.ok(Math.abs(massPropertiesOf(slenderOut).volume - 2000) <= 1e-6);
});

test('sheet-flange cornerOverlap: acute/obtuse flange bend-cut clipping & full-overlap side-face classification across all 6 permutations (#5620)', () => {
  const base = [
    { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 80] },
    { id: 'p1', kind: 'sheet-base', sketch: 's1', thickness: 2, bendRadius: 2, kFactor: 0.5 },
  ];
  const edges = { front: 'p1.side0|p1.top', back: 'p1.side2|p1.top', left: 'p1.side3|p1.top' };
  const perms = [
    ['front', 'back', 'left'],
    ['front', 'left', 'back'],
    ['back', 'front', 'left'],
    ['back', 'left', 'front'],
    ['left', 'front', 'back'],
    ['left', 'back', 'front'],
  ];
  const angleSets = [
    ['90/45/90', { front: 90, back: 45, left: 90 }],
    ['45/45/90', { front: 45, back: 45, left: 90 }],
    ['135/45/90', { front: 135, back: 45, left: 90 }],
    ['30/60/90', { front: 30, back: 60, left: 90 }],
    ['15/150/90', { front: 15, back: 150, left: 90 }],
    ['90/45/135', { front: 90, back: 45, left: 135 }],
  ];
  const expectedFlatOverlap = new Set([
    '90/45/135:full:front->left->back',
    '90/45/135:full:left->front->back',
    '90/45/135:full:left->back->front',
  ]);

  let verifiedUnfolds = 0;
  let verifiedOverlaps = 0;
  for (const [label, angs] of angleSets) {
    for (const cornerOverlap of ['butt', 'partial', 'full']) {
      const vols = [];
      for (const perm of perms) {
        const key = `${label}:${cornerOverlap}:${perm.join('->')}`;
        const features = [...base];
        let target = 'p1';
        for (const name of perm) {
          features.push({
            id: name,
            kind: 'sheet-flange',
            target,
            edge: edges[name],
            length: 30,
            angle: angs[name],
            cornerOverlap,
            ...(cornerOverlap === 'butt' ? { gap: 0.3 } : {}),
          });
          target = name;
        }
        const snap = evaluateCadPart(doc(features));
        const out = outputOf(snap, perm[perm.length - 1]);
        const strict = checkBrep(out.brep, { strict: true });
        assert.equal(strict.valid, true, `${key} strict brep invalid: ${strict.issues.join('; ')}`);
        assert.equal(out.sheet.bends.length, 3, `${key} bend count`);
        const vol = massPropertiesOf(out).volume;
        assert.ok(vol > 0, `${key} positive volume`);
        if (expectedFlatOverlap.has(key)) {
          assert.throws(() => flatPatternOf(out), e => /\[FLAT_OVERLAPS\]/.test(String(e?.message ?? '')), `${key} expected genuine FLAT_OVERLAPS`);
          verifiedOverlaps++;
        } else {
          const flat = flatPatternOf(out);
          assert.equal(flat.bends.length, 3, `${key} flat bend count`);
          vols.push(vol);
          verifiedUnfolds++;
        }
      }
      if (cornerOverlap === 'butt' && vols.length === 6) {
        const spread = Math.max(...vols) - Math.min(...vols);
        assert.ok(spread <= 1e-3, `${label} butt permutation volume spread ${spread} > 1e-3`);
      }
    }
  }
  assert.equal(verifiedUnfolds, 105);
  assert.equal(verifiedOverlaps, 3);

  // Default butt gap (omitted cornerGap) also passes front(90°) -> back(45°) -> left(90°).
  const defaultButt = outputOf(evaluateCadPart(doc([
    ...base,
    { id: 'front', kind: 'sheet-flange', target: 'p1', edge: edges.front, length: 30, angle: 90, cornerOverlap: 'butt' },
    { id: 'back', kind: 'sheet-flange', target: 'front', edge: edges.back, length: 30, angle: 45, cornerOverlap: 'butt' },
    { id: 'left', kind: 'sheet-flange', target: 'back', edge: edges.left, length: 30, angle: 90, cornerOverlap: 'butt' },
  ])), 'left');
  assertValidSolid(defaultButt, '90/45/90 default butt gap');
  assert.equal(flatPatternOf(defaultButt).bends.length, 3);
});

test('#5620: sheet-corner-relief supports obround and tear with closed-form volumes, and sheet-flange supports symmetric miter corners', () => {
  const plateBase = [
    { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
    { id: 'pl', kind: 'sheet-base', sketch: 'bs', thickness: 2, bendRadius: 2, kFactor: 0.5 },
  ];
  const plateOut = outputOf(evaluateCadPart(doc(plateBase)), 'pl');
  const plateVol = massPropertiesOf(plateOut).volume;
  const s = 6;
  const rOb = s / 2;
  for (const [shape, expectedArea] of [
    ['obround', rOb * rOb * (2 * Math.SQRT2 - 1 + Math.PI / 2)],
    ['tear', (s * s) / 2],
  ]) {
    const crOut = outputOf(evaluateCadPart(doc([
      ...plateBase,
      { id: 'cr', kind: 'sheet-corner-relief', target: 'pl', corner: 'pl.side0|pl.side1', shape, size: s },
    ])), 'cr');
    assertValidSolid(crOut, `plain ${shape} corner relief`);
    const removed = plateVol - massPropertiesOf(crOut).volume;
    const expectedVol = expectedArea * 2;
    assert.ok(
      Math.abs(removed - expectedVol) <= 1e-6 * expectedVol,
      `${shape} removed volume ${removed} vs closed-form ${expectedVol}`,
    );
    const flat = flatPatternOf(crOut);
    assert.equal(flat.loops.length, 1);
  }

  // Folded 2-bend corners accept obround and tear cleanly across sizes {2, 6, 10} and unfold with 0 [NON_NORMAL_CUT].
  // Also verifies strict volume ordering (tear < round < obround < square removed) and non-finite cornerGap refusal.
  for (const mode of ['butt', 'partial', 'full', 'miter']) {
    const folded80 = [
      { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] },
      { id: 'pl', kind: 'sheet-base', sketch: 'bs', thickness: 2, bendRadius: 2, kFactor: 0.5 },
      { id: 'f1', kind: 'sheet-flange', target: 'pl', edge: 'pl.side1|pl.top', length: 20, angle: 90 },
      { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'pl.side2|pl.top', length: 20, angle: 90, cornerOverlap: mode, cornerGap: 0.2, ...(mode === 'partial' ? { overlapRatio: 0.5 } : {}) },
    ];
    const f80Solid = outputOf(evaluateCadPart(doc(folded80)), 'f2');
    const f80BaseVol = massPropertiesOf(f80Solid).volume;
    const cornerEdge = mode === 'miter'
      ? f80Solid.brep.edges.find(e => (e.name ?? '').includes('f1.leg.outer') && (e.name ?? '').includes('f2.hi'))?.name
      : 'f1.leg.outer|f2.hi.f1lcut.side3';
    assert.ok(cornerEdge, `folded ${mode} corner edge`);
    for (const s of [2, 6, 10]) {
      const removedByShape = {};
      for (const shape of ['tear', 'round', 'obround', 'square']) {
        const foldedCr = outputOf(evaluateCadPart(doc([
          ...folded80,
          { id: 'cr', kind: 'sheet-corner-relief', target: 'f2', corner: cornerEdge, shape, size: s },
        ])), 'cr');
        assertValidSolid(foldedCr, `folded ${mode} ${shape} s=${s} corner relief`);
        const flat = flatPatternOf(foldedCr);
        assert.equal(flat.bends.length, 2, `folded ${mode} ${shape} s=${s} flat bends`);
        removedByShape[shape] = f80BaseVol - massPropertiesOf(foldedCr).volume;
      }
      assert.ok(
        removedByShape.tear < removedByShape.round &&
        removedByShape.round < removedByShape.obround &&
        removedByShape.obround < removedByShape.square,
        `folded ${mode} s=${s} removed volume ordering mismatch: ${JSON.stringify(removedByShape)}`,
      );
    }
  }
  for (const bad of [
    { cornerGap: Number.NaN },
    { cornerGap: Number.POSITIVE_INFINITY },
    { cornerGap: Number.NEGATIVE_INFINITY },
    { gap: Number.NaN },
    { cornerGap: null },
  ]) {
    assert.throws(
      () => evaluateCadPart(doc([
        ...plateBase,
        { id: 'f1', kind: 'sheet-flange', target: 'pl', edge: 'pl.side1|pl.top', length: 20, angle: 90 },
        { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'pl.side2|pl.top', length: 20, angle: 90, cornerOverlap: 'miter', ...bad },
      ])),
      e => /\[GAP_SIZE\]/.test(String(e?.message ?? '')),
      `${JSON.stringify(bad)} must refuse with [GAP_SIZE]`,
    );
  }

  // Symmetric 3D thickness-bevel miter corners: 90/90 both orders, 90/45, 90/120, material-outside, bend-outside, and 4-wall box.
  const mA = outputOf(evaluateCadPart(doc([
    ...plateBase,
    { id: 'f1', kind: 'sheet-flange', target: 'pl', edge: 'pl.side1|pl.top', length: 25, angle: 90 },
    { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'pl.side2|pl.top', length: 25, angle: 90, cornerOverlap: 'miter', cornerGap: 0.5 },
  ])), 'f2');
  const mB = outputOf(evaluateCadPart(doc([
    ...plateBase,
    { id: 'f1', kind: 'sheet-flange', target: 'pl', edge: 'pl.side2|pl.top', length: 25, angle: 90 },
    { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'pl.side1|pl.top', length: 25, angle: 90, cornerOverlap: 'miter', cornerGap: 0.5 },
  ])), 'f2');
  assertValidSolid(mA, 'miter 90/90 A');
  assertValidSolid(mB, 'miter 90/90 B');
  assert.ok(Math.abs(massPropertiesOf(mA).volume - massPropertiesOf(mB).volume) < 1e-4, 'miter 90/90 must be order-invariant');
  const miterFaces = mA.brep.faces.filter(f => (f.name ?? '').includes('.miter'));
  assert.equal(miterFaces.length, 2, 'expected 2 opposing miter bevel faces');
  const [mf0, mf1] = miterFaces;
  const n0 = mf0.analytic.normal, o0 = mf0.analytic.origin, o1 = mf1.analytic.origin;
  const perpGap = Math.abs((o1[0] - o0[0]) * n0[0] + (o1[1] - o0[1]) * n0[1] + (o1[2] - o0[2]) * n0[2]);
  assert.ok(Math.abs(perpGap - 0.5) < 1e-6, `miter perpendicular gap ${perpGap} vs 0.5`);
  assert.equal(flatPatternOf(mA).bends.length, 2);

  for (const [label, angle2, pos] of [
    ['90/45', 45, 'material-inside'],
    ['90/120', 120, 'material-inside'],
    ['outside', 90, 'material-outside'],
    ['bend-outside', 90, 'bend-outside'],
  ]) {
    const out = outputOf(evaluateCadPart(doc([
      ...plateBase,
      { id: 'f1', kind: 'sheet-flange', target: 'pl', edge: 'pl.side1|pl.top', length: 25, angle: 90, position: pos },
      { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'pl.side2|pl.top', length: 25, angle: angle2, position: pos, cornerOverlap: 'miter', cornerGap: 0.2 },
    ])), 'f2');
    assertValidSolid(out, `miter ${label}`);
    assert.equal(flatPatternOf(out).bends.length, 2, `miter ${label} flat bends`);
  }

  // 4-wall mitered enclosure box
  const box4 = outputOf(evaluateCadPart(doc([
    { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 80] },
    { id: 'pl', kind: 'sheet-base', sketch: 'bs', thickness: 2, bendRadius: 2, kFactor: 0.5 },
    { id: 'f1', kind: 'sheet-flange', target: 'pl', edge: 'pl.side1|pl.top', length: 30, angle: 90 },
    { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'pl.side2|pl.top', length: 30, angle: 90, cornerOverlap: 'miter', cornerGap: 0.2 },
    { id: 'f3', kind: 'sheet-flange', target: 'f2', edge: 'pl.side3|pl.top', length: 30, angle: 90, cornerOverlap: 'miter', cornerGap: 0.2 },
    { id: 'f4', kind: 'sheet-flange', target: 'f3', edge: 'pl.side0|pl.top', length: 30, angle: 90, cornerOverlap: 'miter', cornerGap: 0.2 },
  ])), 'f4');
  assertValidSolid(box4, '4-wall miter box');
  assert.equal(flatPatternOf(box4).bends.length, 4);
});
