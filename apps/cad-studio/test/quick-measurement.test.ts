import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, type BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { DisplayMesh, Vec3 } from '@barocss/cad-model/engine/mesh';
import type { Selection } from '@barocss/cad-model/app/commands';
import { emptySel } from '../src/app/studioConstants';
import { nema17BracketDoc } from '../src/app/quickstartTemplates';
import { computeQuickMeasurement } from '../src/app/quickMeasurement';
import {
  QUICK_MEASUREMENT_KEY,
  parseQuickMeasurement,
  readQuickMeasurementPreference,
  writeQuickMeasurementPreference,
} from '../src/app/quickMeasurementPreference';
import { createValueStore } from '../src/state/valueStore';
import { UI_COPY_LIMITS } from '../src/ui/cadContract';
import { ViewDisplayControls } from '../src/ui/ViewDisplayControls';
import { ViewportStatusBar } from '../src/ui/ViewportStatusBar';

function makeSpherePatchBody(
  key: string,
  cx: number,
  cy: number,
  cz: number,
  r: number,
  uSteps: number,
  vSteps: number,
  ySign: 1 | -1 = 1,
): BodyResult {
  const pos: number[] = [];
  const nor: number[] = [];
  const faceOfVertex: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= uSteps; i++) {
    const phi = (i / uSteps) * Math.PI;
    for (let j = 0; j <= vSteps; j++) {
      const theta = (j / vSteps) * Math.PI;
      const nx = Math.sin(phi) * Math.cos(theta);
      const ny = ySign * Math.sin(phi) * Math.sin(theta);
      const nz = Math.cos(phi);
      pos.push(cx + r * nx, cy + r * ny, cz + r * nz);
      nor.push(nx, ny, nz);
      faceOfVertex.push(0);
    }
  }
  const stride = vSteps + 1;
  for (let i = 0; i < uSteps; i++) {
    for (let j = 0; j < vSteps; j++) {
      const a = i * stride + j;
      const b = (i + 1) * stride + j;
      const c = (i + 1) * stride + (j + 1);
      const d = i * stride + (j + 1);
      idx.push(a, b, c, a, c, d);
    }
  }
  const mesh: DisplayMesh = {
    positions: new Float64Array(pos),
    normals: new Float32Array(nor),
    faceOfVertex: new Float32Array(faceOfVertex),
    indices: new Uint32Array(idx),
    faces: [
      {
        index: 0,
        id: `${key}.f0`,
        name: `${key}.f0`,
        kind: 'curved',
        normal: [0, 1, 0],
        centroid: [cx, cy + r, cz],
        area: 2 * Math.PI * r * r,
      },
    ],
    edgeLines: new Float64Array(0),
    edgeOfSegment: new Float32Array(0),
    edges: [],
    bounds: {
      min: [cx - r, cy, cz - r],
      max: [cx + r, cy + r, cz + r],
    },
  };
  return {
    key,
    ref: { node: 0, side: 'solid' },
    mesh,
    volume: 1,
    area: 2 * Math.PI * r * r,
    topology: { kind: 'solid', bodyCount: 1, openShells: 0, boundaryEdges: 0 },
  } as unknown as BodyResult;
}

function makeTubeDoc(rOuter = 10, rInner = 5, height = 12): StudioDoc {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: rOuter });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [0, 0], radius: rInner });
  return doc;
}

test('quickMeasurementPreference defaults ON, persists only its own key, and degrades gracefully when storage fails', () => {
  assert.equal(parseQuickMeasurement('off'), false);
  for (const raw of [null, '', 'on', 'true', '1', 'OFF', 'invalid']) {
    assert.equal(parseQuickMeasurement(raw), true);
  }
  const calls: unknown[] = [];
  assert.deepEqual(
    readQuickMeasurementPreference(() => ({
      getItem(key) {
        calls.push(key);
        return 'off';
      },
    })),
    { enabled: false, persistent: true },
  );
  assert.equal(
    writeQuickMeasurementPreference(
      () => ({
        setItem(key, value) {
          calls.push([key, value]);
        },
      }),
      true,
    ),
    true,
  );
  assert.deepEqual(calls, [QUICK_MEASUREMENT_KEY, [QUICK_MEASUREMENT_KEY, 'on']]);

  const denied = () => {
    throw new Error('storage blocked');
  };
  assert.deepEqual(readQuickMeasurementPreference(denied), { enabled: true, persistent: false });
  assert.equal(writeQuickMeasurementPreference(denied, false), false);
});

