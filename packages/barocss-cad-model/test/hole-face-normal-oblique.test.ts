import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { evaluateDoc, partBreps, type BodyResult } from '../src/engine/evaluate';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { encodeStudioFile, decodeStudioFile } from '../src/engine/container';
import { readStudioDoc } from '../src/engine/migrate';
import { createCommandStack, pushSnapshot, redo, undo } from '../src/history/commandStack';

function evalOk(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.detail}`);
  return res.bodies;
}

function assertStrictValidAndVolume(doc: StudioDoc, expectedVolume: number, tol = 1e-3): void {
  const bodies = evalOk(doc);
  const body = bodies.at(-1)!;
  assert.ok(body && body.volume !== null);
  assert.ok(
    Math.abs(body.volume - expectedVolume) <= tol,
    `volume ${body.volume} vs expected ${expectedVolume}`,
  );
  const breps = partBreps(doc);
  assert.ok(breps.length >= 1);
  for (const b of breps) {
    const rep = checkBrep(b.brep, { strict: true });
    assert.equal(rep.valid, true, `strict checkBrep failed (${b.key}): ${rep.issues.join('; ')}`);
  }
}

test('Issue #1168 minimal reproduction: 35° oblique extrusion with hole on n1.top (through, blind, counterbore, countersink)', () => {
  const rad35 = (35 * Math.PI) / 180;
  const obliquePlane = {
    origin: [0, 0, 0] as [number, number, number],
    normal: [0, -Math.sin(rad35), Math.cos(rad35)] as [number, number, number],
    xAxis: [1, 0, 0] as [number, number, number],
  };

  let base = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30], plane: obliquePlane });
  base = withNode(base, { kind: 'extrude', sketch: 0, height: 15 });
  const baseVol = 50 * 30 * 15;

  // Through hole (exact Issue #1168 repro)
  const throughDoc = withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [25, 15], radius: 4, face: 'n1.top' });
  assertStrictValidAndVolume(throughDoc, baseVol - Math.PI * 16 * 15);

  // Blind hole
  const blindDoc = withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [25, 15], radius: 4, depth: 8, face: 'n1.top' });
  assertStrictValidAndVolume(blindDoc, baseVol - Math.PI * 16 * 8);

  // Counterbore (through pilot + blind counterbore on n1.top)
  let cbDoc = withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [25, 15], radius: 3, face: 'n1.top' });
  cbDoc = withNode(cbDoc, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [25, 15], radius: 6, depth: 5, face: 'n1.top' });
  assertStrictValidAndVolume(cbDoc, baseVol - (Math.PI * 9 * 10 + Math.PI * 36 * 5));

  // Countersink (blind)
  const r = 3, R = 6, t = R - r;
  const cskCone = (Math.PI / 3) * t * (R * R + R * r + r * r);
  const cskDoc = withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [25, 15], radius: r, depth: 10, countersink: 2 * R, face: 'n1.top' });
  assertStrictValidAndVolume(cskDoc, baseVol - (Math.PI * r * r * (10 - t) + cskCone));
});

test('XZ, YZ, and 45° split face holes survive Undo/Redo and Save/fresh Open round-trip', async () => {
  // XZ plane extrusion + hole without axis
  const xzPlane = { origin: [0, 0, 0] as [number, number, number], normal: [0, -1, 0] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
  let xzBase = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30], plane: xzPlane });
  xzBase = withNode(xzBase, { kind: 'extrude', sketch: 0, height: 15 });
  const xzHole = withNode(xzBase, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [25, 15], radius: 4, depth: 7, face: 'n1.top' });
  assertStrictValidAndVolume(xzHole, 50 * 30 * 15 - Math.PI * 16 * 7);

  // YZ plane extrusion + hole without axis
  const yzPlane = { origin: [0, 0, 0] as [number, number, number], normal: [1, 0, 0] as [number, number, number], xAxis: [0, 1, 0] as [number, number, number] };
  let yzBase = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30], plane: yzPlane });
  yzBase = withNode(yzBase, { kind: 'extrude', sketch: 0, height: 15 });
  const yzHole = withNode(yzBase, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [25, 15], radius: 4, face: 'n1.top' });
  assertStrictValidAndVolume(yzHole, 50 * 30 * 15 - Math.PI * 16 * 15);

  // 45° split wedge + counterbored oblique hole + Undo/Redo + Save/fresh Open
  let splitBase = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] });
  splitBase = withNode(splitBase, { kind: 'extrude', sketch: 0, height: 40 });
  splitBase = withNode(splitBase, { kind: 'split', parent: { node: 1, side: 'solid' }, axis: 'z', normal: [1, 0, 1], at: 40 });
  const baseSplitVol = evalOk(splitBase)[0].volume!;

  const splitPilot = withNode(splitBase, { kind: 'hole', parent: { node: 2, side: 'negative' }, center: [20, 0], radius: 3, depth: 12, face: 'n2.cut.top' });
  const splitCb = withNode(splitPilot, { kind: 'hole', parent: { node: 3, side: 'solid' }, center: [20, 0], radius: 6, depth: 4, face: 'n2.cut.top' });
  const expectedCbVol = baseSplitVol - (Math.PI * 9 * 8 + Math.PI * 36 * 4);
  assertStrictValidAndVolume(splitCb, expectedCbVol);

  // Undo / Redo via CommandStack
  let stack = createCommandStack<StudioDoc>(splitBase);
  stack = pushSnapshot(stack, splitPilot, 'Add oblique pilot hole');
  stack = pushSnapshot(stack, splitCb, 'Add oblique counterbore');
  assertStrictValidAndVolume(stack.present, expectedCbVol);

  const afterUndo1 = undo(stack);
  assertStrictValidAndVolume(afterUndo1.present, baseSplitVol - Math.PI * 9 * 12);

  const afterUndo2 = undo(afterUndo1);
  assertStrictValidAndVolume(afterUndo2.present, baseSplitVol);

  const afterRedo1 = redo(afterUndo2);
  assertStrictValidAndVolume(afterRedo1.present, baseSplitVol - Math.PI * 9 * 12);

  const afterRedo2 = redo(afterRedo1);
  assertStrictValidAndVolume(afterRedo2.present, expectedCbVol);

  // Save & fresh Open round-trip
  const encoded = encodeStudioFile(afterRedo2.present);
  const { text } = await decodeStudioFile(encoded);
  const loaded = readStudioDoc(text);
  assert.ok('doc' in loaded, 'doc' in loaded ? '' : loaded.error);
  assert.deepEqual(loaded.doc.nodes, splitCb.nodes);
  assertStrictValidAndVolume(loaded.doc, expectedCbVol);
});

test('non-planar face and conflicting explicit axis remain refused in evaluateDoc', () => {
  // Curved face refusal
  let cyl = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 });
  cyl = withNode(cyl, { kind: 'extrude', sketch: 0, height: 20 });
  const badCurved = withNode(cyl, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [0, 10], radius: 2, face: 'n1.side0' });
  const resCurved = evaluateDoc(badCurved, 1);
  assert.equal(resCurved.ok, false);
  if (!resCurved.ok) assert.match(resCurved.error.detail, /not a flat face/);

  // Explicit axis conflicting with 35° oblique face
  const rad35 = (35 * Math.PI) / 180;
  const obliquePlane = {
    origin: [0, 0, 0] as [number, number, number],
    normal: [0, -Math.sin(rad35), Math.cos(rad35)] as [number, number, number],
    xAxis: [1, 0, 0] as [number, number, number],
  };
  let ob = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30], plane: obliquePlane });
  ob = withNode(ob, { kind: 'extrude', sketch: 0, height: 15 });
  const badAxis = withNode(ob, { kind: 'hole', parent: { node: 1, side: 'solid' }, axis: 'z', center: [25, 15], radius: 4, face: 'n1.top' });
  const resAxis = evaluateDoc(badAxis, 1);
  assert.equal(resAxis.ok, false);
  if (!resAxis.ok) assert.match(resAxis.error.detail, /not a flat face square to the hole's axis/);
});

test('Issue #1203: all-creased SubD cube exposes planar faces and supports blind, through, side, command build, undo/redo, and .bcad round-trip', async () => {
  const { emptyDoc } = await import('../src/engine/doc');
  const { evaluatePart } = await import('../src/engine/evaluate');
  const { commandById } = await import('../src/app/commands');
  const { encodeStudioFile, readStudioFile } = await import('../src/engine/container');
  const { applyCommand, createCommandStack, redo, undo } = await import('../src/history/commandStack');

  const h = 10;
  const positions = [
    -h, -h, 0,
    h, -h, 0,
    h, h, 0,
    -h, h, 0,
    -h, -h, 20,
    h, -h, 20,
    h, h, 20,
    -h, h, 20,
  ];
  const faces = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
  ];
  const creases: [number, number][] = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];

  const creasedDoc = withNode(emptyDoc(), { kind: 'subd', name: 's', cage: { positions, faces, creases } });
  const baseEval = evaluateDoc(creasedDoc, 1);
  assert.ok(baseEval.ok);
  assert.equal(baseEval.bodies.length, 1);
  const displayFaces = baseEval.bodies[0].mesh.faces;
  assert.equal(displayFaces.length, 6);
  for (const df of displayFaces) {
    assert.equal(df.kind, 'plane', `${df.name} DisplayFace.kind should be plane`);
    assert.equal(df.exact?.kind, 'plane', `${df.name} DisplayFace.exact.kind should be plane`);
    assert.equal(df.analytic, true, `${df.name} DisplayFace.analytic should be true`);
  }
  const topFace = displayFaces.find(f => f.name === 'n0.patch1')!;
  assert.ok(topFace, 'expected n0.patch1 display face');
  assert.deepEqual(topFace.normal, [0, 0, 1]);

  // Direct blind hole on n0.patch1, through-hole on n0.patch1, and side face hole on n0.patch2
  const blindTop = withNode(creasedDoc, { kind: 'hole', parent: { node: 0, side: 'solid' }, axis: 'z', center: [0, 0], radius: 3, depth: 5, face: 'n0.patch1' });
  assertStrictValidAndVolume(blindTop, 8000 - Math.PI * 9 * 5, 1e-3);

  const throughTop = withNode(creasedDoc, { kind: 'hole', parent: { node: 0, side: 'solid' }, axis: 'z', center: [0, 0], radius: 3, face: 'n0.patch1' });
  assertStrictValidAndVolume(throughTop, 8000 - Math.PI * 9 * 20, 1e-3);

  const sideY = withNode(creasedDoc, { kind: 'hole', parent: { node: 0, side: 'solid' }, axis: 'y', center: [0, 10], radius: 2.5, depth: 5, face: 'n0.patch2' });
  assertStrictValidAndVolume(sideY, 8000 - Math.PI * 6.25 * 5, 1e-3);

  // Smooth curved SubD cube face remains non-planar and cleanly refused
  const smoothDoc = withNode(emptyDoc(), { kind: 'subd', name: 's', cage: { positions, faces, creases: [] } });
  const smoothEval = evaluateDoc(smoothDoc, 1);
  assert.ok(smoothEval.ok);
  for (const df of smoothEval.bodies[0].mesh.faces) {
    assert.notEqual(df.kind, 'plane', `smooth ${df.name} must not be classified as plane`);
  }
  const smoothFaceName = smoothEval.bodies[0].mesh.faces[0].name;
  assert.ok(smoothFaceName);
  const badSmooth = evaluateDoc(
    withNode(smoothDoc, { kind: 'hole', parent: { node: 0, side: 'solid' }, axis: 'z', center: [0, 0], radius: 3, depth: 5, face: smoothFaceName }),
    1,
  );
  assert.equal(badSmooth.ok, false);
  if (!badSmooth.ok) assert.match(badSmooth.error.detail, /not a flat face square to the hole's axis/);

  // Studio Hole command: available + builds valid blind & counterbore holes on selected n0.patch1, Undo/Redo, and .bcad round-trip
  const holeCmd = commandById('hole')!;
  const ctx = {
    doc: creasedDoc,
    bodies: baseEval.bodies,
    selection: { faces: [{ body: 0, face: topFace.index }], edges: [], bodies: [] },
  };
  assert.deepEqual(holeCmd.available?.(ctx), { ok: true });
  const blindValues = { ...holeCmd.defaults!(ctx), type: 'blind', d: 6, depth: 5, x: 0, y: 0 };
  const cmdBuilt = holeCmd.build!(ctx, blindValues);
  assertStrictValidAndVolume(cmdBuilt, 8000 - Math.PI * 9 * 5, 1e-3);

  const cbValues = { ...holeCmd.defaults!(ctx), type: 'counterbore', d: 4, cd: 8, ch: 3, tend: 'blind', depth: 12, x: 0, y: 0 };
  const cbBuilt = holeCmd.build!(ctx, cbValues);
  assertStrictValidAndVolume(cbBuilt, 8000 - (Math.PI * 16 * 3 + Math.PI * 4 * 9), 1e-2);

  // CommandStack Undo/Redo restores base SubD cube and re-applies drilled hole cleanly
  type StackDoc = import('../src/engine/doc').StudioDoc;
  const stack0 = createCommandStack<StackDoc>(creasedDoc);
  const stack1 = applyCommand<StackDoc>(stack0, () => cmdBuilt, 'Hole');
  assert.equal(stack1.present.nodes.length, 2);
  const stackUndone = undo(stack1);
  assert.equal(stackUndone.present.nodes.length, 1);
  assertStrictValidAndVolume(stackUndone.present, 8000, 1e-3);
  const stackRedone = redo(stackUndone);
  assert.equal(stackRedone.present.nodes.length, 2);
  assertStrictValidAndVolume(stackRedone.present, 8000 - Math.PI * 9 * 5, 1e-3);

  // .bcad save/open round-trip and full evaluatePart parity
  const saved = encodeStudioFile(cmdBuilt);
  const loaded = await readStudioFile(saved);
  assert.ok('doc' in loaded, 'error' in loaded ? loaded.error : 'expected doc');
  const partRes = evaluatePart(loaded.doc, 1);
  assert.equal(partRes.ok, true);
  if (partRes.ok) {
    assert.ok(Math.abs((partRes.bodies[0].volume ?? 0) - (8000 - Math.PI * 9 * 5)) < 1e-3);
  }
});
