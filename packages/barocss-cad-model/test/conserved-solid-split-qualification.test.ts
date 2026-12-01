import test from 'node:test';
import assert from 'node:assert/strict';
import { booleanAnalytic, booleanPolyhedra, brepMassProperties, checkBrep, faceGeometry } from '@barocss/cad';
import type { StudioDoc } from '../src/doc/types';
import { commands, type Ctx } from '../src/app/commands';
import { editCommand } from '../src/app/editCommand';
import { evaluateDoc } from '../src/engine/evaluate';
import { partSnapshot } from '../src/engine/part';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { createCommandStack, currentDoc, pushSnapshot, undo, redo } from '../src/history/commandStack';

let nextRev = 1;
const evaluate = (doc: StudioDoc) => evaluateDoc(doc, nextRev++);

const SOURCE_VOLUME = 1040;
const SOURCE_CENTROID = [880 / 39, 4, 133 / 78] as const;

function wedgeStudioDoc(): StudioDoc {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        id: 'n0',
        kind: 'sketch',
        profile: 'polygon',
        plane: { origin: [0, 8, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        points: [[0, 0], [40, 0], [40, 4.5], [0, 2]],
      },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 8 },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    nextId: 2,
  };
}

const close = (actual: number, expected: number, label: string, tol = 1e-8) =>
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tol, `${label}: ${actual} vs ${expected}`);

const samePt = (a: readonly number[], b: readonly number[], tol = 1e-9) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tol;

function verifyStudioSplit(
  label: string,
  doc: StudioDoc,
  planeNormal: readonly [number, number, number],
  planeLevel: number,
  expectedVolumes: readonly [number, number],
) {
  const evalResult = evaluate(doc);
  if (!evalResult.ok) assert.fail(`${label}: evaluate error ${evalResult.error}`);
  assert.equal(evalResult.bodies.length, 2, `${label}: expected 2 studio bodies`);

  const snap = partSnapshot(doc);
  assert.equal(snap.outputs.length, 2, `${label}: expected 2 native part outputs`);
  const [out0, out1] = snap.outputs;

  const nLen = Math.hypot(planeNormal[0], planeNormal[1], planeNormal[2]);
  const nUnit = planeNormal.map(v => v / nLen);
  const dUnit = planeLevel / nLen;

  // 1. Strict B-Rep validity
  for (const out of [out0, out1]) {
    const rep = checkBrep(out.brep, { strict: true });
    assert.equal(rep.valid, true, `${label} ${out.id}: ${JSON.stringify(rep.issues)}`);
    assert.equal(rep.counts.bodies, 1);
    assert.equal(rep.counts.shells, 1);
    assert.equal(rep.topology[0].genus, 0);
  }

  // 2. Disjoint interiors via half-space separation and exact polyhedral intersection
  assert.ok(out0.brep.vertices.every(v => v.point[0] * nUnit[0] + v.point[1] * nUnit[1] + v.point[2] * nUnit[2] <= dUnit + 1e-9));
  assert.ok(out1.brep.vertices.every(v => v.point[0] * nUnit[0] + v.point[1] * nUnit[1] + v.point[2] * nUnit[2] >= dUnit - 1e-9));
  let overlap;
  try {
    overlap = booleanPolyhedra(out0.brep, out1.brep, 'intersection', { id: 'studio_overlap' });
  } catch (err) {
    if (err && typeof err === 'object' && 'reason' in err && err.reason === 'NOT_PLANAR_WITHIN_FLOAT') {
      overlap = booleanAnalytic(out0.brep, out1.brep, 'intersection', { id: 'studio_overlap' });
    } else throw err;
  }
  assert.equal(overlap.faces.length, 0, `${label}: interiors must be disjoint`);

  // 3. Opposite effective uses and outward normals on the common cut face
  const cutFacesOf = (brep: typeof out0.brep) => {
    const found = brep.faces.filter(f => f.name?.startsWith('n2.cut.'));
    assert.equal(found.length, 1, `${label}: expected 1 cut face`);
    const face = found[0];
    const geom = faceGeometry(face);
    assert.equal(geom.kind, 'plane');
    const loops = new Map(brep.loops.map(l => [l.id, l]));
    const coedges = new Map(brep.coedges.map(c => [c.id, c]));
    const edges = new Map(brep.edges.map(e => [e.id, e]));
    const verts = new Map(brep.vertices.map(v => [v.id, v.point]));
    const segs = loops.get(face.loops[0])!.coedges.map(cid => {
      const c = coedges.get(cid)!;
      const e = edges.get(c.edge)!;
      return {
        start: verts.get(e.vertices[c.sense === 'forward' ? 0 : 1])!,
        end: verts.get(e.vertices[c.sense === 'forward' ? 1 : 0])!,
      };
    });
    return { face, geom, segs };
  };
  const c0 = cutFacesOf(out0.brep);
  const c1 = cutFacesOf(out1.brep);
  for (let k = 0; k < 3; k++) {
    close(c0.geom.n[k], nUnit[k], `${label}: cut0 normal[${k}]`, 1e-10);
    close(c1.geom.n[k], -nUnit[k], `${label}: cut1 normal[${k}]`, 1e-10);
  }
  assert.equal(c0.segs.length, c1.segs.length);
  for (const s0 of c0.segs) {
    assert.ok(
      c1.segs.some(s1 => samePt(s0.start, s1.end) && samePt(s0.end, s1.start)),
      `${label}: common cut boundary edges must have opposite effective uses`,
    );
  }

  // 4. Independent volume & center-of-mass conservation
  const m0 = brepMassProperties(out0.brep, 1);
  const m1 = brepMassProperties(out1.brep, 1);
  close(m0.volume, expectedVolumes[0], `${label}: split/0 volume`);
  close(m1.volume, expectedVolumes[1], `${label}: split/1 volume`);
  close(m0.volume + m1.volume, SOURCE_VOLUME, `${label}: volume conservation`);
  for (let k = 0; k < 3; k++) {
    close((m0.volume * m0.centroid[k] + m1.volume * m1.centroid[k]) / SOURCE_VOLUME, SOURCE_CENTROID[k], `${label}: centroid[${k}]`);
  }

  // 5. Source lineage emitted for both halves
  for (const out of [out0, out1]) {
    const entries = (out.lineage?.entries ?? []).filter(e => e.opId === 'n2');
    assert.ok(entries.some(e => e.entityKind === 'face' && e.relation === 'generated'), `${label}: generated cut face lineage`);
    assert.ok(entries.some(e => e.entityKind === 'edge' && e.relation === 'generated'), `${label}: generated cut edge lineage`);
    for (const srcFace of ['n1.side0', 'n1.side1', 'n1.side2', 'n1.side3', 'n1.top', 'n1.bottom']) {
      assert.ok(entries.some(e => e.entityKind === 'face' && e.sourceEntityIds.includes(srcFace)), `${label}: lineage for ${srcFace}`);
    }
  }
}