test('computeQuickMeasurement handles single vertex, straight edge, planar face, and non-qualifying selections', () => {
  const doc = rectanglePart(40, 30, 10);
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok);
  const { bodies } = res;
  const mesh = bodies[0].mesh;

  // Empty, body, sketch, or >2 entities return null
  assert.equal(computeQuickMeasurement({ doc, bodies, selection: emptySel }), null);
  assert.equal(computeQuickMeasurement({ doc, bodies, selection: { faces: [], edges: [], bodies: [0] } }), null);
  assert.equal(computeQuickMeasurement({ doc, bodies, selection: { faces: [], edges: [], bodies: [], sketches: [0] } }), null);
  assert.equal(
    computeQuickMeasurement({
      doc,
      bodies,
      selection: {
        faces: [
          { body: 0, face: 0 },
          { body: 0, face: 1 },
          { body: 0, face: 2 },
        ],
        edges: [],
        bodies: [],
      },
    }),
    null,
  );

  // Single vertex (including -0 normalization)
  const vRes = computeQuickMeasurement({
    doc,
    bodies,
    selection: { ...emptySel, vertices: [{ body: 0, at: [-0, 30, 10] }] },
  });
  assert.ok(vRes);
  assert.equal(vRes.kind, 'vertex');
  assert.equal(vRes.text, 'Vertex · (0, 30, 10) mm');
  assert.deepEqual(vRes.metrics.coordinatesMm, [-0, 30, 10]);

  // Single straight edge (40 mm along X)
  const edge40 = mesh.edges.find(e => e.straight && Math.abs(Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]) - 40) < 1e-6);
  assert.ok(edge40);
  const eRes = computeQuickMeasurement({
    doc,
    bodies,
    selection: { ...emptySel, edges: [{ body: 0, edge: edge40.index }] },
  });
  assert.ok(eRes);
  assert.equal(eRes.kind, 'edge');
  assert.equal(eRes.text, 'Edge · L 40 mm');
  assert.ok(Math.abs((eRes.metrics.lengthMm ?? 0) - 40) < 1e-9);

  // Single planar face (top face: 40 * 30 = 1200 mm²)
  const topFace = mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.9);
  assert.ok(topFace);
  const fRes = computeQuickMeasurement({
    doc,
    bodies,
    selection: { ...emptySel, faces: [{ body: 0, face: topFace.index }] },
  });
  assert.ok(fRes);
  assert.equal(fRes.kind, 'face');
  assert.equal(fRes.text, 'Face · Area 1200 mm²');
  assert.ok(Math.abs((fRes.metrics.areaMm2 ?? 0) - 1200) < 1e-6);
});

