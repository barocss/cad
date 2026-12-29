import test from 'node:test';
import assert from 'node:assert/strict';
import {
  thinExtrude,
  isThinExtrudeError,
  checkBrep,
  brepEnclosingBounds,
  tessellateBrep,
  evaluateCadPart,
  massPropertiesOf,
  outputOf,
  saveCadPart,
  loadCadPart,
  exportStep,
  importStep,
  faceGeometry,
  evaluateCurve,
  evaluateSurface,
  curveDomain,
  surfaceDomain,
  CadPartError,
  CAD_ERROR_CODES,
  CAD_REFUSAL_CODES,
} from '../dist/index.js';
import {
  part,
  sketch,
  Plane,
  BarocssError,
  thinExtrudeSpec,
} from '../dist/api/index.js';

function assertStrictValid(brep, label = 'brep') {
  const report = checkBrep(brep, { strict: true });
  assert.equal(report.valid, true, `${label}: ${report.issues.join('; ')}`);
  assert.equal(brep.bodies.length, 1, `${label}: expected 1 solid body`);
  assert.equal(brep.bodies[0].kind, 'solid', `${label}: expected solid body`);
  assert.ok(brep.shells.length >= 1 && brep.shells[0].closed, `${label}: shell must be closed`);
}

function bboxOf(brep) {
  const b = brepEnclosingBounds(brep);
  return { min: b.min, max: b.max };
}

function meshBboxOf(brep) {
  const m = tessellateBrep(brep, { segmentsPerQuarter: 16 });
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < m.positions.length; i += 3) {
    minX = Math.min(minX, m.positions[i]); maxX = Math.max(maxX, m.positions[i]);
    minY = Math.min(minY, m.positions[i + 1]); maxY = Math.max(maxY, m.positions[i + 1]);
    minZ = Math.min(minZ, m.positions[i + 2]); maxZ = Math.max(maxZ, m.positions[i + 2]);
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

test('thinExtrude: straight open segment across one-side, other-side, and symmetric', () => {
  const segs = [{ kind: 'line', start: [0, 0], end: [40, 0] }];
  const cases = [
    ['one-side', 0, 3],
    ['other-side', -3, 0],
    ['symmetric', -1.5, 1.5],
  ];
  for (const [wallSide, yMin, yMax] of cases) {
    const res = thinExtrude({
      segments: segs,
      closed: false,
      wallThickness: 3,
      wallSide,
      endCap: 'miter',
      height: 12,
      from: 2,
    });
    assertStrictValid(res.brep, wallSide);
    assert.equal(res.open, true);
    const box = bboxOf(res.brep);
    assert.ok(Math.abs(box.min[0] - 0) < 1e-6);
    assert.ok(Math.abs(box.max[0] - 40) < 1e-6);
    assert.ok(Math.abs(box.min[1] - yMin) < 1e-6, `${wallSide} yMin=${box.min[1]}`);
    assert.ok(Math.abs(box.max[1] - yMax) < 1e-6, `${wallSide} yMax=${box.max[1]}`);
    assert.ok(Math.abs(box.min[2] - 2) < 1e-6);
    assert.ok(Math.abs(box.max[2] - 14) < 1e-6);
    const mass = massPropertiesOf({ kind: 'solid', brep: res.brep });
    assert.ok(Math.abs(mass.volume - 40 * 3 * 12) < 1e-5, `volume=${mass.volume}`);
  }
});

test('thinExtrude: open U-polyline with miter, round, and square end caps', () => {
  const segs = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [0, 20] },
    { kind: 'line', start: [30, 20] },
  ];
  const end = [30, 0];

  for (const endCap of ['miter', 'round', 'square']) {
    const res = thinExtrude({
      segments: segs,
      end,
      closed: false,
      wallThickness: 4,
      wallSide: 'symmetric',
      endCap,
      height: 10,
    });
    assertStrictValid(res.brep, `U-polyline-${endCap}`);
    const box = meshBboxOf(res.brep);
    if (endCap === 'square') {
      assert.ok(Math.abs(box.min[1] - -2) < 1e-4, `square cap extends by t/2: ${box.min[1]}`);
    } else if (endCap === 'round') {
      assert.ok(Math.abs(box.min[1] - -2) < 0.05, `round cap extends by t/2: ${box.min[1]}`);
    } else {
      assert.ok(Math.abs(box.min[1] - 0) < 1e-5, `miter cap stops at endpoint: ${box.min[1]}`);
    }
    const mass = massPropertiesOf({ kind: 'solid', brep: res.brep });
    if (endCap === 'round') {
      assert.ok(mass.volume > 2600 && mass.volume < 3100, `round volume=${mass.volume}`);
    } else {
      assert.ok(mass.volume > 2500 && mass.volume < 3200, `${endCap} volume=${mass.volume}`);
    }
  }
});

