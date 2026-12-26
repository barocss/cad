import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BarocssError,
  analyzeDraftTangentChain,
  draftWallsNeutralPlane,
  draftFromPartingLine,
  draftPreFilletedWalls,
  extrudeProfileWithHoles,
  finishBrepEdges,
  brepMassProperties,
  checkBrep,
  BrepError,
} from '../dist/index.js';
import { makeNonFiniteValues } from './helpers/adversarial-fixtures.mjs';

function makeBox(id, w = 40, d = 30, h = 20) {
  const hw = w / 2;
  const hd = d / 2;
  const raw = extrudeProfileWithHoles({
    id,
    height: h,
    outer: [
      { kind: 'line', start: [-hw, -hd] },
      { kind: 'line', start: [hw, -hd] },
      { kind: 'line', start: [hw, hd] },
      { kind: 'line', start: [-hw, hd] },
    ],
  });
  const namedFaces = raw.faces.map((f, idx) => ({
    ...f,
    name: f.name ?? (f.id.split('/').pop() ?? `face_${idx}`),
  }));
  const loopById = new Map(raw.loops.map(l => [l.id, l]));
  const faceById = new Map(namedFaces.map(f => [f.id, f]));
  const byEdge = new Map();
  for (const co of raw.coedges) {
    const fn = faceById.get(loopById.get(co.loop).face);
    const name = fn.name;
    if (!byEdge.has(co.edge)) byEdge.set(co.edge, []);
    byEdge.get(co.edge).push(name);
  }
  return {
    ...raw,
    faces: namedFaces,
    edges: raw.edges.map(e => ({
      ...e,
      name: e.name ?? [...new Set(byEdge.get(e.id) ?? [])].sort().join('|'),
    })),
  };
}

function classifyFacesByZ(brep) {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vertById = new Map(brep.vertices.map(v => [v.id, v]));

  let zMinAll = Infinity;
  let zMaxAll = -Infinity;
  for (const v of brep.vertices) {
    if (v.point[2] < zMinAll) zMinAll = v.point[2];
    if (v.point[2] > zMaxAll) zMaxAll = v.point[2];
  }

  let topCap = null;
  let botCap = null;
  const sides = [];
  for (const f of brep.faces) {
    const zs = [];
    for (const lid of f.loops) {
      for (const cid of loopById.get(lid).coedges) {
        const ed = edgeById.get(coById.get(cid).edge);
        zs.push(vertById.get(ed.vertices[0]).point[2], vertById.get(ed.vertices[1]).point[2]);
      }
    }
    const fMin = Math.min(...zs);
    const fMax = Math.max(...zs);
    const fname = f.name ?? f.id;
    if (Math.abs(fMin - zMaxAll) < 1e-4 && Math.abs(fMax - zMaxAll) < 1e-4) {
      topCap = fname;
    } else if (Math.abs(fMin - zMinAll) < 1e-4 && Math.abs(fMax - zMinAll) < 1e-4) {
      botCap = fname;
    } else {
      sides.push(fname);
    }
  }
  return { topCap, botCap, sides };
}

function getSideFaceNames(brep) {
  return classifyFacesByZ(brep).sides;
}

function findSharedEdgeName(brep, faceNameA, faceNameB) {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const faceById = new Map(brep.faces.map(f => [f.id, f]));
  const edgeFaces = new Map();
  for (const co of brep.coedges) {
    const lp = loopById.get(co.loop);
    const f = faceById.get(lp.face);
    const fn = f.name ?? f.id;
    if (!edgeFaces.has(co.edge)) edgeFaces.set(co.edge, new Set());
    edgeFaces.get(co.edge).add(fn);
  }
  for (const e of brep.edges) {
    const set = edgeFaces.get(e.id);
    if (set && set.has(faceNameA) && set.has(faceNameB)) {
      return e.name ?? e.id;
    }
  }
  return undefined;
}

function makeRoundedBox(w = 40, d = 30, h = 20, r = 5) {
  const hw = w / 2;
  const hd = d / 2;
  return extrudeProfileWithHoles({
    id: 'rounded_box',
    height: h,
    outer: [
      { kind: 'line', start: [-hw + r, -hd] },
      { kind: 'arc', start: [hw - r, -hd], center: [hw - r, -hd + r], direction: 'ccw' },
      { kind: 'line', start: [hw, -hd + r] },
      { kind: 'arc', start: [hw, hd - r], center: [hw - r, hd - r], direction: 'ccw' },
      { kind: 'line', start: [hw - r, hd] },
      { kind: 'arc', start: [-hw + r, hd], center: [-hw + r, hd - r], direction: 'ccw' },
      { kind: 'line', start: [-hw, hd - r] },
      { kind: 'arc', start: [-hw, -hd + r], center: [-hw + r, -hd + r], direction: 'ccw' },
    ],
  });
}