test('computeQuickMeasurement handles circular edges, arc edges, cylindrical hole/boss faces, and two-entity coaxial/parallel pairs', () => {
  const bracket = nema17BracketDoc();
  const res = evaluateDoc(bracket, 1);
  assert.ok(res.ok);
  const { bodies } = res;
  const mesh = bodies[0].mesh;

  // Pilot bore cylindrical hole face (Ø 22 mm, height 5 mm)
  const pilotWall = mesh.faces.find(f => f.kind === 'curved' && Math.abs((f.nativeBoreDiameter ?? 2 * (f.radius ?? 0)) - 22) < 1e-3);
  assert.ok(pilotWall);
  const holeFaceReadout = computeQuickMeasurement({
    doc: bracket,
    bodies,
    selection: { ...emptySel, faces: [{ body: 0, face: pilotWall.index }] },
  });
  assert.ok(holeFaceReadout);
  assert.equal(holeFaceReadout.kind, 'face');
  assert.match(holeFaceReadout.text, /^Hole · Ø 22 mm · Area /);
  assert.ok(Math.abs((holeFaceReadout.metrics.diameterMm ?? 0) - 22) < 1e-6);

  // Pilot bore circular rim edges (top z=5 and bottom z=0, Ø 22 mm, R 11 mm, center (24, 24, z))
  const pilotCircles = mesh.edges.filter(e => e.nativeCircle && Math.abs(e.nativeCircle.radius - 11) < 1e-6);
  assert.ok(pilotCircles.length >= 2);
  const topPilotEdge = pilotCircles.find(e => Math.abs(e.nativeCircle!.centre[2] - 5) < 1e-6)!;
  const botPilotEdge = pilotCircles.find(e => Math.abs(e.nativeCircle!.centre[2] - 0) < 1e-6)!;
  assert.ok(topPilotEdge && botPilotEdge);

  const circleReadout = computeQuickMeasurement({
    doc: bracket,
    bodies,
    selection: { ...emptySel, edges: [{ body: 0, edge: topPilotEdge.index }] },
  });
  assert.ok(circleReadout);
  assert.equal(circleReadout.text, 'Circle · Ø 22 mm · R 11 mm · Ctr (24, 24, 5)');

  // Coaxial circular edges (top & bottom pilot rims, 5 mm apart)
  const coaxialCircles = computeQuickMeasurement({
    doc: bracket,
    bodies,
    selection: {
      ...emptySel,
      edges: [
        { body: 0, edge: topPilotEdge.index },
        { body: 0, edge: botPilotEdge.index },
      ],
    },
  });
  assert.ok(coaxialCircles);
  assert.equal(coaxialCircles.metrics.coaxial, true);
  assert.ok(Math.abs((coaxialCircles.metrics.minDistanceMm ?? 0) - 5) < 1e-4);
  assert.ok(Math.abs((coaxialCircles.metrics.centerDistanceMm ?? 0) - 5) < 1e-6);
  assert.equal(coaxialCircles.text, 'Dist 5 mm · Ctr 5 mm (coaxial)');

  // Two parallel M3.5 mounting hole walls on 31 mm NEMA-17 spacing (centers at (8.5, 8.5) and (39.5, 8.5), r = 1.75)
  const boltWalls = mesh.faces.filter(f => f.kind === 'curved' && Math.abs((f.radius ?? 0) - 1.75) < 1e-4);
  assert.equal(boltWalls.length, 4);
  const holeA = boltWalls.find(f => Math.abs((f.exact?.kind === 'cylinder' ? f.exact.c[0] : f.centroid[0]) - 8.5) < 1 && Math.abs((f.exact?.kind === 'cylinder' ? f.exact.c[1] : f.centroid[1]) - 8.5) < 1)!;
  const holeB = boltWalls.find(f => Math.abs((f.exact?.kind === 'cylinder' ? f.exact.c[0] : f.centroid[0]) - 39.5) < 1 && Math.abs((f.exact?.kind === 'cylinder' ? f.exact.c[1] : f.centroid[1]) - 8.5) < 1)!;
  assert.ok(holeA && holeB, `expected holeA && holeB, got ${boltWalls.length}`);
  const boltPair = computeQuickMeasurement({
    doc: bracket,
    bodies,
    selection: {
      ...emptySel,
      faces: [
        { body: 0, face: holeA.index },
        { body: 0, face: holeB.index },
      ],
    },
  });
  assert.ok(boltPair, 'expected boltPair');
  assert.ok(Math.abs((boltPair.metrics.centerDistanceMm ?? 0) - 31) < 1e-4, `expected boltPair ctr ~31, got ${boltPair.metrics.centerDistanceMm}`);
  assert.ok(Math.abs((boltPair.metrics.minDistanceMm ?? 0) - 27.5) < 0.05, `expected boltPair dist ~27.5, got ${boltPair.metrics.minDistanceMm}`);
  assert.equal(boltPair.metrics.angleDeg, 0);
  assert.match(boltPair.text, /Ctr 31 mm/);

  // Planar face + cylindrical hole face (y=0 front face to pilot bore center at y=24, r=11 -> axis 24 mm, dist 13 mm)
  const frontFace = mesh.faces.find(f => f.kind === 'plane' && f.normal[1] < -0.9)!;
  assert.ok(frontFace, 'expected frontFace');
  const faceToHole = computeQuickMeasurement({
    doc: bracket,
    bodies,
    selection: {
      ...emptySel,
      faces: [
        { body: 0, face: frontFace.index },
        { body: 0, face: pilotWall.index },
      ],
    },
  });
  assert.ok(faceToHole, 'expected faceToHole');
  assert.ok(Math.abs((faceToHole.metrics.axisDistanceMm ?? 0) - 24) < 1e-4, `expected axis dist 24, got ${faceToHole.metrics.axisDistanceMm}`);
  assert.ok(Math.abs((faceToHole.metrics.minDistanceMm ?? 0) - 13) < 0.05, `expected faceToHole min dist 13, got ${faceToHole.metrics.minDistanceMm}`);
  assert.match(faceToHole.text, /Axis 24 mm/);

  // Outer cylinder boss face (non-hole) + arc edge from vertical corner fillet
  const boxForFillet = rectanglePart(20, 20, 10);
  const boxPreEval = evaluateDoc(boxForFillet, 1);
  assert.ok(boxPreEval.ok);
  const filletTargetEdge = boxPreEval.bodies[0].mesh.edges.find(
    e => e.straight && Math.abs(e.a[2] - e.b[2]) > 5,
  )?.names[0];
  assert.ok(filletTargetEdge);
  const filletedDoc = withNode(boxForFillet, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [filletTargetEdge], radius: 3 });
  const filletEval = evaluateDoc(filletedDoc, 1);
  assert.ok(filletEval.ok, filletEval.ok ? '' : JSON.stringify(filletEval.error));
  const arcEdge = filletEval.bodies[0].mesh.edges.find(e => !e.straight && e.nativeCircle && Math.abs(e.nativeCircle.radius - 3) < 1e-4);
  assert.ok(arcEdge, 'expected arcEdge with radius 3');
  const arcReadout = computeQuickMeasurement({
    doc: filletedDoc,
    bodies: filletEval.bodies,
    selection: { ...emptySel, edges: [{ body: 0, edge: arcEdge.index }] },
  });
  assert.ok(arcReadout, 'expected arcReadout');
  assert.match(arcReadout.text, /^Arc · L 4\.712 mm · R 3 mm · Ø 6 mm · Ctr /);

  let cylDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 });
  cylDoc = withNode(cylDoc, { kind: 'extrude', sketch: 0, height: 15 });
  const cylEval = evaluateDoc(cylDoc, 1);
  assert.ok(cylEval.ok, cylEval.ok ? '' : JSON.stringify(cylEval.error));
  const outerCyl = cylEval.bodies[0].mesh.faces.find(f => f.kind === 'curved');
  assert.ok(outerCyl, 'expected outerCyl curved face');
  const outerCylReadout = computeQuickMeasurement({
    doc: cylDoc,
    bodies: cylEval.bodies,
    selection: { ...emptySel, faces: [{ body: 0, face: outerCyl.index }] },
  });
  assert.ok(outerCylReadout, 'expected outerCylReadout');
  assert.match(outerCylReadout.text, /^Cylinder · Ø 16 mm · Area /);

  // Two concentric coplanar circles on tube top face (outer R10, inner R5 -> dist 5 mm, ctr 0 mm coaxial)
  const tubeDoc = makeTubeDoc(10, 5, 12);
  const tubeEval = evaluateDoc(tubeDoc, 1);
  assert.ok(tubeEval.ok, tubeEval.ok ? '' : JSON.stringify(tubeEval.error));
  const topCircles = tubeEval.bodies[0].mesh.edges.filter(
    e => e.nativeCircle && Math.abs(e.nativeCircle.centre[2] - 12) < 1e-6,
  );
  assert.equal(topCircles.length, 2);
  const concentricCircles = computeQuickMeasurement({
    doc: tubeDoc,
    bodies: tubeEval.bodies,
    selection: {
      ...emptySel,
      edges: [
        { body: 0, edge: topCircles[0].index },
        { body: 0, edge: topCircles[1].index },
      ],
    },
  });
  assert.ok(concentricCircles, 'expected concentricCircles');
  assert.equal(concentricCircles.metrics.coaxial, true);
  assert.ok(Math.abs((concentricCircles.metrics.centerDistanceMm ?? 1) - 0) < 1e-6, `expected concentric ctr 0, got ${concentricCircles.metrics.centerDistanceMm}`);
  assert.ok(Math.abs((concentricCircles.metrics.minDistanceMm ?? 0) - 5) < 1e-4, `expected concentric min 5, got ${concentricCircles.metrics.minDistanceMm}`);
  assert.equal(concentricCircles.text, 'Dist 5 mm · Ctr 0 mm (coaxial)');

  // Two parallel planar faces & two perpendicular planar faces
  const boxEval = evaluateDoc(rectanglePart(20, 10, 5), 1);
  assert.ok(boxEval.ok, 'expected boxEval.ok');
  const boxMesh = boxEval.bodies[0].mesh;
  const topF = boxMesh.faces.find(f => f.normal[2] > 0.9)!;
  const botF = boxMesh.faces.find(f => f.normal[2] < -0.9)!;
  const sideF = boxMesh.faces.find(f => f.normal[0] > 0.9)!;

  const parallelFaces = computeQuickMeasurement({
    doc: rectanglePart(20, 10, 5),
    bodies: boxEval.bodies,
    selection: { ...emptySel, faces: [{ body: 0, face: topF.index }, { body: 0, face: botF.index }] },
  });
  assert.ok(parallelFaces, 'expected parallelFaces');
  assert.equal(parallelFaces.text, 'Dist 5 mm · ∠ 0°');

  const perpFaces = computeQuickMeasurement({
    doc: rectanglePart(20, 10, 5),
    bodies: boxEval.bodies,
    selection: { ...emptySel, faces: [{ body: 0, face: topF.index }, { body: 0, face: sideF.index }] },
  });
  assert.ok(perpFaces, 'expected perpFaces');
  assert.equal(perpFaces.text, 'Dist 0 mm · ∠ 90°');

  // Two straight edges + vertex-to-vertex
  const edgeX = boxMesh.edges.find(e => e.axis === 'x' && e.a[2] > 4)!;
  const edgeY = boxMesh.edges.find(e => e.axis === 'y' && e.a[2] < 1)!;
  assert.ok(edgeX && edgeY, 'expected edgeX && edgeY');
  const edgePair = computeQuickMeasurement({
    doc: rectanglePart(20, 10, 5),
    bodies: boxEval.bodies,
    selection: { ...emptySel, edges: [{ body: 0, edge: edgeX.index }, { body: 0, edge: edgeY.index }] },
  });
  assert.ok(edgePair, 'expected edgePair');
  assert.equal(edgePair.text, 'Dist 5 mm · ∠ 90°');

  const vertPair = computeQuickMeasurement({
    doc: rectanglePart(20, 10, 5),
    bodies: boxEval.bodies,
    selection: {
      ...emptySel,
      vertices: [
        { body: 0, at: [0, 0, 0] },
        { body: 0, at: [3, 4, 0] },
      ],
    },
  });
  assert.ok(vertPair);
  assert.equal(vertPair.text, 'Dist 5 mm · Δ(3, 4, 0)');
});