test('thinExtrude: open circular arc builds curved annular sector wall', () => {
  const res = thinExtrude({
    segments: [{ kind: 'arc', start: [20, 0], end: [0, 20], center: [0, 0], direction: 'ccw' }],
    closed: false,
    wallThickness: 4,
    wallSide: 'symmetric',
    endCap: 'round',
    height: 15,
  });
  assertStrictValid(res.brep, 'open-arc');
  const expectedArea = (0.25 * Math.PI * (22 * 22 - 18 * 18)) + Math.PI * 2 * 2;
  const mass = massPropertiesOf({ kind: 'solid', brep: res.brep });
  assert.ok(Math.abs(mass.volume - expectedArea * 15) < 1e-3, `arc volume=${mass.volume} vs ${expectedArea * 15}`);
});

test('thinExtrude: open and closed cubic NURBS splines including tilted plane', () => {
  const sCurve = {
    id: 'sCurve',
    kind: 'curve',
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [[0, 0, 5], [15, 22, 5], [30, -18, 5], [48, 4, 5]],
    weights: [1, 1, 1, 1],
  };
  const openRes = thinExtrude({
    curves: [sCurve],
    closed: false,
    wallThickness: 2.5,
    wallSide: 'symmetric',
    endCap: 'round',
    height: 8,
  });
  assertStrictValid(openRes.brep, 'open-spline');
  const box = bboxOf(openRes.brep);
  assert.ok(Math.abs(box.min[2] - 5) < 1e-4 && Math.abs(box.max[2] - 13) < 1e-4);

  const tiltedCurve = {
    id: 'tiltedCurve',
    kind: 'curve',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[0, 0, 0], [16, 12, 12], [32, 0, 24]],
    weights: [1, 1, 1],
  };
  const tiltedRes = thinExtrude({
    curves: [tiltedCurve],
    closed: false,
    wallThickness: 2,
    wallSide: 'one-side',
    endCap: 'miter',
    height: 10,
  });
  assertStrictValid(tiltedRes.brep, 'tilted-spline');

  const closedSpline = {
    id: 'closedSpline',
    kind: 'curve',
    degree: 3,
    knots: [0, 0, 0, 0, 0.2, 0.4, 0.6, 0.8, 1, 1, 1, 1],
    controlPoints: [
      [15, 0, 0], [15, 14, 0], [0, 16, 0], [-15, 14, 0],
      [-15, -14, 0], [0, -16, 0], [15, -14, 0], [15, 0, 0],
    ],
    weights: Array(8).fill(1),
  };
  const closedRes = thinExtrude({
    curves: [closedSpline],
    closed: true,
    wallThickness: 2,
    wallSide: 'one-side',
    height: 10,
  });
  assertStrictValid(closedRes.brep, 'closed-spline');
});

test('thinExtrude: closed circle & closed polygon loop across wallSide and draft', () => {
  const circleSeg = [{ kind: 'arc', start: [20, 0], center: [0, 0], direction: 'ccw' }];
  const one = thinExtrude({ segments: circleSeg, closed: true, wallThickness: 3, wallSide: 'one-side', height: 20 });
  assertStrictValid(one.brep, 'circle-one-side');
  assert.ok(Math.abs(massPropertiesOf({ kind: 'solid', brep: one.brep }).volume - Math.PI * (23 * 23 - 20 * 20) * 20) < 1e-2);

  const sym = thinExtrude({ segments: circleSeg, closed: true, wallThickness: 4, wallSide: 'symmetric', height: 20, draft: 5 });
  assertStrictValid(sym.brep, 'circle-annular-draft');

  const rectSegs = [
    { kind: 'line', start: [-10, -8] },
    { kind: 'line', start: [10, -8] },
    { kind: 'line', start: [10, 8] },
    { kind: 'line', start: [-10, 8] },
  ];
  const rectOther = thinExtrude({
    segments: rectSegs,
    closed: true,
    wallThickness: 2,
    wallSide: 'other-side',
    height: 10,
    draft: 3,
  });
  assertStrictValid(rectOther.brep, 'rect-other-side-draft');
});

