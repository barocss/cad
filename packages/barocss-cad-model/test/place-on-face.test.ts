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