test('computeQuickMeasurement respects document units (inch/mm) and display precision', () => {
  const baseDoc = rectanglePart(25.4, 25.4, 12.7);
  const res = evaluateDoc(baseDoc, 1);
  assert.ok(res.ok);
  const { bodies } = res;
  const mesh = bodies[0].mesh;
  const edge254 = mesh.edges.find(e => e.straight && Math.abs(Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]) - 25.4) < 1e-6)!;
  const topFace = mesh.faces.find(f => f.normal[2] > 0.9)!;
  const botFace = mesh.faces.find(f => f.normal[2] < -0.9)!;

  const baseDrawing = { sheet: 'A4' as const, projection: 'third' as const, hidden: true, dimensions: [] };

  // Inch units (default 3 trimmed decimals)
  const inchDoc: StudioDoc = {
    ...baseDoc,
    drawing: { ...baseDrawing, units: 'inch' },
  };
  const inchEdge = computeQuickMeasurement({
    doc: inchDoc,
    bodies,
    selection: { ...emptySel, edges: [{ body: 0, edge: edge254.index }] },
  });
  assert.ok(inchEdge);
  assert.equal(inchEdge.unit, 'inch');
  assert.equal(inchEdge.text, 'Edge · L 1 in');

  const inchFace = computeQuickMeasurement({
    doc: inchDoc,
    bodies,
    selection: { ...emptySel, faces: [{ body: 0, face: topFace.index }] },
  });
  assert.ok(inchFace);
  assert.equal(inchFace.text, 'Face · Area 1 in²');

  // Explicit inch precision (4 decimal places)
  const inchPrec4Doc: StudioDoc = {
    ...baseDoc,
    drawing: { ...baseDrawing, units: 'inch', precision: { inch: 4 } },
  };
  const inchPair = computeQuickMeasurement({
    doc: inchPrec4Doc,
    bodies,
    selection: { ...emptySel, faces: [{ body: 0, face: topFace.index }, { body: 0, face: botFace.index }] },
  });
  assert.ok(inchPair);
  assert.equal(inchPair.text, 'Dist 0.5000 in · ∠ 0°');

  // Explicit mm precision (3 decimal places)
  const mmPrec3Doc: StudioDoc = {
    ...baseDoc,
    drawing: { ...baseDrawing, units: 'mm', precision: { mm: 3 } },
  };
  const mmFace = computeQuickMeasurement({
    doc: mmPrec3Doc,
    bodies,
    selection: { ...emptySel, faces: [{ body: 0, face: topFace.index }] },
  });
  assert.ok(mmFace);
  assert.equal(mmFace.text, 'Face · Area 645.160 mm²');

  // Avoid silent rounding to zero for tiny nonzero separation
  const tinyPair = computeQuickMeasurement({
    doc: baseDoc,
    bodies,
    selection: {
      ...emptySel,
      vertices: [
        { body: 0, at: [0, 0, 0] },
        { body: 0, at: [0, 0, 1e-5] },
      ],
    },
  });
  assert.ok(tinyPair);
  assert.match(tinyPair.text, /1\.00e-5 mm/);
});