test('thinExtrude: symmetric, two-sided (with draft & draft2), negative blind, and to-object (plane & solid)', () => {
  const line = [{ kind: 'line', start: [0, 0], end: [25, 0] }];

  const sym = thinExtrude({ segments: line, closed: false, wallThickness: 2, extent: 'symmetric', height: 20, from: 5 });
  assertStrictValid(sym.brep, 'symmetric-extent');
  assert.deepEqual(sym.zRange, [-5, 15]);

  const two = thinExtrude({
    segments: line,
    closed: false,
    wallThickness: 3,
    wallSide: 'symmetric',
    extent: 'two-sided',
    height: 10,
    height2: 6,
    draft: 4,
    draft2: -3,
  });
  assertStrictValid(two.brep, 'two-sided-tapered');
  assert.deepEqual(two.zRange, [-6, 10]);

  const neg = thinExtrude({ segments: line, closed: false, wallThickness: 2, extent: 'blind', height: -12, from: 4 });
  assertStrictValid(neg.brep, 'negative-blind');
  assert.deepEqual(neg.zRange, [-8, 4]);

  const toOblique = thinExtrude({
    segments: line,
    closed: false,
    wallThickness: 2,
    wallSide: 'symmetric',
    extent: 'to-object',
    from: 0,
    toObject: { plane: { point: [0, 0, 10], normal: [0.3, 0, 1] } },
  });
  assertStrictValid(toOblique.brep, 'to-oblique-plane');
  const obBox = bboxOf(toOblique.brep);
  assert.ok(obBox.max[2] > 9.5 && obBox.min[2] < 0.01);

  const capTarget = thinExtrude({
    segments: [{ kind: 'line', start: [5, -10], end: [20, -10] }],
    closed: false,
    wallThickness: 20,
    wallSide: 'one-side',
    height: 8,
    from: 12,
  });
  const toSolid = thinExtrude({
    segments: [{ kind: 'line', start: [10, 0], end: [15, 0] }],
    closed: false,
    wallThickness: 2,
    wallSide: 'symmetric',
    extent: 'to-object',
    from: 0,
    toObject: { solid: capTarget.solid },
  });
  assertStrictValid(toSolid.brep, 'to-solid-object');
  const solBox = bboxOf(toSolid.brep);
  assert.ok(Math.abs(solBox.max[2] - 12) < 1e-4, `expected stop at z=12, got ${solBox.max[2]}`);
});

test('thinExtrude: Part document evaluation, booleans (new/join/cut/intersect), extrude thin mode, and refusal checks', () => {
  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: { t: 2.5, h: 14 },
    features: [
      { id: 'base_sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 25] },
      { id: 'base', kind: 'extrude', sketch: 'base_sk', height: 6 },
      { id: 'rib_sk', kind: 'sketch', profile: 'polygon', points: [[4, 12.5], [20, 12.5], [32, 20]], closed: false },
      { id: 'rib', kind: 'thin-extrude', sketch: 'rib_sk', from: 6, height: { parameter: 'h' }, wallThickness: { parameter: 't' }, wallSide: 'symmetric', endCap: 'round', op: 'join', target: 'base' },
      { id: 'slot_sk', kind: 'sketch', profile: 'polygon', points: [[8, 6], [30, 6]], closed: false },
      { id: 'slot_cut', kind: 'thin-extrude', sketch: 'slot_sk', from: -1, height: 8, wallThickness: 3, wallSide: 'symmetric', op: 'cut', target: 'rib' },
      { id: 'clip_sk', kind: 'sketch', profile: 'rectangle', min: [2, 2], max: [38, 23] },
      { id: 'clipped', kind: 'extrude', sketch: 'clip_sk', height: 22, from: -2, thin: { wallThickness: 8, wallSide: 'other-side' }, op: 'intersect', target: 'slot_cut' },
    ],
  };

  const snap = evaluateCadPart(doc);
  const out = outputOf(snap, 'slot_cut');
  assertStrictValid(out.brep, 'part-join-cut-thin');
  assertStrictValid(outputOf(snap, 'clipped').brep, 'part-extrude-thin-intersect');

  const rt = loadCadPart(saveCadPart(snap));
  assertStrictValid(outputOf(rt, 'slot_cut').brep, 'roundtrip-part-thin');

  assert.throws(
    () => thinExtrude({
      segments: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [8, 0] },
        { kind: 'line', start: [8, 8] },
        { kind: 'line', start: [0, 8] },
      ],
      closed: true,
      wallThickness: 12,
      wallSide: 'other-side',
      height: 10,
    }),
    err => isThinExtrudeError(err) && err.refusal === 'OFFSET_FOLDS' && CAD_REFUSAL_CODES.includes(err.code),
  );

  assert.throws(
    () => evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'open_sk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0]], closed: false },
        { id: 'solid_ext', kind: 'extrude', sketch: 'open_sk', height: 10 },
      ],
    }),
    err => /thin/i.test(String(err)),
  );
});