function splitCmd() {
  const cmd = commands.find(c => c.id === 'split');
  assert.ok(cmd, 'split command must exist');
  return cmd;
}

function makeCtx(doc: StudioDoc): Ctx {
  const res = evaluate(doc);
  if (!res.ok) assert.fail(`base evaluate error ${res.error}`);
  return {
    doc,
    bodies: res.bodies,
    selection: { faces: [], edges: [], bodies: [0] },
  };
}

test('StudioDoc conserved Solid Split: constant-Y control plus constant-X, constant-Z, and oblique families', () => {
  const base = wedgeStudioDoc();
  const baseEval = evaluate(base);
  if (!baseEval.ok) assert.fail(`base evaluate error ${baseEval.error}`);
  assert.equal(baseEval.bodies.length, 1);
  close(brepMassProperties(partSnapshot(base).outputs[0].brep, 1).volume, SOURCE_VOLUME, 'base 1040 mm³');

  const split = splitCmd();
  const ctx = makeCtx(base);

  // Control: constant-Y = 3 and Y = 4
  verifyStudioSplit('control Y=3', split.build!(ctx, { axis: 'y', at: 3, outputSide: 'both' }), [0, 1, 0], 3, [390, 650]);
  verifyStudioSplit('control Y=4', split.build!(ctx, { axis: 'y', at: 4, outputSide: 'both' }), [0, 1, 0], 4, [520, 520]);

  // Extended finite planar families: constant-X, constant-Z (roof-crossing), and oblique
  verifyStudioSplit('constant-X=16', split.build!(ctx, { axis: 'x', at: 16, outputSide: 'both' }), [1, 0, 0], 16, [320, 720]);
  verifyStudioSplit('constant-Z=3', split.build!(ctx, { axis: 'z', at: 3, outputSide: 'both' }), [0, 0, 1], 3, [896, 144]);
  verifyStudioSplit('oblique X+4Z=28', split.build!(ctx, { axis: 'n', nx: 1, ny: 0, nz: 4, at: 28, outputSide: 'both' }), [1, 0, 4], 28, [464, 576]);
  verifyStudioSplit('oblique X+Y=24', split.build!(ctx, { axis: 'n', nx: 1, ny: 1, nz: 0, at: 24, outputSide: 'both' }), [1, 1, 0], 24, [1264 / 3, 1856 / 3]);
  verifyStudioSplit('oblique diagonal X+5Y=40', split.build!(ctx, { axis: 'n', nx: 1, ny: 5, nz: 0, at: 40, outputSide: 'both' }), [1, 5, 0], 40, [1360 / 3, 1760 / 3]);
  verifyStudioSplit('oblique 3D X+2Y+4Z=36', split.build!(ctx, { axis: 'n', nx: 1, ny: 2, nz: 4, at: 36, outputSide: 'both' }), [1, 2, 4], 36, [7024 / 15, 8576 / 15]);
});