test('computeQuickMeasurement evaluates dense curved face pairs in under 5 ms with BVH pruning', () => {
  // 2 opposing curved hemispheres of 3200 triangles each -> 6400 triangles total, closest gap 10 mm
  const bodyA = makeSpherePatchBody('a', 0, 0, 0, 10, 40, 40, 1);
  const bodyB = makeSpherePatchBody('b', 0, 30, 0, 10, 40, 40, -1);
  const doc = emptyDoc();
  const selection: Selection = {
    faces: [
      { body: 0, face: 0 },
      { body: 1, face: 0 },
    ],
    edges: [],
    bodies: [],
  };

  // Warmup JIT once
  const warmup = computeQuickMeasurement({ doc, bodies: [bodyA, bodyB], selection });
  assert.ok(warmup);

  const started = performance.now();
  const readout = computeQuickMeasurement({ doc, bodies: [bodyA, bodyB], selection });
  const elapsedMs = performance.now() - started;

  assert.ok(readout);
  assert.ok(Math.abs((readout.metrics.minDistanceMm ?? 0) - 10) < 0.05);
  assert.ok(elapsedMs < 5, `Expected < 5 ms for 6400-triangle pair, got ${elapsedMs.toFixed(2)} ms`);

  // Crossing/overlapping spheres report exact 0 mm
  const overlapB = makeSpherePatchBody('b2', 0, 15, 0, 10, 20, 20, -1);
  const overlapReadout = computeQuickMeasurement({ doc, bodies: [bodyA, overlapB], selection });
  assert.ok(overlapReadout);
  assert.equal(overlapReadout.metrics.minDistanceMm, 0);
});