test('facade API: part().thinExtrude with openPolygon, open SketchPath, and closed profile', () => {
  const closedSk = sketch(Plane.XY).rectangle({ w: 36, d: 24, x: 18, y: 12 });
  const p = part('housing')
    .thinExtrude(closedSk, { h: 16, wallThickness: 3, wallSide: 'one-side', endCap: 'miter' });
  const [wallId] = p.bodies();
  assert.ok(wallId);
  const wallBrep = outputOf(evaluateCadPart(p.doc), wallId).brep;
  assertStrictValid(wallBrep, 'facade-closed');

  const openPathSketch = sketch(Plane.XY)
    .moveTo([4, 12])
    .lineTo([18, 12])
    .arcTo([26, 20], { center: [18, 20], direction: 'ccw' })
    .open();
  const p2 = p.thinExtrude(openPathSketch, {
    h: 12,
    wallThickness: 2.5,
    wallSide: 'symmetric',
    endCap: 'round',
    op: 'join',
    target: wallId,
  });
  const [joinedId] = p2.bodies();
  assert.ok(joinedId);
  assertStrictValid(outputOf(evaluateCadPart(p2.doc), joinedId).brep, 'facade-open-join');

  assert.equal(thinExtrudeSpec(sketch(Plane.XY).openPolygon([[0, 0], [10, 0], [10, 10]]), { h: 8, wallThickness: 2 }).command, 'thin-extrude');
  assert.throws(
    () => part().thinExtrude(sketch(Plane.XY).openPolygon([[0, 0], [10, 0]]), { h: 8, wallThickness: -1 }),
    err => err instanceof BarocssError,
  );
});

function unitVec3(v) {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
}

function planeResidual(p, origin, unitNormal) {
  return Math.abs(
    (p[0] - origin[0]) * unitNormal[0]
    + (p[1] - origin[1]) * unitNormal[1]
    + (p[2] - origin[2]) * unitNormal[2],
  );
}

function faceBoundaryEdges(brep, face) {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const ceById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const edges = [];
  for (const lid of face.loops) {
    const loop = loopById.get(lid);
    for (const cid of loop.coedges) {
      edges.push(edgeById.get(ceById.get(cid).edge));
    }
  }
  return edges;
}