test('StudioDoc History edit, CommandStack Undo/Redo, and Save/Open preserve conserved oblique Split and refuse invalid cuts cleanly', async () => {
  const base = wedgeStudioDoc();
  const baseJson = JSON.stringify(base);
  const split = splitCmd();
  const baseCtx = makeCtx(base);

  // Command refusal for zero normal leaves base document untouched
  assert.throws(
    () => split.build!(baseCtx, { axis: 'n', nx: 0, ny: 0, nz: 0, at: 28, outputSide: 'both' }),
    err => err instanceof Error && /SPLIT_PLANE/.test(String(err)),
  );
  assert.equal(JSON.stringify(base), baseJson);

  // Create oblique split X + 4Z = 28 -> 464 + 576
  const splitDoc = split.build!(baseCtx, { axis: 'n', nx: 1, ny: 0, nz: 4, at: 28, outputSide: 'both' });
  verifyStudioSplit('initial X+4Z=28', splitDoc, [1, 0, 4], 28, [464, 576]);

  // Edit in History from X + 4Z = 28 to X + 4Z = 23 -> 349 + 691
  const splitEval = evaluate(splitDoc);
  if (!splitEval.ok) assert.fail(`split evaluate error ${splitEval.error}`);
  const splitBodies = splitEval.bodies;
  const edit = editCommand(2, splitDoc.nodes, splitDoc);
  assert.ok(edit);
  const editCtx: Ctx = { doc: splitDoc, bodies: splitBodies, selection: { faces: [], edges: [], bodies: [] } };
  const defaults = edit.defaults!(editCtx);
  const editedDoc = edit.build!(editCtx, { ...defaults, at: 23 });
  verifyStudioSplit('edited X+4Z=23', editedDoc, [1, 0, 4], 23, [349, 691]);

  // Out-of-bounds and grazing/sliver candidate documents evaluate to typed errors while accepted doc stays intact
  const acceptedBefore = JSON.stringify(editedDoc);
  for (const bad of [
    edit.build!(editCtx, { ...defaults, nx: 1, ny: 0, nz: -16, at: -33 }), // misses wedge
    edit.build!(editCtx, { ...defaults, nx: 1, ny: 1, nz: 0, at: 1e-9 }), // sliver
  ]) {
    const failed = evaluate(bad);
    assert.equal(failed.ok, false, 'invalid cut must fail evaluation');
    assert.ok(!failed.ok && failed.error, 'invalid cut must include error message');
    assert.throws(
      () => partSnapshot(bad),
      (err: unknown) => err instanceof Error && 'code' in err && (err as { code?: string }).code === 'SELECTION',
    );
  }
  assert.equal(JSON.stringify(editedDoc), acceptedBefore);

  // CommandStack Undo -> base 1040 mm³ solid, Redo -> edited conserved pair
  let stack = createCommandStack<StudioDoc>(base);
  stack = pushSnapshot(stack, splitDoc, 'Split X+4Z=28');
  stack = pushSnapshot(stack, editedDoc, 'Edit Split X+4Z=23');
  stack = undo(stack);
  verifyStudioSplit('undo to X+4Z=28', currentDoc(stack), [1, 0, 4], 28, [464, 576]);
  stack = undo(stack);
  assert.deepEqual(currentDoc(stack), base);
  const undoneEval = evaluate(currentDoc(stack));
  assert.equal(undoneEval.ok, true);
  assert.equal(undoneEval.ok ? undoneEval.bodies.length : 0, 1);
  stack = redo(stack);
  stack = redo(stack);
  verifyStudioSplit('redo to X+4Z=23', currentDoc(stack), [1, 0, 4], 23, [349, 691]);

  // Save & fresh Open round-trip preserves conserved oblique Split identically
  const opened = await readStudioFile(encodeStudioFile(editedDoc));
  assert.ok('doc' in opened, JSON.stringify(opened));
  assert.deepEqual(opened.doc, editedDoc);
  verifyStudioSplit('reopened X+4Z=23', opened.doc, [1, 0, 4], 23, [349, 691]);
});