test('ViewDisplayControls exposes Quick measurement toggle with concise tooltip and session-only notice', () => {
  const renderControls = (enabled: boolean, persistent: boolean) =>
    renderToStaticMarkup(
      createElement(ViewDisplayControls, {
        doc: emptyDoc(),
        viewport: { current: null },
        cornerRight: { current: null },
        display: {
          displayOpen: true,
          setDisplayOpen: () => {},
          displayMode: 'shaded-with-edges',
          setDisplayMode: () => {},
          effectiveDisplayMode: 'shaded-with-edges',
          clearDisplayModeFailure: () => {},
          isolatedInstances: undefined,
          setIsolatedInstances: () => {},
          isolationSelection: undefined,
        },
        view: {
          ortho: false,
          sketching: false,
          wheelZoom: { enabled: false, persistent: true, set: () => {} },
          sketchReopenCamera: { enabled: true, persistent: true, set: () => {} },
          quickMeasurement: { enabled, persistent, set: () => {} },
          ao: true,
          setAo: () => {},
          theme: 'dark',
          setTheme: () => {},
          rendering: false,
          printing: false,
          viewBackend: 'webgpu',
        },
        section: {
          section: null,
          documentSession: 0,
          setSection: () => {},
          sectionHatchOn: false,
          setSectionHatchOn: () => {},
          sectionBox: { min: [0, 0, 0], max: [10, 10, 10] },
          sectionFacePick: null,
          setSectionFacePick: () => {},
          sketchSection: () => {},
          cameraEye: () => [0, 0, 100] as Vec3,
        },
        analysis: {
          analysis: null,
          setAnalysis: () => {},
          mapKind: null,
          setMapKind: () => {},
          mapLegend: null,
          mapScope: { kind: 'whole' } as unknown as Parameters<typeof ViewDisplayControls>[0]['analysis']['mapScope'],
          mapHover: null,
          setMapHover: () => {},
          mouldResult: null,
          mouldSpread: 0,
          setMouldSpread: () => {},
        },
        picking: {
          pickFilter: 'all',
          cyclePickFilter: () => {},
          snapStep: 1,
          cycleSnapStep: () => {},
          setSelection: () => {},
        },
        explodeStore: createValueStore(0),
      }),
    );

  const onHtml = renderControls(true, true);
  assert.match(onHtml, /aria-label="Quick measurement"/);
  assert.match(onHtml, /aria-pressed="true"/);
  assert.doesNotMatch(onHtml, /aria-label="Quick measurement preference"/);

  for (const attr of ['data-tip-desc', 'title'] as const) {
    for (const match of onHtml.matchAll(new RegExp(`${attr}="([^"]*)"`, 'g'))) {
      assert.ok(match[1].length <= UI_COPY_LIMITS.tooltipDescMaxChars, `Tooltip too long: ${match[1]}`);
    }
  }

  const offSessionHtml = renderControls(false, false);
  assert.match(offSessionHtml, /aria-label="Quick measurement"[^>]*aria-pressed="false"/);
  assert.match(offSessionHtml, /aria-label="Quick measurement preference"[^>]*>Session only/);
});