function assertObliqueTargetCap(brep, planeOrigin, planeNormal, startZ, expectedExtremeZ, expectedFaceCount, label) {
  assertStrictValid(brep, label);
  assert.equal(brep.faces.length, expectedFaceCount, `${label}: expected ${expectedFaceCount} faces (no surviving raw horizontal cap)`);

  const nTarget = unitVec3(planeNormal);
  const startFaces = [];
  const targetFaces = [];
  const rawHorizCapFaces = [];

  for (const face of brep.faces) {
    const geom = faceGeometry(face);
    if (geom.kind !== 'plane') continue;
    const fn = unitVec3(geom.n);
    const isHoriz = Math.abs(Math.abs(fn[2]) - 1) <= 1e-6;
    if (isHoriz && Math.abs(geom.o[2] - startZ) <= 1e-5) {
      startFaces.push(face);
    } else if (isHoriz) {
      rawHorizCapFaces.push(face);
    } else if (Math.abs(fn[0] * nTarget[0] + fn[1] * nTarget[1] + fn[2] * nTarget[2]) >= 1 - 1e-6) {
      targetFaces.push(face);
    }
  }

  assert.equal(rawHorizCapFaces.length, 0, `${label}: found unexpected horizontal non-start cap(s): ${rawHorizCapFaces.map(f => f.name ?? f.id).join(', ')}`);
  assert.equal(startFaces.length, 1, `${label}: expected 1 start cap at z=${startZ}`);
  assert.equal(targetFaces.length, 1, `${label}: expected 1 oblique target cap face`);

  const targetFace = targetFaces[0];
  assert.notEqual(targetFace.surface.kind, 'facets', `${label}: target cap must be analytic plane`);
  const { u, v } = surfaceDomain(targetFace.surface);
  const midPt = evaluateSurface(targetFace.surface, 0.5 * (u[0] + u[1]), 0.5 * (v[0] + v[1]));
  assert.ok(planeResidual(midPt, planeOrigin, nTarget) < 1e-6, `${label}: target face surface midpoint residual`);

  for (const edge of faceBoundaryEdges(brep, targetFace)) {
    const [t0, t1] = curveDomain(edge.curve);
    for (let k = 0; k <= 8; k++) {
      const pt = evaluateCurve(edge.curve, t0 + ((t1 - t0) * k) / 8);
      const res = planeResidual(pt, planeOrigin, nTarget);
      assert.ok(res < 1e-5, `${label}: target cap edge ${edge.id} residual ${res}`);
    }
  }

  const nonStartVerts = brep.vertices.filter(vt => Math.abs(vt.point[2] - startZ) > 1e-4);
  assert.ok(nonStartVerts.length > 0, `${label}: expected non-start vertices`);
  for (const vt of nonStartVerts) {
    const res = planeResidual(vt.point, planeOrigin, nTarget);
    assert.ok(res < 1e-6, `${label}: non-start vertex (${vt.point.join(',')}) residual ${res}`);
  }

  const box = bboxOf(brep);
  const actualExtreme = expectedExtremeZ >= startZ ? box.max[2] : box.min[2];
  assert.ok(
    Math.abs(actualExtreme - expectedExtremeZ) < 1e-4,
    `${label}: expected extreme Z ${expectedExtremeZ}, got ${actualExtreme}`,
  );
}

test('thinExtrude to-object (#1378): outward draft 0/-2/-10/-25 deg to oblique plane + horizontal control + native & STEP round-trip', () => {
  const obliquePlane = { origin: [0, 0, 10], normal: [0, -1, 1], xAxis: [1, 0, 0] };

  for (const draft of [0, -2, -10, -25]) {
    const doc = {
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0]], closed: false },
        {
          id: 'wall',
          kind: 'thin-extrude',
          sketch: 'sk',
          extent: 'to-object',
          wallThickness: 2,
          wallSide: 'symmetric',
          endCap: 'miter',
          draft,
          toObject: { plane: obliquePlane },
        },
      ],
    };

    const k = Math.tan((-draft * Math.PI) / 180);
    const expectedMaxZ = 11 / (1 - k);
    if (draft === -25) {
      assert.ok(Math.abs(expectedMaxZ - 20.6111258111) < 1e-6);
    }

    const snap = evaluateCadPart(doc);
    const out = outputOf(snap, 'wall');
    const nativeRt = outputOf(loadCadPart(saveCadPart(snap)), 'wall');
    const stepRt = importStep(exportStep(out));

    assertObliqueTargetCap(out.brep, obliquePlane.origin, obliquePlane.normal, 0, expectedMaxZ, 6, `draft=${draft} direct`);
    assertObliqueTargetCap(nativeRt.brep, obliquePlane.origin, obliquePlane.normal, 0, expectedMaxZ, 6, `draft=${draft} native-rt`);
    assertObliqueTargetCap(stepRt, obliquePlane.origin, obliquePlane.normal, 0, expectedMaxZ, 6, `draft=${draft} step-rt`);
  }

  // Horizontal plane control: draft -25 deg to flat Z = 10
  const flatDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0]], closed: false },
      {
        id: 'wall',
        kind: 'thin-extrude',
        sketch: 'sk',
        extent: 'to-object',
        wallThickness: 2,
        wallSide: 'symmetric',
        endCap: 'miter',
        draft: -25,
        toObject: { plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      },
    ],
  };
  const flatSnap = evaluateCadPart(flatDoc);
  const flatOut = outputOf(flatSnap, 'wall');
  const flatNative = outputOf(loadCadPart(saveCadPart(flatSnap)), 'wall');
  const flatStep = importStep(exportStep(flatOut));
  const expectedExpand = 10 * Math.tan((25 * Math.PI) / 180);
  for (const [tag, brep] of [['flat-direct', flatOut.brep], ['flat-native', flatNative.brep], ['flat-step', flatStep]]) {
    assertStrictValid(brep, tag);
    assert.equal(brep.faces.length, 6, `${tag}: expected 6 faces`);
    const b = bboxOf(brep);
    assert.ok(Math.abs(b.min[2] - 0) < 1e-6 && Math.abs(b.max[2] - 10) < 1e-6, `${tag}: z bounds`);
    assert.ok(Math.abs(b.max[1] - (1 + expectedExpand)) < 1e-5, `${tag}: outward Y expansion`);
    assert.ok(Math.abs(b.min[1] + (1 + expectedExpand)) < 1e-5, `${tag}: outward -Y expansion`);
    for (const vt of brep.vertices) {
      assert.ok(Math.abs(vt.point[2]) < 1e-6 || Math.abs(vt.point[2] - 10) < 1e-6, `${tag}: vertex z=${vt.point[2]}`);
    }
  }
});