function makeSplineExtrusion(h = 20) {
  return extrudeProfileWithHoles({
    id: 'spline_body',
    height: h,
    outer: [
      { kind: 'line', start: [-15, -10] },
      {
        kind: 'nurbs',
        start: [15, -10],
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [
          [15, -10],
          [22, -10],
          [22, 10],
          [15, 10],
        ],
        weights: [1, 1, 1, 1],
      },
      { kind: 'line', start: [15, 10] },
      {
        kind: 'nurbs',
        start: [-15, 10],
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [
          [-15, 10],
          [-22, 10],
          [-22, -10],
          [-15, -10],
        ],
        weights: [1, 1, 1, 1],
      },
    ],
  });
}

function makeNonPlanarPartingLoop(w = 40, d = 30, zBase = 10, zAmp = 3) {
  const hw = w / 2;
  const hd = d / 2;
  const pts = [];
  const steps = 40;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const perim = t * 4;
    let x = 0;
    let y = 0;
    if (perim < 1) {
      x = -hw + perim * w;
      y = -hd;
    } else if (perim < 2) {
      x = hw;
      y = -hd + (perim - 1) * d;
    } else if (perim < 3) {
      x = hw - (perim - 2) * w;
      y = hd;
    } else {
      x = -hw;
      y = hd - (perim - 3) * d;
    }
    const z = zBase + zAmp * Math.sin(2 * Math.PI * t);
    pts.push([x, y, z]);
  }
  return pts;
}

// =========================================================================
// Pillar 1: Neutral-Plane Draft with G1 Tangent Propagation
// =========================================================================