test('ViewportStatusBar renders Quick measurement above status readout and respects preference and model state', () => {
  const doc = rectanglePart(40, 30, 10);
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok);
  const { bodies } = res;
  const topFace = bodies[0].mesh.faces.find(f => f.normal[2] > 0.9)!;
  const selection: Selection = { faces: [{ body: 0, face: topFace.index }], edges: [], bodies: [] };
  const baseProps = {
    ortho: false,
    busy: false,
    slow: false,
    modelUnavailable: false,
    fresh: true,
    doc,
    bodies,
    shownBodies: bodies,
    selection,
    lastMs: 12.2,
    hasInstances: false,
    viewportInstances: [],
    instanceEntries: new Map(),
    placedBusy: false,
    cursorSink: { current: null },
  };

  // Default ON: renders quick measurement pill and keeps .corner-left > .mono first-class status line intact
  const htmlOn = renderToStaticMarkup(createElement(ViewportStatusBar, { ...baseProps, quickMeasurementEnabled: true }));
  assert.match(htmlOn, /<div class="corner-left"><div class="quick-measure-bar" role="status" aria-label="Quick measurement"/);
  assert.match(htmlOn, /Face · Area 1200 mm²/);
  assert.match(htmlOn, /<span class="mono muted" title="Perspective · 1 solid · 12 ms">Perspective · 1 solid · 12 ms<\/span>/);

  // Disabled via preference: omits quick-measure-bar
  const htmlOff = renderToStaticMarkup(createElement(ViewportStatusBar, { ...baseProps, quickMeasurementEnabled: false }));
  assert.doesNotMatch(htmlOff, /quick-measure-bar/);
  assert.match(htmlOff, /Perspective · 1 solid · 12 ms/);

  // Model unavailable or hidden mode (sketch/render/drawing): omits quick-measure-bar
  const htmlUnavail = renderToStaticMarkup(
    createElement(ViewportStatusBar, { ...baseProps, quickMeasurementEnabled: true, modelUnavailable: true }),
  );
  assert.doesNotMatch(htmlUnavail, /quick-measure-bar/);

  const htmlHidden = renderToStaticMarkup(
    createElement(ViewportStatusBar, { ...baseProps, quickMeasurementEnabled: true, hideQuickMeasurement: true }),
  );
  assert.doesNotMatch(htmlHidden, /quick-measure-bar/);
});

