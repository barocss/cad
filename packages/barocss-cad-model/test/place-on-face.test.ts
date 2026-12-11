import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx, type Values } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import {
  PLACE_ON_FACE,
  placeOnFaceCommand,
  placeOnFaceSpinStep,
  placeOnFaceValuesFromHit,
} from '../src/app/placeOnFaceCommand';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, featureLabel, usesOf, withNode, type PartInstance, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { toPartDocument } from '../src/engine/part';
import {
  computePlaceOnFaceFrame,
  placeOnFaceRotation,
  sampleMeshSurfaceHit,
  type SurfaceCandidate,
} from '../src/engine/placeOnFace';
import { placedDoc } from '../src/engine/placedDoc';
import { isRefusal } from '../src/engine/refusal';
import { dot, len, sub, unit, type Vec3 } from '../src/engine/vec3';

const blank: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };

function make(id: string, doc: StudioDoc, values: Values): StudioDoc {
  const cmd = commands.find(entry => entry.id === id);
  assert.ok(cmd && cmd.build, `missing command ${id}`);
  const ctx: Ctx = { ...blank, doc };
  return cmd.build(ctx, { ...(cmd.defaults?.(ctx) ?? {}), ...values });
}

function bodiesOf(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.hint}`);
  return res.bodies;
}

function candidatesOf(bodies: readonly BodyResult[]): SurfaceCandidate[] {
  return bodies.map((body, bodyIndex) => ({ bodyIndex, bodyKey: body.key, mesh: body.mesh }));
}

function closestNormalFace(body: BodyResult, targetNormal: Vec3) {
  let best = body.mesh.faces[0];
  let bestDot = -Infinity;
  for (const face of body.mesh.faces) {
    if (face.kind !== 'plane') continue;
    const n = unit(face.exact?.kind === 'plane' ? face.exact.n : face.normal);
    const d = dot(n, targetNormal);
    if (d > bestDot) {
      bestDot = d;
      best = face;
    }
  }
  return { face: best, alignment: bestDot };
}

function signedPlaneDistance(point: Vec3, planeOrigin: Vec3, planeNormal: Vec3): number {
  return dot(sub(point, planeOrigin), unit(planeNormal));
}

test('Place on Face: vertical wall alignment, gap, negative embed, spin 90°, and flip', () => {
  // Wall block [0..40] x [0..60] x [0..50] and a rectangular bracket [80..92] x [0..8] x [0..16] (12 x 8 x 16)
  let doc = make('box', emptyDoc(), { w: 40, d: 60, h: 50, x: 0, y: 0, z: 0 });
  doc = make('box', doc, { w: 12, d: 8, h: 16, x: 80, y: 0, z: 0 });
  const bodies = bodiesOf(doc);
  const wallIdx = bodies.findIndex(b => b.mesh.bounds.max[0] <= 41);
  const partIdx = 1 - wallIdx;
  const part = bodies[partIdx];

  // Raycast +X vertical wall at (40, 30, 25)
  const hit = sampleMeshSurfaceHit(candidatesOf(bodies), [120, 30, 25], [-1, 0, 0], {
    skipBodyKeys: new Set([part.key]),
  });
  assert.ok(hit, 'expected ray hit on vertical +X wall');
  assert.equal(hit.bodyIndex, wallIdx);
  assert.ok(Math.abs(hit.point[0] - 40) <= 1e-4);
  assert.ok(dot(hit.normal, [1, 0, 0]) > 1 - 1e-9);

  const ctx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [partIdx] } };
  assert.ok(placeOnFaceCommand.available(ctx).ok);

  // 1) Flush (gap = 0)
  const baseValues = placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), hit);
  const flushDoc = placeOnFaceCommand.build!(ctx, baseValues);
  const flushPart = bodiesOf(flushDoc).find(b => b.key !== bodies[wallIdx].key)!;
  const flushBase = closestNormalFace(flushPart, [-1, 0, 0]);
  assert.ok(Math.abs(flushBase.alignment - 1) <= 1e-6, `expected normal dot = 1, got ${flushBase.alignment}`);
  assert.ok(Math.abs(flushPart.mesh.bounds.min[0] - 40) <= 1e-4, `expected minX=40, got ${flushPart.mesh.bounds.min[0]}`);
  assert.ok(Math.abs(flushPart.mesh.bounds.max[0] - 56) <= 1e-4, `expected maxX=56, got ${flushPart.mesh.bounds.max[0]}`);
  // Width 12 along Y, depth 8 along Z before spin
  assert.ok(Math.abs((flushPart.mesh.bounds.max[1] - flushPart.mesh.bounds.min[1]) - 12) <= 1e-4);
  assert.ok(Math.abs((flushPart.mesh.bounds.max[2] - flushPart.mesh.bounds.min[2]) - 8) <= 1e-4);

  // 2) Positive gap (+4 mm off wall)
  const gapDoc = placeOnFaceCommand.build!(ctx, { ...baseValues, gap: 4 });
  const gapPart = bodiesOf(gapDoc).find(b => b.key !== bodies[wallIdx].key)!;
  assert.ok(Math.abs(gapPart.mesh.bounds.min[0] - 44) <= 1e-4);
  assert.ok(Math.abs(gapPart.mesh.bounds.max[0] - 60) <= 1e-4);

  // 3) Negative gap (-3 mm embedded into wall)
  const embedDoc = placeOnFaceCommand.build!(ctx, { ...baseValues, gap: -3 });
  const embedPart = bodiesOf(embedDoc).find(b => b.key !== bodies[wallIdx].key)!;
  assert.ok(Math.abs(embedPart.mesh.bounds.min[0] - 37) <= 1e-4);
  assert.ok(Math.abs(embedPart.mesh.bounds.max[0] - 53) <= 1e-4);

  // 4) Spin +90° swaps in-plane extents (8 along Y, 12 along Z) while keeping flush X = 40
  const spunValues = placeOnFaceSpinStep(baseValues, 90);
  assert.equal(spunValues.spinDeg, 90);
  const spunPart = bodiesOf(placeOnFaceCommand.build!(ctx, spunValues)).find(b => b.key !== bodies[wallIdx].key)!;
  assert.ok(Math.abs(spunPart.mesh.bounds.min[0] - 40) <= 1e-4);
  assert.ok(Math.abs((spunPart.mesh.bounds.max[1] - spunPart.mesh.bounds.min[1]) - 8) <= 1e-4);
  assert.ok(Math.abs((spunPart.mesh.bounds.max[2] - spunPart.mesh.bounds.min[2]) - 12) <= 1e-4);

  // 5) Flip normal puts bracket on opposite side of wall plane (x in [24, 40])
  const flipPart = bodiesOf(placeOnFaceCommand.build!(ctx, { ...baseValues, flip: 'yes' }))
    .find(b => b.key !== bodies[wallIdx].key)!;
  const flipBase = closestNormalFace(flipPart, [1, 0, 0]);
  assert.ok(Math.abs(flipBase.alignment - 1) <= 1e-6);
  assert.ok(Math.abs(flipPart.mesh.bounds.max[0] - 40) <= 1e-4);
  assert.ok(Math.abs(flipPart.mesh.bounds.min[0] - 24) <= 1e-4);
});

test('Place on Face: 45° and 30° oblique slopes achieve exact normal dot=1 and offset error <= 1e-4 mm', () => {
  for (const slopeDeg of [45, 30]) {
    // Tilt a 60 x 50 x 10 slab by slopeDeg about Y so its top face has normal [sin(slope), 0, cos(slope)]
    let doc = make('box', emptyDoc(), { w: 60, d: 50, h: 10, x: -30, y: -25, z: -10 });
    doc = withNode(doc, { kind: 'rotate', parent: { node: doc.nodes.length - 1, side: 'solid' }, axis: 'y', angle: slopeDeg, pivot: [0, 0, 0] });
    // Bracket to attach: 10 x 10 x 14
    doc = make('box', doc, { w: 10, d: 10, h: 14, x: 80, y: 0, z: 0 });
    const bodies = bodiesOf(doc);
    const rampIdx = bodies.findIndex(b => b.mesh.bounds.min[0] < 10);
    const partIdx = 1 - rampIdx;
    const ramp = bodies[rampIdx], part = bodies[partIdx];

    const rad = slopeDeg * Math.PI / 180;
    const expectedNormal: Vec3 = [Math.sin(rad), 0, Math.cos(rad)];
    // Cast a ray straight along -expectedNormal toward the origin (0, 0, 0) on the sloped top face
    const rayOrigin: Vec3 = [expectedNormal[0] * 80, 0, expectedNormal[2] * 80];
    const rayDir: Vec3 = [-expectedNormal[0], 0, -expectedNormal[2]];
    const hit = sampleMeshSurfaceHit(candidatesOf(bodies), rayOrigin, rayDir, {
      skipBodyKeys: new Set([part.key]),
    });
    assert.ok(hit, `expected ray hit on ${slopeDeg}° sloped face`);
    assert.equal(hit.bodyIndex, rampIdx);
    assert.ok(dot(hit.normal, expectedNormal) > 1 - 1e-6, `slope ${slopeDeg}° hit normal mismatch`);
    assert.ok(len(hit.point) <= 1e-4, `expected hit near origin on ${slopeDeg}° slope, got ${hit.point}`);

    const ctx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [partIdx] } };
    const values = placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), hit);

    // Flush (gap = 0) and positive gap (2.5 mm) and negative embed (-1.5 mm)
    for (const gap of [0, 2.5, -1.5]) {
      const nextDoc = placeOnFaceCommand.build!(ctx, { ...values, gap, spinDeg: 35 });
      const placed = bodiesOf(nextDoc).find(b => b.key !== ramp.key)!;
      const wantBaseNormal: Vec3 = [-expectedNormal[0], -expectedNormal[1], -expectedNormal[2]];
      const { face: baseFace, alignment } = closestNormalFace(placed, wantBaseNormal);
      assert.ok(Math.abs(alignment - 1) <= 1e-6, `slope ${slopeDeg}° gap=${gap}: normal dot=${alignment}`);
      const dist = signedPlaneDistance(baseFace.centroid, hit.point, expectedNormal);
      assert.ok(Math.abs(dist - gap) <= 1e-4, `slope ${slopeDeg}° gap=${gap}: expected offset ${gap}, got ${dist}`);
    }
  }
});

test('Place on Face: curved cylindrical wall aligns to exact radial outward normal and offset <= 1e-4 mm', () => {
  // Cylinder centered at (0, 0, 0..60), radius 25 mm, plus a small sensor block 10 x 6 x 12
  let doc = make('cylinder', emptyDoc(), { r: 25, h: 60, x: 0, y: 0, z: 0 });
  doc = make('box', doc, { w: 10, d: 6, h: 12, x: 70, y: 0, z: 0 });
  const bodies = bodiesOf(doc);
  const cylIdx = bodies.findIndex(b => b.mesh.bounds.min[0] < 0);
  const partIdx = 1 - cylIdx;
  const cyl = bodies[cylIdx], part = bodies[partIdx];

  // Aim at cylinder wall at an oblique azimuth theta = 37°, height z = 30
  const theta = 37 * Math.PI / 180;
  const expectedNormal: Vec3 = [Math.cos(theta), Math.sin(theta), 0];
  const rayOrigin: Vec3 = [expectedNormal[0] * 80, expectedNormal[1] * 80, 30];
  const rayDir: Vec3 = [-expectedNormal[0], -expectedNormal[1], 0];
  const hit = sampleMeshSurfaceHit(candidatesOf(bodies), rayOrigin, rayDir, {
    skipBodyKeys: new Set([part.key]),
  });
  assert.ok(hit, 'expected ray hit on curved cylinder wall');
  assert.equal(hit.bodyIndex, cylIdx);
  assert.equal(hit.faceKind, 'curved');
  const radialDist = Math.hypot(hit.point[0], hit.point[1]);
  assert.ok(Math.abs(radialDist - 25) <= 1e-4, `expected hit at R=25, got ${radialDist}`);
  assert.ok(Math.abs(dot(hit.normal, expectedNormal) - 1) <= 1e-6, `cylinder normal dot=${dot(hit.normal, expectedNormal)}`);

  const ctx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [partIdx] } };
  const values = placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), hit);

  for (const gap of [0, 3, -2]) {
    const placedDoc = placeOnFaceCommand.build!(ctx, { ...values, gap, spinDeg: 90 });
    const placed = bodiesOf(placedDoc).find(b => b.key !== cyl.key)!;
    const wantBaseNormal: Vec3 = [-expectedNormal[0], -expectedNormal[1], 0];
    const { face: baseFace, alignment } = closestNormalFace(placed, wantBaseNormal);
    assert.ok(Math.abs(alignment - 1) <= 1e-6, `cylinder gap=${gap}: normal dot=${alignment}`);
    const dist = signedPlaneDistance(baseFace.centroid, hit.point, expectedNormal);
    assert.ok(Math.abs(dist - gap) <= 1e-4, `cylinder gap=${gap}: expected offset ${gap}, got ${dist}`);
  }
});

test('Place on Face: curved sphere surface aligns to smooth outward normal', () => {
  let doc = make('sphere', emptyDoc(), { r: 25, x: 0, y: 0, z: 0 });
  doc = make('box', doc, { w: 8, d: 8, h: 10, x: 70, y: 0, z: 0 });
  const bodies = bodiesOf(doc);
  const sphereIdx = bodies.findIndex(b => b.mesh.bounds.min[0] < 0);
  const partIdx = 1 - sphereIdx;
  const sphere = bodies[sphereIdx], part = bodies[partIdx];

  const center: Vec3 = [0, 0, 25];
  const dirOut = unit([1, 0.5, 0.7]);
  const rayOrigin: Vec3 = [center[0] + dirOut[0] * 80, center[1] + dirOut[1] * 80, center[2] + dirOut[2] * 80];
  const rayDir: Vec3 = [-dirOut[0], -dirOut[1], -dirOut[2]];
  const hit = sampleMeshSurfaceHit(candidatesOf(bodies), rayOrigin, rayDir, {
    skipBodyKeys: new Set([part.key]),
  });
  assert.ok(hit, 'expected ray hit on sphere');
  assert.equal(hit.bodyIndex, sphereIdx);
  assert.ok(dot(hit.normal, dirOut) > 0.995, `sphere normal dot=${dot(hit.normal, dirOut)}`);

  const ctx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [partIdx] } };
  const values = placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), hit);
  const placed = bodiesOf(placeOnFaceCommand.build!(ctx, values)).find(b => b.key !== sphere.key)!;
  const wantBaseNormal: Vec3 = [-hit.normal[0], -hit.normal[1], -hit.normal[2]];
  const { face: baseFace, alignment } = closestNormalFace(placed, wantBaseNormal);
  assert.ok(Math.abs(alignment - 1) <= 1e-6);
  assert.ok(Math.abs(signedPlaneDistance(baseFace.centroid, hit.point, hit.normal)) <= 1e-4);
});

test('Place on Face: picked non-bottom reference face mates flush to target wall', () => {
  // Wall +X at x=30; bracket [60..80] x [0..10] x [0..10] — pick its +X side face as reference
  let doc = make('box', emptyDoc(), { w: 30, d: 40, h: 40, x: 0, y: 0, z: 0 });
  doc = make('box', doc, { w: 20, d: 10, h: 10, x: 60, y: 0, z: 0 });
  const bodies = bodiesOf(doc);
  const wallIdx = bodies.findIndex(b => b.mesh.bounds.max[0] <= 31);
  const partIdx = 1 - wallIdx;
  const part = bodies[partIdx];
  const sideFaceIndex = part.mesh.faces.findIndex(f => f.kind === 'plane' && dot(f.normal, [1, 0, 0]) > 1 - 1e-6);
  assert.ok(sideFaceIndex >= 0);

  const hit = sampleMeshSurfaceHit(candidatesOf(bodies), [120, 20, 20], [-1, 0, 0], {
    skipBodyKeys: new Set([part.key]),
  })!;
  const ctx: Ctx = { doc, bodies, selection: { faces: [{ body: partIdx, face: sideFaceIndex }], edges: [], bodies: [] } };
  const values = placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), hit);
  const placed = bodiesOf(placeOnFaceCommand.build!(ctx, values)).find(b => b.key !== bodies[wallIdx].key)!;
  // Bracket is 20 mm long along its original X; mating +X face onto +X wall flips it so it extends from x=30 to x=50
  assert.ok(Math.abs(placed.mesh.bounds.min[0] - 30) <= 1e-4);
  assert.ok(Math.abs(placed.mesh.bounds.max[0] - 50) <= 1e-4);
});

test('Place on Face: clampToFace keeps placed footprint inside wall and cylinder boundaries', () => {
  // Vertical wall [0..20] x [0..40] x [0..30] and a 12 x 10 x 8 bracket
  let doc = make('box', emptyDoc(), { w: 20, d: 40, h: 30, x: 0, y: 0, z: 0 });
  doc = make('box', doc, { w: 12, d: 10, h: 8, x: 60, y: 0, z: 0 });
  const bodies = bodiesOf(doc);
  const wallIdx = bodies.findIndex(b => b.mesh.bounds.max[0] <= 21);
  const partIdx = 1 - wallIdx;
  const part = bodies[partIdx];

  // Aim near top-right corner of +X wall: (20, 39, 29)
  const hit = sampleMeshSurfaceHit(candidatesOf(bodies), [80, 39, 29], [-1, 0, 0], {
    skipBodyKeys: new Set([part.key]),
  })!;
  const ctx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [partIdx] } };
  const clampedValues = { ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), hit), clampToFace: 'yes' };
  const placed = bodiesOf(placeOnFaceCommand.build!(ctx, clampedValues)).find(b => b.key !== bodies[wallIdx].key)!;
  // Entire bracket footprint must stay inside y in [0, 40] and z in [0, 30]
  assert.ok(placed.mesh.bounds.min[1] >= -1e-3 && placed.mesh.bounds.max[1] <= 40 + 1e-3,
    `expected clamped Y inside [0,40], got [${placed.mesh.bounds.min[1]}, ${placed.mesh.bounds.max[1]}]`);
  assert.ok(placed.mesh.bounds.min[2] >= -1e-3 && placed.mesh.bounds.max[2] <= 30 + 1e-3,
    `expected clamped Z inside [0,30], got [${placed.mesh.bounds.min[2]}, ${placed.mesh.bounds.max[2]}]`);

  // Cylinder axial clamping: cylinder z in [0, 50], aim near top rim z = 49
  let cylDoc = make('cylinder', emptyDoc(), { r: 20, h: 50, x: 0, y: 0, z: 0 });
  cylDoc = make('box', cylDoc, { w: 10, d: 8, h: 6, x: 60, y: 0, z: 0 });
  const cylBodies = bodiesOf(cylDoc);
  const cIdx = cylBodies.findIndex(b => b.mesh.bounds.min[0] < 0);
  const bIdx = 1 - cIdx;
  const cHit = sampleMeshSurfaceHit(candidatesOf(cylBodies), [60, 0, 49], [-1, 0, 0], {
    skipBodyKeys: new Set([cylBodies[bIdx].key]),
  })!;
  const cylCtx: Ctx = { doc: cylDoc, bodies: cylBodies, selection: { faces: [], edges: [], bodies: [bIdx] } };
  const cPlaced = bodiesOf(placeOnFaceCommand.build!(cylCtx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(cylCtx), cHit),
    clampToFace: 'yes',
  })).find(b => b.key !== cylBodies[cIdx].key)!;
  assert.ok(cPlaced.mesh.bounds.max[2] <= 50 + 1e-3,
    `expected clamped cylinder Z <= 50, got ${cPlaced.mesh.bounds.max[2]}`);
  assert.ok(cPlaced.mesh.bounds.min[2] >= -1e-3);
});

test('Place on Face: deterministic history commit, suppress, editFields, assembly instance, and .bcad roundtrip', () => {
  // 1) Part history roundtrip & suppress & editFields
  let doc = make('box', emptyDoc(), { w: 40, d: 40, h: 10, x: -20, y: -20, z: -10 });
  doc = withNode(doc, { kind: 'rotate', parent: { node: doc.nodes.length - 1, side: 'solid' }, axis: 'y', angle: 45, pivot: [0, 0, 0] });
  doc = make('box', doc, { w: 10, d: 10, h: 12, x: 60, y: 0, z: 0 });
  const bodies = bodiesOf(doc);
  const rampIdx = bodies.findIndex(b => b.mesh.bounds.min[0] < 10);
  const partIdx = 1 - rampIdx;
  const nSlope = unit([1, 0, 1]);
  const hit = sampleMeshSurfaceHit(candidatesOf(bodies), [nSlope[0] * 60, 0, nSlope[2] * 60], [-nSlope[0], 0, -nSlope[2]], {
    skipBodyKeys: new Set([bodies[partIdx].key]),
  })!;
  const ctx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [partIdx] } };
  const committed = placeOnFaceCommand.build!(ctx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), hit),
    gap: 2,
    spinDeg: 90,
  });

  const lastIdx = committed.nodes.length - 1;
  const node = committed.nodes[lastIdx];
  assert.equal(node.kind, PLACE_ON_FACE);
  assert.deepEqual(usesOf(node), [node.parent.node]);
  assert.match(featureLabel(node, lastIdx, committed.nodes), /Place on face/);

  // Kernel lowering produces deterministic rotate + translate ending with feature ID
  const nativeFeatures = toPartDocument(committed).features;
  assert.equal(nativeFeatures.at(-1)?.kind, 'translate');

  // .bcad JSON save/open roundtrip preserves exact geometry
  const saved = JSON.stringify(committed);
  const opened = readStudioDoc(saved);
  assert.ok('doc' in opened, 'error' in opened ? opened.error : '');
  const beforeBodies = bodiesOf(committed);
  const afterBodies = bodiesOf(opened.doc);
  assert.equal(afterBodies.length, beforeBodies.length);
  for (let i = 0; i < beforeBodies.length; i++) {
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(beforeBodies[i].mesh.bounds.min[k] - afterBodies[i].mesh.bounds.min[k]) <= 1e-4);
      assert.ok(Math.abs(beforeBodies[i].mesh.bounds.max[k] - afterBodies[i].mesh.bounds.max[k]) <= 1e-4);
    }
  }

  // History editFields can edit gap, spinDeg, flip
  const fields = editFields(committed.nodes, lastIdx, committed.parameters);
  assert.deepEqual(fields.map(f => f.key), ['gap', 'spinDeg', 'flip']);
  const gapField = fields[0];
  assert.equal(gapField.kind, 'number');
  const editedNodes = gapField.set(committed.nodes, -1.5);
  const editedPart = bodiesOf({ ...committed, nodes: editedNodes }).find(b => b.key !== bodies[rampIdx].key)!;
  const { face: editedBase } = closestNormalFace(editedPart, [-nSlope[0], 0, -nSlope[2]]);
  assert.ok(Math.abs(signedPlaneDistance(editedBase.centroid, hit.point, nSlope) - (-1.5)) <= 1e-4);

  // Suppressing the place-on-face node restores the original unmoved body
  const suppressedDoc: StudioDoc = {
    ...committed,
    nodes: committed.nodes.map((entry, idx) => idx === lastIdx ? { ...entry, suppressed: true } : entry),
  };
  const suppressedPart = bodiesOf(suppressedDoc).find(b => b.key !== bodies[rampIdx].key)!;
  assert.ok(Math.abs(suppressedPart.mesh.bounds.min[0] - 60) <= 1e-4);

  // Invalid saved place-on-face node is refused cleanly
  const badSaved = JSON.stringify({
    ...committed,
    nodes: committed.nodes.map((entry, idx) => idx === lastIdx ? { ...entry, targetNormal: [0, 0, 0] } : entry),
  });
  const badRead = readStudioDoc(badSaved);
  assert.ok('error' in badRead && /targetNormal/i.test(badRead.error));

  // 2) Assembly instance placement & .bcad roundtrip
  const bracketDoc = make('box', emptyDoc(), { w: 10, d: 8, h: 14, x: 0, y: 0, z: 0 });
  const inst: PartInstance = {
    id: 'inst_bracket',
    name: 'Bracket',
    doc: bracketDoc,
    position: [80, 0, 0],
    rotation: [0, 0, 0],
  };
  const wallDoc = make('box', emptyDoc(), { w: 30, d: 50, h: 40, x: 0, y: 0, z: 0 });
  const asmDoc: StudioDoc = { ...wallDoc, instances: [inst] };
  const wallBodies = bodiesOf(wallDoc);
  const instBodies = bodiesOf(placedDoc(inst, asmDoc));
  const wallHit = sampleMeshSurfaceHit(candidatesOf(wallBodies), [80, 25, 20], [-1, 0, 0])!;
  const asmCtx: Ctx = {
    doc: asmDoc,
    bodies: wallBodies,
    selection: { faces: [], edges: [], bodies: [] },
    selectedInstance: { id: inst.id, name: inst.name, bodies: instBodies },
  };
  assert.ok(placeOnFaceCommand.available(asmCtx).ok);
  const placedAsmDoc = placeOnFaceCommand.build!(asmCtx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(asmCtx), wallHit),
    gap: 1.5,
    spinDeg: 90,
  });
  const reopenedAsm = readStudioDoc(JSON.stringify(placedAsmDoc));
  assert.ok('doc' in reopenedAsm);
  const placedInst = reopenedAsm.doc.instances![0];
  const evaluatedInst = bodiesOf(placedDoc(placedInst, reopenedAsm.doc))[0];
  assert.ok(Math.abs(evaluatedInst.mesh.bounds.min[0] - 31.5) <= 1e-4, `expected minX=31.5, got ${evaluatedInst.mesh.bounds.min[0]}`);
  assert.ok(Math.abs(evaluatedInst.mesh.bounds.max[0] - 45.5) <= 1e-4);
  const { alignment: instAlign } = closestNormalFace(evaluatedInst, [-1, 0, 0]);
  assert.ok(Math.abs(instAlign - 1) <= 1e-6);

  // Sanity check exact rotation frame orthogonality
  const rot = placeOnFaceRotation([0, 0, -1], nSlope, 45, false);
  const frame = computePlaceOnFaceFrame({
    sourceOrigin: [0, 0, 0],
    sourceNormal: [0, 0, -1],
    targetPoint: [10, 0, 10],
    targetNormal: nSlope,
    gap: 0,
    spinDeg: 45,
  });
  assert.ok(Math.abs(dot(rot.effectiveNormal, nSlope) - 1) <= 1e-12);
  assert.ok(Math.abs(dot(frame.targetTangent, frame.effectiveNormal)) <= 1e-12);
});

function assertFootprintSupportedAtZ(plate: BodyResult, placed: BodyResult, zExpected: number, inset = 1e-4) {
  const minX = placed.mesh.bounds.min[0] + inset;
  const maxX = placed.mesh.bounds.max[0] - inset;
  const minY = placed.mesh.bounds.min[1] + inset;
  const maxY = placed.mesh.bounds.max[1] - inset;
  const plateCandidates = candidatesOf([plate]);
  for (let ix = 0; ix <= 6; ix++) {
    const x = minX + ((maxX - minX) * ix) / 6;
    for (let iy = 0; iy <= 6; iy++) {
      const y = minY + ((maxY - minY) * iy) / 6;
      const hit = sampleMeshSurfaceHit(plateCandidates, [x, y, zExpected + 20], [0, 0, -1]);
      assert.ok(hit && Math.abs(hit.point[2] - zExpected) <= 1e-4,
        `expected footprint sample (${x.toFixed(4)}, ${y.toFixed(4)}) to be supported on plate at Z=${zExpected}, got ${hit?.point}`);
    }
  }
}

function makePlateWithThroughHole(w: number, d: number, h: number, hx: number, hy: number, r: number): StudioDoc {
  let doc = make('box', emptyDoc(), { w, d, h, x: 0, y: 0, z: 0 });
  const plateNode = doc.nodes.length - 1;
  const skIdx = doc.nodes.length;
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [hx, hy], radius: r });
  const cylIdx = doc.nodes.length;
  doc = withNode(doc, { kind: 'extrude', sketch: skIdx, height: h + 4, from: -2 });
  return withNode(doc, {
    kind: 'difference',
    parent: { node: plateNode, side: 'solid' },
    tool: { node: cylIdx, side: 'solid' },
  });
}

test('Place on Face (#1230): holed plate Inside face keeps full footprint over trimmed material, preserves outer-edge and Off controls, and survives .bcad roundtrip', async () => {
  // 40x40x5 plate from (0,0,0) with through-hole of radius 8 at (20,20) + 8x8x4 mounting block at (70,0,0)
  let doc = makePlateWithThroughHole(40, 40, 5, 20, 20, 8);
  doc = make('box', doc, { w: 8, d: 8, h: 4, x: 70, y: 0, z: 0 });
  const bodies = bodiesOf(doc);
  const plateIdx = bodies.findIndex(b => b.mesh.bounds.max[0] <= 41);
  const blockIdx = 1 - plateIdx;
  const plate = bodies[plateIdx];
  const block = bodies[blockIdx];
  const ctx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [blockIdx] } };

  const sampleTopAt = (x: number, y: number) => {
    const hit = sampleMeshSurfaceHit(candidatesOf(bodies), [x, y, 25], [0, 0, -1], {
      skipBodyKeys: new Set([block.key]),
    });
    assert.ok(hit, `expected ray hit on top face at (${x}, ${y})`);
    assert.equal(hit.bodyIndex, plateIdx);
    return hit;
  };

  // 1) Off mode at (29, 20) allows overhang over the hole (x in [25..33], (26, 20) unsupported)
  const hit29 = sampleTopAt(29, 20);
  const offDoc = placeOnFaceCommand.build!(ctx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), hit29),
    clampToFace: 'no',
  });
  const offBlock = bodiesOf(offDoc).find(b => b.key !== plate.key)!;
  assert.ok(Math.abs(offBlock.mesh.bounds.min[0] - 25) <= 1e-4);
  assert.ok(Math.abs(offBlock.mesh.bounds.max[0] - 33) <= 1e-4);
  assert.equal(sampleMeshSurfaceHit(candidatesOf([plate]), [26, 20, 25], [0, 0, -1]), null);

  // 2) Inside face at (29, 20) clamps center out to (32, 20, 5) (tangent at x=28) so full footprint is supported
  const clampedDoc = placeOnFaceCommand.build!(ctx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), hit29),
    clampToFace: 'yes',
  });
  const clampedNode = clampedDoc.nodes.at(-1)!;
  assert.equal(clampedNode.kind, PLACE_ON_FACE);
  assert.ok(Math.abs(clampedNode.targetPoint[0] - 32) <= 1e-4, `expected clamped X=32, got ${clampedNode.targetPoint[0]}`);
  assert.ok(Math.abs(clampedNode.targetPoint[1] - 20) <= 1e-4, `expected clamped Y=20, got ${clampedNode.targetPoint[1]}`);
  assert.ok(Math.abs(clampedNode.targetPoint[2] - 5) <= 1e-4);

  const clampedBlock = bodiesOf(clampedDoc).find(b => b.key !== plate.key)!;
  assert.ok(Math.abs(clampedBlock.mesh.bounds.min[0] - 28) <= 1e-4);
  assert.ok(Math.abs(clampedBlock.mesh.bounds.max[0] - 36) <= 1e-4);
  assert.ok(Math.abs(clampedBlock.mesh.bounds.min[1] - 16) <= 1e-4);
  assert.ok(Math.abs(clampedBlock.mesh.bounds.max[1] - 24) <= 1e-4);
  assert.ok(Math.abs(clampedBlock.mesh.bounds.min[2] - 5) <= 1e-4);
  assertFootprintSupportedAtZ(plate, clampedBlock, 5);

  // 3) Native .bcad encode -> read -> rebuild preserves the clamped supported placement
  const encoded = encodeStudioFile(clampedDoc);
  const reopened = await readStudioFile(encoded);
  assert.ok('doc' in reopened, 'error' in reopened ? reopened.error : '');
  const rebuiltBodies = bodiesOf(reopened.doc);
  const rebuiltPlate = rebuiltBodies.find(b => b.key === plate.key)!;
  const rebuiltBlock = rebuiltBodies.find(b => b.key !== plate.key)!;
  assert.ok(Math.abs(rebuiltBlock.mesh.bounds.min[0] - 28) <= 1e-4);
  assert.ok(Math.abs(rebuiltBlock.mesh.bounds.max[0] - 36) <= 1e-4);
  assertFootprintSupportedAtZ(rebuiltPlate, rebuiltBlock, 5);

  // 4) Controls: outer-edge clamp at (38,20) -> (36,20,5); tangent (32,20) & clear (33,20) stay; tiny intrusion (31.95,20) clamps to (32,20,5)
  const outerBlock = bodiesOf(placeOnFaceCommand.build!(ctx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), sampleTopAt(38, 20)),
    clampToFace: 'yes',
  })).find(b => b.key !== plate.key)!;
  assert.ok(Math.abs(outerBlock.mesh.bounds.min[0] - 32) <= 1e-4);
  assert.ok(Math.abs(outerBlock.mesh.bounds.max[0] - 40) <= 1e-4);
  assertFootprintSupportedAtZ(plate, outerBlock, 5);

  const tangentBlock = bodiesOf(placeOnFaceCommand.build!(ctx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), sampleTopAt(32, 20)),
    clampToFace: 'yes',
  })).find(b => b.key !== plate.key)!;
  assert.ok(Math.abs(tangentBlock.mesh.bounds.min[0] - 28) <= 1e-4);
  assert.ok(Math.abs(tangentBlock.mesh.bounds.max[0] - 36) <= 1e-4);

  const clearBlock = bodiesOf(placeOnFaceCommand.build!(ctx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), sampleTopAt(33, 20)),
    clampToFace: 'yes',
  })).find(b => b.key !== plate.key)!;
  assert.ok(Math.abs(clearBlock.mesh.bounds.min[0] - 29) <= 1e-4);
  assert.ok(Math.abs(clearBlock.mesh.bounds.max[0] - 37) <= 1e-4);

  const intrudeDoc = placeOnFaceCommand.build!(ctx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), sampleTopAt(31.95, 20)),
    clampToFace: 'yes',
  });
  const intrudeNode = intrudeDoc.nodes.at(-1)!;
  assert.equal(intrudeNode.kind, PLACE_ON_FACE);
  assert.ok(Math.abs(intrudeNode.targetPoint[0] - 32) <= 1e-4);

  // 5) Rotated 45° spin near the circular hole also keeps the footprint outside the hole
  const spunDoc = placeOnFaceCommand.build!(ctx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(ctx), hit29),
    spinDeg: 45,
    clampToFace: 'yes',
  });
  const spunNode = spunDoc.nodes.at(-1)!;
  assert.equal(spunNode.kind, PLACE_ON_FACE);
  const spunDistFromHole = Math.hypot(spunNode.targetPoint[0] - 20, spunNode.targetPoint[1] - 20);
  // Half-width=4 along spun axes: min center distance to hole center is at least R + 4 = 12 along any axis
  assert.ok(spunDistFromHole >= 12 - 1e-4, `expected spun center >= 12 mm from hole center, got ${spunDistFromHole}`);
});

test('Place on Face (#1230): footprint edge crossing a void with all corners on material (small hole and open concave notches)', () => {
  // 1) Small hole (R=2 at (25,20)): click at (28.5,20) puts all 4 corners of 8x8 block [24.5..32.5]x[16..24]
  //    AND center (28.5,20) on solid material, yet left edge x=24.5 crosses the hole void [23..27].
  let holeDoc = makePlateWithThroughHole(40, 40, 5, 25, 20, 2);
  holeDoc = make('box', holeDoc, { w: 8, d: 8, h: 4, x: 70, y: 0, z: 0 });
  const holeBodies = bodiesOf(holeDoc);
  const hPlateIdx = holeBodies.findIndex(b => b.mesh.bounds.max[0] <= 41);
  const hBlockIdx = 1 - hPlateIdx;
  const hPlate = holeBodies[hPlateIdx], hBlock = holeBodies[hBlockIdx];
  const hCtx: Ctx = { doc: holeDoc, bodies: holeBodies, selection: { faces: [], edges: [], bodies: [hBlockIdx] } };

  const edgeCrossHit = sampleMeshSurfaceHit(candidatesOf(holeBodies), [28.5, 20, 25], [0, 0, -1], {
    skipBodyKeys: new Set([hBlock.key]),
  })!;
  const edgeCrossPlaced = bodiesOf(placeOnFaceCommand.build!(hCtx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(hCtx), edgeCrossHit),
    clampToFace: 'yes',
  })).find(b => b.key !== hPlate.key)!;
  assert.ok(edgeCrossPlaced.mesh.bounds.min[0] >= 27 - 1e-4, `expected clamped minX >= 27, got ${edgeCrossPlaced.mesh.bounds.min[0]}`);
  assertFootprintSupportedAtZ(hPlate, edgeCrossPlaced, 5);

  // Small hole strictly inside footprint interior: R=1.5 hole at (22,20), click at (24,20) -> center (24,20),
  // all 4 corners, and all 4 edges [20..28]x[16..24] lie on solid material, yet hole [20.5..23.5] sits inside!
  let encDoc = makePlateWithThroughHole(40, 40, 5, 22, 20, 1.5);
  encDoc = make('box', encDoc, { w: 8, d: 8, h: 4, x: 70, y: 0, z: 0 });
  const encBodies = bodiesOf(encDoc);
  const ePlateIdx = encBodies.findIndex(b => b.mesh.bounds.max[0] <= 41);
  const eBlockIdx = 1 - ePlateIdx;
  const ePlate = encBodies[ePlateIdx], eBlock = encBodies[eBlockIdx];
  const eCtx: Ctx = { doc: encDoc, bodies: encBodies, selection: { faces: [], edges: [], bodies: [eBlockIdx] } };
  const enclosedHit = sampleMeshSurfaceHit(candidatesOf(encBodies), [24, 20, 25], [0, 0, -1], {
    skipBodyKeys: new Set([eBlock.key]),
  })!;
  const enclosedPlaced = bodiesOf(placeOnFaceCommand.build!(eCtx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(eCtx), enclosedHit),
    clampToFace: 'yes',
  })).find(b => b.key !== ePlate.key)!;
  assert.ok(enclosedPlaced.mesh.bounds.min[0] >= 23.5 - 1e-4, `expected enclosed hole pushed out to >= 23.5, got ${enclosedPlaced.mesh.bounds.min[0]}`);
  assertFootprintSupportedAtZ(ePlate, enclosedPlaced, 5);

  // 2) Open rectangular concave notch [18..22] x [0..16] cut from bottom of 40x40x5 plate + 10x8x4 block.
  //    Click at (20, 19) -> footprint [15..25] x [15..23]: all 4 corners and center lie on solid plate,
  //    but the bottom edge y=15 crosses the open notch [18..22] x [0..16].
  let notchDoc = make('box', emptyDoc(), { w: 40, d: 40, h: 5, x: 0, y: 0, z: 0 });
  const plate0 = notchDoc.nodes.length - 1;
  const notchSk = notchDoc.nodes.length;
  notchDoc = withNode(notchDoc, { kind: 'sketch', profile: 'rectangle', min: [18, -2], max: [22, 16] });
  const notchTool = notchDoc.nodes.length;
  notchDoc = withNode(notchDoc, { kind: 'extrude', sketch: notchSk, height: 9, from: -2 });
  notchDoc = withNode(notchDoc, {
    kind: 'difference',
    parent: { node: plate0, side: 'solid' },
    tool: { node: notchTool, side: 'solid' },
  });
  notchDoc = make('box', notchDoc, { w: 10, d: 8, h: 4, x: 70, y: 0, z: 0 });
  const nBodies = bodiesOf(notchDoc);
  const nPlateIdx = nBodies.findIndex(b => b.mesh.bounds.max[0] <= 41);
  const nBlockIdx = 1 - nPlateIdx;
  const nPlate = nBodies[nPlateIdx], nBlock = nBodies[nBlockIdx];
  const nCtx: Ctx = { doc: notchDoc, bodies: nBodies, selection: { faces: [], edges: [], bodies: [nBlockIdx] } };

  const notchHit = sampleMeshSurfaceHit(candidatesOf(nBodies), [20, 19, 25], [0, 0, -1], {
    skipBodyKeys: new Set([nBlock.key]),
  })!;
  // Clamp Off allows overhanging the notch
  const notchOffBlock = bodiesOf(placeOnFaceCommand.build!(nCtx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(nCtx), notchHit),
    clampToFace: 'no',
  })).find(b => b.key !== nPlate.key)!;
  assert.ok(Math.abs(notchOffBlock.mesh.bounds.min[1] - 15) <= 1e-4);
  assert.equal(sampleMeshSurfaceHit(candidatesOf([nPlate]), [20, 15.5, 25], [0, 0, -1]), null);

  // Clamp On moves block to tangent at Y=16 (center (20,20), bounds [15..25]x[16..24])
  const notchClampedBlock = bodiesOf(placeOnFaceCommand.build!(nCtx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(nCtx), notchHit),
    clampToFace: 'yes',
  })).find(b => b.key !== nPlate.key)!;
  assert.ok(Math.abs(notchClampedBlock.mesh.bounds.min[1] - 16) <= 1e-4, `expected clamped minY=16, got ${notchClampedBlock.mesh.bounds.min[1]}`);
  assert.ok(Math.abs(notchClampedBlock.mesh.bounds.max[1] - 24) <= 1e-4);
  assertFootprintSupportedAtZ(nPlate, notchClampedBlock, 5);

  // 3) Open angled V-notch (14,-1)-(20,14)-(26,-1) cut from bottom of 40x40x5 plate + 8x8x4 block
  let vDoc = make('box', emptyDoc(), { w: 40, d: 40, h: 5, x: 0, y: 0, z: 0 });
  const vPlate0 = vDoc.nodes.length - 1;
  const vSk = vDoc.nodes.length;
  vDoc = withNode(vDoc, { kind: 'sketch', profile: 'polygon', points: [[14, -1], [26, -1], [20, 14]] });
  const vTool = vDoc.nodes.length;
  vDoc = withNode(vDoc, { kind: 'extrude', sketch: vSk, height: 9, from: -2 });
  vDoc = withNode(vDoc, {
    kind: 'difference',
    parent: { node: vPlate0, side: 'solid' },
    tool: { node: vTool, side: 'solid' },
  });
  vDoc = make('box', vDoc, { w: 8, d: 8, h: 4, x: 70, y: 0, z: 0 });
  const vBodies = bodiesOf(vDoc);
  const vpIdx = vBodies.findIndex(b => b.mesh.bounds.max[0] <= 41);
  const vbIdx = 1 - vpIdx;
  const vPlate = vBodies[vpIdx], vBlock = vBodies[vbIdx];
  const vCtx: Ctx = { doc: vDoc, bodies: vBodies, selection: { faces: [], edges: [], bodies: [vbIdx] } };
  const vHit = sampleMeshSurfaceHit(candidatesOf(vBodies), [20, 16, 25], [0, 0, -1], {
    skipBodyKeys: new Set([vBlock.key]),
  })!;
  const vPlaced = bodiesOf(placeOnFaceCommand.build!(vCtx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(vCtx), vHit),
    clampToFace: 'yes',
  })).find(b => b.key !== vPlate.key)!;
  assert.ok(vPlaced.mesh.bounds.min[1] >= 14 - 1e-4, `expected V-notch clamped minY >= 14, got ${vPlaced.mesh.bounds.min[1]}`);
  assertFootprintSupportedAtZ(vPlate, vPlaced, 5);
});

test('Place on Face (#1230): Inside face explicitly refuses when no footprint fits on holed, undersized, or cylindrical face', () => {
  // 1) 40x40x5 plate with large R=17 centered hole leaves max corner diagonal square < 8 mm; 8x8x4 block cannot fit anywhere
  let bigHoleDoc = makePlateWithThroughHole(40, 40, 5, 20, 20, 17);
  bigHoleDoc = make('box', bigHoleDoc, { w: 8, d: 8, h: 4, x: 70, y: 0, z: 0 });
  const bhBodies = bodiesOf(bigHoleDoc);
  const bhPlateIdx = bhBodies.findIndex(b => b.mesh.bounds.max[0] <= 41);
  const bhBlockIdx = 1 - bhPlateIdx;
  const bhCtx: Ctx = { doc: bigHoleDoc, bodies: bhBodies, selection: { faces: [], edges: [], bodies: [bhBlockIdx] } };
  const bhHit = sampleMeshSurfaceHit(candidatesOf(bhBodies), [2, 2, 25], [0, 0, -1], {
    skipBodyKeys: new Set([bhBodies[bhBlockIdx].key]),
  })!;
  // Off mode still permits overhang
  assert.doesNotThrow(() => placeOnFaceCommand.build!(bhCtx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(bhCtx), bhHit),
    clampToFace: 'no',
  }));
  // Inside face explicitly refuses
  assert.throws(
    () => placeOnFaceCommand.build!(bhCtx, {
      ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(bhCtx), bhHit),
      clampToFace: 'yes',
    }),
    err => isRefusal(err, 'VALUE') && /does not fit inside the target face/i.test(err.message),
  );

  // 2) Exact 8x8 plate accepts 8x8 block, whereas 7.98x8 plate refuses
  let exactDoc = make('box', emptyDoc(), { w: 8, d: 8, h: 5, x: 0, y: 0, z: 0 });
  exactDoc = make('box', exactDoc, { w: 8, d: 8, h: 4, x: 40, y: 0, z: 0 });
  const exBodies = bodiesOf(exactDoc);
  const exPlateIdx = exBodies.findIndex(b => b.mesh.bounds.max[0] <= 10);
  const exBlockIdx = 1 - exPlateIdx;
  const exCtx: Ctx = { doc: exactDoc, bodies: exBodies, selection: { faces: [], edges: [], bodies: [exBlockIdx] } };
  const exHit = sampleMeshSurfaceHit(candidatesOf(exBodies), [1, 1, 20], [0, 0, -1], {
    skipBodyKeys: new Set([exBodies[exBlockIdx].key]),
  })!;
  const exPlaced = bodiesOf(placeOnFaceCommand.build!(exCtx, {
    ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(exCtx), exHit),
    clampToFace: 'yes',
  })).find(b => b.key !== exBodies[exPlateIdx].key)!;
  assert.ok(Math.abs(exPlaced.mesh.bounds.min[0] - 0) <= 1e-4);
  assert.ok(Math.abs(exPlaced.mesh.bounds.max[0] - 8) <= 1e-4);

  let narrowDoc = make('box', emptyDoc(), { w: 7.98, d: 8, h: 5, x: 0, y: 0, z: 0 });
  narrowDoc = make('box', narrowDoc, { w: 8, d: 8, h: 4, x: 40, y: 0, z: 0 });
  const nwBodies = bodiesOf(narrowDoc);
  const nwPlateIdx = nwBodies.findIndex(b => b.mesh.bounds.max[0] <= 10);
  const nwBlockIdx = 1 - nwPlateIdx;
  const nwCtx: Ctx = { doc: narrowDoc, bodies: nwBodies, selection: { faces: [], edges: [], bodies: [nwBlockIdx] } };
  const nwHit = sampleMeshSurfaceHit(candidatesOf(nwBodies), [1, 1, 20], [0, 0, -1], {
    skipBodyKeys: new Set([nwBodies[nwBlockIdx].key]),
  })!;
  assert.throws(
    () => placeOnFaceCommand.build!(nwCtx, {
      ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(nwCtx), nwHit),
      clampToFace: 'yes',
    }),
    err => isRefusal(err, 'VALUE') && /does not fit inside the target face/i.test(err.message),
  );

  // 3) Cylinder axial height too small refuses under Inside face (w=14 maps along cylinder axis > h=10)
  let shortCylDoc = make('cylinder', emptyDoc(), { r: 20, h: 10, x: 0, y: 0, z: 0 });
  shortCylDoc = make('box', shortCylDoc, { w: 14, d: 8, h: 6, x: 60, y: 0, z: 0 });
  const scBodies = bodiesOf(shortCylDoc);
  const scCylIdx = scBodies.findIndex(b => b.mesh.bounds.min[0] < 0);
  const scBoxIdx = 1 - scCylIdx;
  const scCtx: Ctx = { doc: shortCylDoc, bodies: scBodies, selection: { faces: [], edges: [], bodies: [scBoxIdx] } };
  const scHit = sampleMeshSurfaceHit(candidatesOf(scBodies), [40, 0, 5], [-1, 0, 0], {
    skipBodyKeys: new Set([scBodies[scBoxIdx].key]),
  })!;
  assert.throws(
    () => placeOnFaceCommand.build!(scCtx, {
      ...placeOnFaceValuesFromHit(placeOnFaceCommand.defaults!(scCtx), scHit),
      clampToFace: 'yes',
    }),
    err => isRefusal(err, 'VALUE') && /does not fit inside the target face/i.test(err.message),
  );
});