test('Pillar 1a: Neutral-plane draft on planar box walls reduces volume accurately', () => {
  const box = makeBox('box', 40, 30, 20);
  const sides = getSideFaceNames(box);
  assert.equal(sides.length, 4);

  const res = draftWallsNeutralPlane(box, {
    faces: sides,
    pullDirection: [0, 0, 1],
    angleDeg: 5,
    neutralPlane: 0,
    tangentPropagation: false,
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.draftedFaceNames.length, 4);
  assert.equal(res.neutralCoordinateMM, 0);
  assert.ok(res.volumeAfterMM3 < res.volumeBeforeMM3, 'Drafted volume must shrink for +5 deg inward draft');
  assert.ok(res.volumeAfterMM3 > 0.5 * res.volumeBeforeMM3);
});

test('Pillar 1b: Automatic G1 tangent propagation across mixed planar + cylindrical walls from 1 seed face', () => {
  const rounded = makeRoundedBox(40, 30, 20, 5);
  const sideNames = getSideFaceNames(rounded);
  assert.equal(sideNames.length, 8, 'Rounded box must have 8 tangent-continuous side walls');

  const seed = sideNames[0];
  const chain = analyzeDraftTangentChain(rounded, {
    seedFaces: [seed],
    pullDirection: [0, 0, 1],
    tangentToleranceDeg: 2.0,
  });

  assert.equal(chain.seedFaceNames.length, 1);
  assert.equal(chain.propagatedFaceNames.length, 8, `Expected full 8-wall tangent chain, got ${chain.propagatedFaceNames.length}`);
  assert.equal(chain.addedFaceNames.length, 7);
  assert.equal(chain.isClosedLoop, true);

  const res = draftWallsNeutralPlane(rounded, {
    faces: [seed],
    pullDirection: [0, 0, 1],
    angleDeg: 4,
    neutralPlane: { origin: [0, 0, 0], normal: [0, 0, 1] },
    tangentPropagation: true,
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.draftedFaceNames.length, 8);
  assert.equal(res.propagatedFaceNames.length, 7);
  assert.ok(res.volumeAfterMM3 < res.volumeBeforeMM3);
});

test('Pillar 1c: Neutral-plane draft on extruded NURBS spline walls with automatic tangent propagation', () => {
  const splineBody = makeSplineExtrusion(20);
  const sideNames = getSideFaceNames(splineBody);

  const res = draftWallsNeutralPlane(splineBody, {
    faces: [sideNames[0]],
    pullDirection: [0, 0, 1],
    angleDeg: 3,
    neutralPlane: 0,
    tangentPropagation: true,
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.draftedFaceNames.length, 4, 'Must propagate from 1 seed to full 4-face G1 spline loop');
  assert.ok(res.volumeAfterMM3 < res.volumeBeforeMM3);
});

test('Pillar 1d: Neutral-plane draft with interior neutral plane along +X pull direction', () => {
  const box = makeBox('box_x', 20, 30, 40);
  const loopById = new Map(box.loops.map(l => [l.id, l]));
  const coById = new Map(box.coedges.map(c => [c.id, c]));
  const edgeById = new Map(box.edges.map(e => [e.id, e]));
  const vertById = new Map(box.vertices.map(v => [v.id, v]));
  const xWalls = [];
  for (const f of box.faces) {
    const xs = [];
    for (const lid of f.loops) {
      for (const cid of loopById.get(lid).coedges) {
        const ed = edgeById.get(coById.get(cid).edge);
        xs.push(vertById.get(ed.vertices[0]).point[0], vertById.get(ed.vertices[1]).point[0]);
      }
    }
    if (Math.max(...xs) - Math.min(...xs) > 1) xWalls.push(f.name ?? f.id);
  }
  assert.equal(xWalls.length, 4);

  const res = draftWallsNeutralPlane(box, {
    faces: xWalls,
    pullDirection: [1, 0, 0],
    angleDeg: 4,
    neutralPlane: -5,
    tangentPropagation: false,
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.neutralCoordinateMM, -5);
  assert.ok(res.volumeAfterMM3 < res.volumeBeforeMM3);
});

// =========================================================================
// Pillar 2: 3D Parting-Line & Step Draft
// =========================================================================

test('Pillar 2a: Non-planar 3D parting-line one-sided draft splits faces cleanly', () => {
  const box = makeBox('p3d_one', 40, 30, 20);
  const sides = getSideFaceNames(box);
  const partingLoop = makeNonPlanarPartingLoop(40, 30, 10, 3);

  const res = draftFromPartingLine(box, {
    faces: sides,
    pullDirection: [0, 0, 1],
    angleDeg: 6,
    partingCurve: partingLoop,
    mode: 'one-sided',
    side: 'upper',
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.isNonPlanarParting, true);
  assert.ok(res.partingHeightRangeMM[1] - res.partingHeightRangeMM[0] > 4, 'Parting height must vary in 3D');
  assert.equal(res.splitFaceNames.length, 8, '4 walls split into 4 lower + 4 upper faces');
  assert.equal(res.partingEdgeNames.length, 4);
  assert.ok(res.volumeAfterMM3 < res.volumeBeforeMM3);
});

test('Pillar 2b: Non-planar 3D parting-line two-sided draft tapers both halves without undercuts', () => {
  const box = makeBox('p3d_two', 40, 30, 20);
  const sides = getSideFaceNames(box);
  const partingLoop = makeNonPlanarPartingLoop(40, 30, 10, 2.5);

  const res = draftFromPartingLine(box, {
    faces: sides,
    pullDirection: [0, 0, 1],
    angleDeg: 5,
    angle2Deg: 7,
    partingCurve: partingLoop,
    mode: 'two-sided',
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.isNonPlanarParting, true);
  assert.equal(res.angleDeg, 5);
  assert.equal(res.angle2Deg, 7);
  assert.equal(res.splitFaceNames.length, 8);
  assert.ok(res.volumeAfterMM3 < res.volumeBeforeMM3);
});

test('Pillar 2c: Planar two-sided parting-plane draft via partingCoordinate', () => {
  const box = makeBox('p2d_two', 40, 30, 20);
  const sides = getSideFaceNames(box);
  const res = draftFromPartingLine(box, {
    faces: sides,
    pullDirection: [0, 0, 1],
    angleDeg: 5,
    angle2Deg: 5,
    partingCoordinate: 10,
    mode: 'two-sided',
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.isNonPlanarParting, false);
  assert.equal(res.partingHeightRangeMM[0], 10);
  assert.equal(res.partingHeightRangeMM[1], 10);
  assert.ok(res.volumeAfterMM3 < res.volumeBeforeMM3);
});

test('Pillar 2d: 3D step draft creates step ledge faces along non-planar parting curve', () => {
  const box = makeBox('p3d_step', 40, 30, 20);
  const sides = getSideFaceNames(box);
  const partingLoop = makeNonPlanarPartingLoop(40, 30, 10, 2);

  const res = draftFromPartingLine(box, {
    faces: sides,
    pullDirection: [0, 0, 1],
    angleDeg: 5,
    partingCurve: partingLoop,
    mode: 'step',
    stepOffsetMM: 1.5,
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.mode, 'step');
  assert.equal(res.stepFaceNames.length, 4, 'Expected 4 step ledge faces around perimeter');
  assert.equal(res.splitFaceNames.length, 8);
  assert.ok(res.volumeAfterMM3 < res.volumeBeforeMM3);
});

// =========================================================================
// Pillar 3: Fillet-Aware Pre-Filleted Wall Draft (Un-Fillet -> Draft -> Re-Fillet)
// =========================================================================

test('Pillar 3a: Top-filleted box wall draft auto un-fillets, drafts, and re-fillets cleanly', () => {
  const box = makeBox('pre_top', 40, 30, 20);
  const { topCap, sides } = classifyFacesByZ(box);
  const wall = sides[1];
  const topEdge = findSharedEdgeName(box, wall, topCap);
  assert.ok(topEdge, 'Expected top edge on box');

  const filleted = finishBrepEdges(box, [topEdge], 2.5, 'fillet', 'top_fillet');
  assert.equal(checkBrep(filleted, { strict: true }).valid, true);

  const res = draftPreFilletedWalls(filleted, {
    faces: [wall],
    pullDirection: [0, 0, 1],
    angleDeg: 5,
    neutralPlane: 0,
    tangentPropagation: false,
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.sharpIntermediateCheck.valid, true);
  assert.equal(res.draftedSharpCheck.valid, true);
  assert.equal(res.detectedBlends.length, 1);
  assert.equal(res.detectedBlends[0].placement, 'top');
  assert.equal(res.unfilletedCount, 1);
  assert.equal(res.reappliedEdgeNames.length, 1);
  assert.deepEqual(res.restoredContinuities, ['G1']);
  assert.ok(res.volumeAfterMM3 < res.volumeBeforeMM3);
});

test('Pillar 3b: Side-filleted box wall draft auto un-fillets side fillet, drafts, and re-fillets', () => {
  const box = makeBox('pre_side', 40, 30, 20);
  const sides = getSideFaceNames(box);
  const sideEdge = findSharedEdgeName(box, sides[0], sides[1]);
  assert.ok(sideEdge, 'Expected vertical side edge on box');

  const filleted = finishBrepEdges(box, [sideEdge], 3.0, 'fillet', 'side_fillet');
  assert.equal(checkBrep(filleted, { strict: true }).valid, true);

  const res = draftPreFilletedWalls(filleted, {
    faces: [sides[0], sides[1]],
    pullDirection: [0, 0, 1],
    angleDeg: 4,
    neutralPlane: 0,
    tangentPropagation: false,
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.detectedBlends.length, 1);
  assert.equal(res.detectedBlends[0].placement, 'side');
  assert.equal(res.unfilletedCount, 1);
  assert.equal(res.reappliedEdgeNames.length, 1);
  assert.ok(res.volumeAfterMM3 < res.volumeBeforeMM3);
});

test('Pillar 3c: Pre-filleted wall draft supports G2 continuity override and radius scaling', () => {
  const box = makeBox('pre_g2', 40, 30, 20);
  const { topCap, sides } = classifyFacesByZ(box);
  const wall = sides[3];
  const topEdge = findSharedEdgeName(box, wall, topCap);
  assert.ok(topEdge);

  const filleted = finishBrepEdges(box, [topEdge], 3.0, 'fillet', 'top_g1');
  const res = draftPreFilletedWalls(filleted, {
    faces: [wall],
    pullDirection: [0, 0, 1],
    angleDeg: 5,
    neutralPlane: 0,
    tangentPropagation: false,
    continuityOverride: 'G2',
    filletRadiusScale: 0.8,
    g2Tension: 0.5,
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.reappliedEdgeNames.length, 1);
  assert.deepEqual(res.restoredContinuities, ['G2']);
  assert.ok(brepMassProperties(res.brep, 1).volume > 0);
});

test('Pillar 3d: Pre-chamfered box wall draft un-chamfers, drafts, and re-chamfers', () => {
  const box = makeBox('pre_ch', 40, 30, 20);
  const { topCap, sides } = classifyFacesByZ(box);
  const wall = sides[2];
  const topEdge = findSharedEdgeName(box, wall, topCap);
  assert.ok(topEdge);

  const chamfered = finishBrepEdges(box, [topEdge], 2.0, 'chamfer', 'top_ch');
  const res = draftPreFilletedWalls(chamfered, {
    faces: [wall],
    pullDirection: [0, 0, 1],
    angleDeg: 5,
    neutralPlane: 0,
    tangentPropagation: false,
  });

  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assert.equal(res.detectedBlends.length, 1);
  assert.equal(res.detectedBlends[0].kind, 'chamfer');
  assert.deepEqual(res.restoredContinuities, ['chamfer']);
});

// =========================================================================
// Structured Refusals & Input Validation
// =========================================================================

test('Structured refusals reject invalid pull direction, angles, missing faces, and out-of-range parting', () => {
  const box = makeBox('refusal_box', 20, 20, 20);
  const wall = getSideFaceNames(box)[0];

  assert.throws(
    () => draftWallsNeutralPlane(box, { faces: [wall], pullDirection: [0, 0, 0], angleDeg: 5 }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  assert.throws(
    () => draftWallsNeutralPlane(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 0 }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  assert.throws(
    () => draftWallsNeutralPlane(box, { faces: ['nonexistent'], pullDirection: [0, 0, 1], angleDeg: 5 }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  assert.throws(
    () => draftFromPartingLine(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, partingCoordinate: 25 }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  assert.throws(
    () => draftPreFilletedWalls(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, g2Tension: 1.5 }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );

  const isDraftInputError = err =>
    err instanceof BrepError && err instanceof BarocssError && !(err instanceof TypeError) && err.code === 'INPUT';

  for (const badBrep of [null, undefined, 42, 'bad', [], {}, { bodies: [], shells: [], faces: [], loops: [], coedges: [], edges: [], vertices: [] }]) {
    assert.throws(() => analyzeDraftTangentChain(badBrep, { seedFaces: [wall], pullDirection: [0, 0, 1] }), isDraftInputError);
    assert.throws(() => draftWallsNeutralPlane(badBrep, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5 }), isDraftInputError);
    assert.throws(() => draftFromPartingLine(badBrep, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5 }), isDraftInputError);
    assert.throws(() => draftPreFilletedWalls(badBrep, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5 }), isDraftInputError);
  }

  for (const badOpt of [null, undefined, 42, 'bad', []]) {
    assert.throws(() => analyzeDraftTangentChain(box, badOpt), isDraftInputError);
    assert.throws(() => draftWallsNeutralPlane(box, badOpt), isDraftInputError);
    assert.throws(() => draftFromPartingLine(box, badOpt), isDraftInputError);
    assert.throws(() => draftPreFilletedWalls(box, badOpt), isDraftInputError);
  }

  assert.throws(() => draftWallsNeutralPlane(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, id: 123 }), isDraftInputError);
  assert.throws(() => draftWallsNeutralPlane(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, neutralPlane: null }), isDraftInputError);
  assert.throws(() => draftWallsNeutralPlane(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, neutralPlane: {} }), isDraftInputError);
  assert.throws(() => draftFromPartingLine(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, mode: 'bogus' }), isDraftInputError);
  assert.throws(() => draftFromPartingLine(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, partingCurve: 42 }), isDraftInputError);
  assert.throws(() => draftFromPartingLine(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, partingCurve: [[0, 0, 0]] }), isDraftInputError);
  assert.throws(() => draftFromPartingLine(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, partingEdges: 'not-array' }), isDraftInputError);

  for (const nf of makeNonFiniteValues()) {
    if (nf === -1) continue;
    assert.throws(() => draftWallsNeutralPlane(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: nf }), isDraftInputError);
    assert.throws(() => draftFromPartingLine(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, samplesPerSegment: nf }), isDraftInputError);
  }

  const nullProto = () => Object.create(null);
  assert.throws(() => draftFromPartingLine(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, samplesPerSegment: 1 }), isDraftInputError);
  assert.throws(() => draftFromPartingLine(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, samplesPerSegment: nullProto() }), isDraftInputError);
  assert.throws(() => draftFromPartingLine(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, side: 'bogus' }), isDraftInputError);
  assert.throws(() => draftFromPartingLine(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, side: nullProto() }), isDraftInputError);
  assert.throws(() => draftFromPartingLine(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, mode: nullProto() }), isDraftInputError);
  assert.throws(() => draftWallsNeutralPlane(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: nullProto() }), isDraftInputError);
  assert.throws(() => draftPreFilletedWalls(box, { faces: [wall], pullDirection: [0, 0, 1], angleDeg: 5, g2Tension: nullProto() }), isDraftInputError);
});