test('thinExtrude to-object (#1378): diverging outward draft refusals, negative dir, curved arc, and solid target', () => {
  const makeObliquePart = (draft, plane = { origin: [0, 0, 10], normal: [0, -1, 1], xAxis: [1, 0, 0] }) => ({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0]], closed: false },
      {
        id: 'wall',
        kind: 'thin-extrude',
        sketch: 'sk',
        extent: 'to-object',
        wallThickness: 2,
        wallSide: 'symmetric',
        endCap: 'miter',
        draft,
        toObject: { plane },
      },
    ],
  });

  // Parallel (-45 deg vs 45 deg plane) and steeper (-50 deg) outward draft must refuse cleanly.
  for (const draft of [-45, -50]) {
    assert.throws(
      () => evaluateCadPart(makeObliquePart(draft)),
      err => err instanceof CadPartError && err.code === 'GEOMETRY' && err.details.category === 'GEOMETRY',
    );
    assert.throws(
      () => thinExtrude({
        segments: [{ kind: 'line', start: [0, 0], end: [20, 0] }],
        closed: false,
        wallThickness: 2,
        wallSide: 'symmetric',
        endCap: 'miter',
        extent: 'to-object',
        draft,
        toObject: { plane: { point: [0, 0, 10], normal: [0, -1, 1] } },
      }),
      err => isThinExtrudeError(err) && err.refusal === 'GEOMETRY' && CAD_ERROR_CODES.includes(err.code),
    );
  }

  // Corner-driven diagonal divergence: face slope tan(40°) * ||h|| < 1, but miter corner velocity (k, k) · h > 1.
  assert.throws(
    () => evaluateCadPart(makeObliquePart(-40, { origin: [0, 0, 10], normal: [-0.7, -0.7, 1], xAxis: [1, 0, 0.7] })),
    err => err instanceof CadPartError && err.code === 'GEOMETRY' && err.details.category === 'GEOMETRY',
  );

  // Negative extrusion direction (-Z) with -25 deg outward draft to oblique plane z = -10 - y
  const negSnap = evaluateCadPart(makeObliquePart(-25, { origin: [0, 0, -10], normal: [0, -1, -1], xAxis: [1, 0, 0] }));
  const negOut = outputOf(negSnap, 'wall');
  const expectedNegMinZ = -(11 / (1 - Math.tan((25 * Math.PI) / 180)));
  assertObliqueTargetCap(negOut.brep, [0, 0, -10], [0, -1, -1], 0, expectedNegMinZ, 6, 'neg-dir-direct');
  assertObliqueTargetCap(importStep(exportStep(negOut)), [0, 0, -10], [0, -1, -1], 0, expectedNegMinZ, 6, 'neg-dir-step');

  // Curved open arc with round caps and -20 deg outward draft to oblique plane z = 20 + 0.4 y
  const arcDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: [{ kind: 'arc', start: [20, 0], end: [0, 20], center: [0, 0], direction: 'ccw' }],
        closed: false,
      },
      {
        id: 'wall',
        kind: 'thin-extrude',
        sketch: 'sk',
        extent: 'to-object',
        wallThickness: 2,
        wallSide: 'symmetric',
        endCap: 'round',
        draft: -20,
        toObject: { plane: { origin: [0, 0, 20], normal: [0, -0.4, 1], xAxis: [1, 0, 0] } },
      },
    ],
  };
  const arcSnap = evaluateCadPart(arcDoc);
  const arcOut = outputOf(arcSnap, 'wall');
  const arcRt = outputOf(loadCadPart(saveCadPart(arcSnap)), 'wall');
  const arcStep = importStep(exportStep(arcOut));
  const arcPlaneNorm = unitVec3([0, -0.4, 1]);
  for (const [label, brep] of [['arc-direct', arcOut.brep], ['arc-native', arcRt.brep], ['arc-step', arcStep]]) {
    assertStrictValid(brep, label);
    const nonStart = brep.vertices.filter(vt => Math.abs(vt.point[2]) > 1e-4);
    assert.ok(nonStart.length > 0, `${label}: non-start vertices`);
    for (const vt of nonStart) {
      assert.ok(planeResidual(vt.point, [0, 0, 20], arcPlaneNorm) < 1e-5, `${label}: vertex residual`);
    }
  }

  // Tilted solid body target (both face selection and solid target) with -25 deg draft
  const slabDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'slab_sk',
        kind: 'sketch',
        profile: 'rectangle',
        min: [-30, -30],
        max: [50, 30],
        plane: { origin: [0, 0, 10], normal: [0, -1, 1], xAxis: [1, 0, 0] },
      },
      { id: 'slab', kind: 'extrude', sketch: 'slab_sk', height: 4 },
      { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0]], closed: false },
      {
        id: 'wall',
        kind: 'thin-extrude',
        sketch: 'sk',
        extent: 'to-object',
        wallThickness: 2,
        wallSide: 'symmetric',
        endCap: 'miter',
        draft: -25,
        toObject: 'slab',
      },
    ],
  };
  const slabSnap = evaluateCadPart(slabDoc);
  const slabOut = outputOf(slabSnap, 'wall');
  const expectedSlabMaxZ = 11 / (1 - Math.tan((25 * Math.PI) / 180));
  assertObliqueTargetCap(slabOut.brep, [0, 0, 10], [0, -1, 1], 0, expectedSlabMaxZ, 6, 'solid-target-direct');
  assertObliqueTargetCap(importStep(exportStep(slabOut)), [0, 0, 10], [0, -1, 1], 0, expectedSlabMaxZ, 6, 'solid-target-step');
});

