import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { encodeStudioFile, readStudioFile, readStudioFileWithCache } from '../src/engine/container';
import {
  evaluateDrivenDimensionsFromBodies,
  measureFaceDistanceFromMeshes,
} from '../src/engine/drivenDimensions';
import { evaluateDoc } from '../src/engine/evaluate';
import type { DisplayMesh } from '../src/engine/mesh';
import { readStudioDoc } from '../src/engine/migrate';
import { setDrivenDimension } from '../src/engine/parameters';
import { toPartDocument } from '../src/engine/part';
import { resolveSketchDims } from '../src/sketch/reopen';

const near = (a: number, b: number, eps = 1e-5) =>
  assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b}`);

function build1253Doc(
  bOrigin: [number, number, number],
  options: { swapped?: boolean; mode?: 'normal' | 'min'; bMin?: [number, number]; bMax?: [number, number] } = {},
): StudioDoc {
  const { swapped = false, mode = 'min', bMin = [-6, -5], bMax = [6, 5] } = options;
  let doc: StudioDoc = emptyDoc();
  // Sketch A on XY from [-10,-10] to [10,10], extruded 10 mm -> n1.top is Z=10
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  // Sketch B on YZ-aligned plane, extruded 1 mm along +X -> n3.bottom is X=bOrigin[0]
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: bMin,
    max: bMax,
    plane: { origin: bOrigin, normal: [1, 0, 0], xAxis: [0, 1, 0] },
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 1 });

  const refA = { body: { node: 1, side: 'solid' as const }, face: 'n1.top' };
  const refB = { body: { node: 3, side: 'solid' as const }, face: 'n3.bottom' };
  doc = setDrivenDimension(doc, 'face_gap', {
    kind: 'face-distance',
    mode,
    a: swapped ? refB : refA,
    b: swapped ? refA : refB,
  });

  // Separate 10x10 mm pad at X=30..40 with extrusion height face_gap + 5
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [30, -5], max: [40, 5] });
  doc = withNode(doc, { kind: 'extrude', sketch: 4, height: { expr: 'face_gap + 5' } });
  return doc;
}

function makeSingleFaceMesh(
  name: string,
  positions: number[],
  indices: number[],
  normal: [number, number, number],
  centroid: [number, number, number],
): DisplayMesh {
  const vertexCount = positions.length / 3;
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < vertexCount; i++) {
    normals[i * 3] = normal[0];
    normals[i * 3 + 1] = normal[1];
    normals[i * 3 + 2] = normal[2];
  }
  return {
    positions: Float64Array.from(positions),
    normals,
    faceOfVertex: new Float32Array(vertexCount),
    indices: Uint32Array.from(indices),
    faces: [{
      index: 0,
      id: name,
      name,
      kind: 'plane',
      normal,
      centroid,
      area: 1,
      exact: { kind: 'plane', o: centroid, n: normal },
    }],
    edgeLines: new Float64Array(),
    edgeOfSegment: new Float32Array(),
    edges: [],
    bounds: { min: [-100, -100, -100], max: [100, 100, 100] },
  };
}

test('#1253 crossing planar face interiors return 0 mm and drive pad height 5 mm / 500 mm^3 in both operand orders', () => {
  for (const swapped of [false, true]) {
    const doc = build1253Doc([0, 0, 10], { swapped, mode: 'min' });
    const part = toPartDocument(doc);
    assert.equal(part.parameters.face_gap, 0);

    const ev = evaluateDoc(doc, 1);
    assert.ok(ev.ok && ev.bodies.length === 3);
    const pad = ev.bodies[2];
    near(pad.volume!, 500, 1e-4);
    near(pad.mesh.bounds.max[2] - pad.mesh.bounds.min[2], 5, 1e-5);

    const uiEval = evaluateDrivenDimensionsFromBodies(doc, ev.bodies, resolveSketchDims);
    assert.equal(uiEval.values.face_gap, 0);

    const direct = measureFaceDistanceFromMeshes(
      ev.bodies[swapped ? 1 : 0].mesh,
      swapped ? 'n3.bottom' : 'n1.top',
      ev.bodies[swapped ? 0 : 1].mesh,
      swapped ? 'n1.top' : 'n3.bottom',
      'min',
    );
    assert.equal(direct, 0);
  }
});

test('#1253 boundary-touching perpendicular faces return 0 mm even when no vertex lies on the other face', () => {
  // B origin Z=15 => n3.bottom spans Z=10..20, touching n1.top (Z=10) along Y=-6..6
  for (const swapped of [false, true]) {
    const doc = build1253Doc([0, 0, 15], { swapped, mode: 'min' });
    assert.equal(toPartDocument(doc).parameters.face_gap, 0);
    const ev = evaluateDoc(doc, 1);
    assert.ok(ev.ok && ev.bodies.length === 3);
    near(ev.bodies[2].volume!, 500, 1e-4);
    assert.equal(evaluateDrivenDimensionsFromBodies(doc, ev.bodies, resolveSketchDims).values.face_gap, 0);
  }

  // Wider face B (Y=-20..20) whose touching edge at Z=10 has both endpoints outside n1.top (X=-10..10, Y=-10..10)
  for (const swapped of [false, true]) {
    const wide = build1253Doc([0, 0, 15], { swapped, mode: 'min', bMin: [-20, -5], bMax: [20, 5] });
    assert.equal(toPartDocument(wide).parameters.face_gap, 0);
    const ev = evaluateDoc(wide, 1);
    assert.ok(ev.ok);
    near(ev.bodies[2].volume!, 500, 1e-4);
    assert.equal(evaluateDrivenDimensionsFromBodies(wide, ev.bodies, resolveSketchDims).values.face_gap, 0);
  }
});

test('#1253 separated perpendicular faces (Z=25 -> 10 mm) drive pad height 15 mm / 1500 mm^3', () => {
  for (const swapped of [false, true]) {
    const doc = build1253Doc([0, 0, 25], { swapped, mode: 'min' });
    near(toPartDocument(doc).parameters.face_gap, 10);

    const ev = evaluateDoc(doc, 1);
    assert.ok(ev.ok && ev.bodies.length === 3);
    const pad = ev.bodies[2];
    near(pad.volume!, 1500, 1e-4);
    near(pad.mesh.bounds.max[2] - pad.mesh.bounds.min[2], 15, 1e-5);

    const uiEval = evaluateDrivenDimensionsFromBodies(doc, ev.bodies, resolveSketchDims);
    near(uiEval.values.face_gap, 10);
  }
});

test('#1253 non-intersecting faces whose infinite planes cross return exact positive distance (not 0)', () => {
  // 1) Infinite planes Z=10 and X=15 cross, but bounded faces are separated by 5 mm in X
  for (const swapped of [false, true]) {
    const doc = build1253Doc([15, 0, 10], { swapped, mode: 'min' });
    near(toPartDocument(doc).parameters.face_gap, 5);
    const ev = evaluateDoc(doc, 1);
    assert.ok(ev.ok);
    near(ev.bodies[2].volume!, 1000, 1e-4); // height = 5 + 5 = 10
    near(evaluateDrivenDimensionsFromBodies(doc, ev.bodies, resolveSketchDims).values.face_gap, 5);
  }

  // 2) Infinite planes Z=10 and X=14 cross, separated by dx=4 and dz=3 => exact 5 mm diagonal gap
  for (const swapped of [false, true]) {
    const doc = build1253Doc([14, 0, 18], { swapped, mode: 'min' });
    near(toPartDocument(doc).parameters.face_gap, 5);
    const ev = evaluateDoc(doc, 1);
    assert.ok(ev.ok);
    near(ev.bodies[2].volume!, 1000, 1e-4);
    near(evaluateDrivenDimensionsFromBodies(doc, ev.bodies, resolveSketchDims).values.face_gap, 5);
  }

  // 3) Skew edge-to-edge closest distance (no vertex achieves minimum distance: vertices > 5.6 mm, edge-edge = 3 mm)
  const meshA = makeSingleFaceMesh('fA', [-5, 0, 0, 5, 0, 0, 0, -5, -5], [0, 1, 2], [0, -Math.SQRT1_2, Math.SQRT1_2], [0, -1, -1]);
  const meshB = makeSingleFaceMesh('fB', [0, -5, 3, 0, 5, 3, 5, 0, 8], [0, 1, 2], [-Math.SQRT1_2, 0, Math.SQRT1_2], [1, 0, 4]);
  near(measureFaceDistanceFromMeshes(meshA, 'fA', meshB, 'fB', 'min')!, 3, 1e-9);
  near(measureFaceDistanceFromMeshes(meshB, 'fB', meshA, 'fA', 'min')!, 3, 1e-9);

  // 4) Two rotated solid bars whose infinite planes intersect and closest pair is strictly interior skew edge-to-edge (3 mm)
  let skewDoc: StudioDoc = emptyDoc();
  skewDoc = withNode(skewDoc, { kind: 'sketch', profile: 'rectangle', min: [-10, -2], max: [10, 2] });
  skewDoc = withNode(skewDoc, { kind: 'extrude', sketch: 0, height: 4, from: -4 }); // Z=-4..0
  skewDoc = withNode(skewDoc, { kind: 'rotate', parent: { node: 1, side: 'solid' }, axis: 'z', angle: 37 });
  skewDoc = withNode(skewDoc, { kind: 'sketch', profile: 'rectangle', min: [-10, -2], max: [10, 2], plane: { origin: [0, 0, 3], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  skewDoc = withNode(skewDoc, { kind: 'extrude', sketch: 3, height: 4 }); // Z=3..7
  skewDoc = withNode(skewDoc, { kind: 'rotate', parent: { node: 4, side: 'solid' }, axis: 'z', angle: -53 });
  // Compare side wall of bar A (tilted in X/Y, top edge at Z=0) vs side wall of bar B (bottom edge at Z=3)
  const evSkew = evaluateDoc(skewDoc, 1);
  assert.ok(evSkew.ok && evSkew.bodies.length === 2);
  near(measureFaceDistanceFromMeshes(evSkew.bodies[0].mesh, 'n1.side0', evSkew.bodies[1].mesh, 'n4.side0', 'min')!, 3, 1e-6);
  near(measureFaceDistanceFromMeshes(evSkew.bodies[1].mesh, 'n4.side0', evSkew.bodies[0].mesh, 'n1.side0', 'min')!, 3, 1e-6);
});

test('#1253 preserves parallel normal-distance mode, coplanar crossing detection, and tiny positive gaps', () => {
  // Parallel faces offset laterally: normal mode returns Z-gap (5), min mode returns 3D distance (hypot(20, 5))
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 }); // n1.top at Z=10, X=0..10
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [30, 0], max: [40, 10], plane: { origin: [0, 0, 15], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 10 }); // n3.bottom at Z=15, X=30..40
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 2);
  near(measureFaceDistanceFromMeshes(ev.bodies[0].mesh, 'n1.top', ev.bodies[1].mesh, 'n3.bottom', 'normal')!, 5);
  near(measureFaceDistanceFromMeshes(ev.bodies[0].mesh, 'n1.top', ev.bodies[1].mesh, 'n3.bottom', 'min')!, Math.hypot(20, 5));

  // Coplanar crossing '+' rectangles in Z=10 with no vertex inside the other
  let crossDoc: StudioDoc = emptyDoc();
  crossDoc = withNode(crossDoc, { kind: 'sketch', profile: 'rectangle', min: [-10, -2], max: [10, 2] });
  crossDoc = withNode(crossDoc, { kind: 'extrude', sketch: 0, height: 10 }); // n1.top at Z=10
  crossDoc = withNode(crossDoc, { kind: 'sketch', profile: 'rectangle', min: [-2, -10], max: [2, 10], plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  crossDoc = withNode(crossDoc, { kind: 'extrude', sketch: 2, height: 5 }); // n3.bottom at Z=10
  const evCross = evaluateDoc(crossDoc, 1);
  assert.ok(evCross.ok && evCross.bodies.length === 2);
  assert.equal(measureFaceDistanceFromMeshes(evCross.bodies[0].mesh, 'n1.top', evCross.bodies[1].mesh, 'n3.bottom', 'min'), 0);
  assert.equal(measureFaceDistanceFromMeshes(evCross.bodies[1].mesh, 'n3.bottom', evCross.bodies[0].mesh, 'n1.top', 'min'), 0);

  // Tiny sub-nanometre positive gap (2^-45 mm) must not snap to zero
  const tinyGap = 2 ** -45;
  const f1 = makeSingleFaceMesh('f1', [-4, -4, 0, 4, -4, 0, 0, 4, 0], [0, 1, 2], [0, 0, 1], [0, 0, 0]);
  const f2 = makeSingleFaceMesh('f2', [0, 0, tinyGap, 2, 0, 1, 0, 2, 1], [0, 1, 2], [0, 0, 1], [0.5, 0.5, 0.5]);
  const dTiny = measureFaceDistanceFromMeshes(f1, 'f1', f2, 'f2', 'min')!;
  assert.ok(dTiny > 0 && Math.abs(dTiny - tinyGap) <= tinyGap * 1e-6, `got ${dTiny}`);
});

test('#1253 driven pad and measurement helper agree before and after native .bcad encode/reopen/rebuild', async () => {
  for (const { z, expectedGap, expectedVol } of [
    { z: 10, expectedGap: 0, expectedVol: 500 },
    { z: 25, expectedGap: 10, expectedVol: 1500 },
  ]) {
    const doc = build1253Doc([0, 0, z], { mode: 'min' });
    const evBefore = evaluateDoc(doc, 1);
    assert.ok(evBefore.ok && evBefore.bodies.length === 3);
    const uiBefore = evaluateDrivenDimensionsFromBodies(doc, evBefore.bodies, resolveSketchDims);
    near(uiBefore.values.face_gap, expectedGap);
    near(evBefore.bodies[2].volume!, expectedVol, 1e-4);

    // 1. Studio JSON document reader round-trip
    const readJson = readStudioDoc(JSON.stringify(doc));
    assert.ok('doc' in readJson, JSON.stringify(readJson));
    near(toPartDocument(readJson.doc).parameters.face_gap, expectedGap);

    // 2. Native .bcad container encode + reopen without & with display-mesh cache
    const plainBytes = encodeStudioFile(doc);
    const reopenedPlain = await readStudioFile(plainBytes);
    assert.ok('doc' in reopenedPlain, JSON.stringify(reopenedPlain));

    const cachedBytes = encodeStudioFile(doc, { cachedBodies: evBefore.bodies });
    const reopenedCached = await readStudioFileWithCache(cachedBytes);
    assert.ok('doc' in reopenedCached, JSON.stringify(reopenedCached));
    assert.ok(reopenedCached.cachedBodies?.length === 3);

    // Rebuild reopened document and verify helper + driven pad agreement
    for (const rebuiltDoc of [readJson.doc, reopenedPlain.doc, reopenedCached.doc]) {
      const partAfter = toPartDocument(rebuiltDoc);
      near(partAfter.parameters.face_gap, expectedGap);
      const evAfter = evaluateDoc(rebuiltDoc, 2);
      assert.ok(evAfter.ok && evAfter.bodies.length === 3);
      near(evAfter.bodies[2].volume!, expectedVol, 1e-4);
      const uiAfter = evaluateDrivenDimensionsFromBodies(rebuiltDoc, evAfter.bodies, resolveSketchDims);
      near(uiAfter.values.face_gap, expectedGap);
    }
  }
});