test('open mixed line/arc/nurbs chain thin-extrude handles one-side, other-side, and symmetric offsets without dead-zone gaps (#5879)', () => {
  const mixedSegs = [
    { kind: 'line', start: [0, 0] },
    { kind: 'arc', start: [25, 0], center: [25, 20], direction: 'ccw' },
    { kind: 'nurbs', start: [45, 20], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[45, 20], [45, 35], [30, 50], [10, 45]], weights: [1, 1, 1, 1] },
  ];
  for (const [wallSide, endCap, minVol, maxVol] of [
    ['one-side', 'miter', 4400, 4700],
    ['other-side', 'miter', 4800, 5150],
    ['symmetric', 'miter', 4600, 4950],
    ['symmetric', 'round', 4700, 5050],
  ]) {
    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'loop', closed: false, segments: mixedSegs },
        { id: 'wall', kind: 'thin-extrude', sketch: 'sk', height: 15, wallThickness: 3, wallSide, endCap },
      ],
    });
    const out = outputOf(snap, 'wall');
    assertStrictValid(out.brep, `${wallSide}/${endCap}`);
    const vol = massPropertiesOf(out, 1).volume;
    assert.ok(vol >= minVol && vol <= maxVol, `${wallSide}/${endCap} volume ${vol} outside [${minVol}, ${maxVol}]`);
  }
});
