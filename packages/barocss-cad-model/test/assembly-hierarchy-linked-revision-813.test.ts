import assert from 'node:assert/strict';
import test from 'node:test';
import {
  emptyDoc,
  placedDoc,
  rectanglePart,
  withNode,
  type PartInstance,
  type StudioDoc,
} from '../src/engine/doc';
import { evaluateDoc, evaluatePart } from '../src/engine/evaluate';
import { flattenAssembly } from '../src/engine/flatten';
import { faceOriginOf, flatFaceOf, nestedParts } from '../src/engine/occurrences';
import { axisAngle, rotationMatrix } from '../src/engine/placement';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { readStudioDoc } from '../src/engine/migrate';
import { captureSignatures, verifyReferences } from '../src/engine/references';
import {
  acceptRevision,
  dismissRevision,
  editDefinition,
  makeIndependent,
  offerRevision,
  sharing,
} from '../src/assembly/definitions';
import { solveDoc } from '../src/assembly/edit';
import { faceTableOf } from '../src/assembly/faces';
import {
  bodyDocOf,
  instanceJointsOf,
  instanceRigidity,
  setInstanceJoints,
  setInstanceRigidity,
} from '../src/assembly/flexible';
import { type Mate } from '../src/assembly/mates';
import { bomViewOf } from '../src/bom/core';
import { identifyNestedFaceRepair } from '../src/chat/nestedFaceRepair';
import { requirementEvidenceOf } from '../src/chat/requirementEvidence';
import { acceptProposal, proposeNestedFaceReferenceRepair, type ChatState, type Evaluate } from '../src/chat/tools';
import { resolveShopRows } from '../src/engine/shopRows';

const DEG = Math.PI / 180;
const evaluate: Evaluate = async doc => evaluateDoc(doc, 1);

const near = (a: number, b: number, label = '', tol = 1e-4) =>
  assert.ok(Math.abs(a - b) <= tol, `${label}: ${a} vs ${b}`);
const nearVec = (a: readonly number[], b: readonly number[], label = '', tol = 1e-4) =>
  a.forEach((v, idx) => near(v, b[idx], `${label}[${idx}]`, tol));

const applyRot = (R: readonly number[], p: readonly number[]): [number, number, number] => [
  R[0] * p[0] + R[1] * p[1] + R[2] * p[2],
  R[3] * p[0] + R[4] * p[1] + R[5] * p[2],
  R[6] * p[0] + R[7] * p[1] + R[8] * p[2],
];

function centroidOf(positions: ArrayLike<number>): [number, number, number] {
  const sum: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < positions.length; i++) sum[i % 3] += positions[i];
  const count = positions.length / 3;
  return [sum[0] / count, sum[1] / count, sum[2] / count];
}

function plateWithHole(w: number, d: number, h: number, c: [number, number], r = 5): StudioDoc {
  const p = rectanglePart(w, d, h);
  return withNode(p, { kind: 'hole', parent: { node: p.nodes.length - 1, side: 'solid' }, center: c, radius: r } as never);
}

function taggedPlate(tag: string, w = 12, d = 8, h = 4): StudioDoc {
  return {
    ...emptyDoc(),
    nextId: 2,
    nodes: [
      {
        id: 'n0',
        kind: 'sketch',
        profile: 'polygon',
        points: [[0, 0], [w, 0], [w, d], [0, d]],
        sideTags: { outer: ['south', 'east', 'north', tag] },
      },
      { id: 'n1', kind: 'extrude', sketch: 0, height: h },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    requirements: [
      {
        id: 'WIDTH',
        source: `${w} mm between named faces`,
        hard: true,
        check: {
          query: { fn: 'distance_between', a: 'n1.side[west]', b: 'n1.side[east]' },
          op: '==',
          value: w,
          unit: 'mm',
        },
      },
    ],
  };
}

const heightOf = (d: StudioDoc) => (d.nodes[1] as { height?: number }).height;

function hingeSubassembly(lidHeight = 5): StudioDoc {
  const basePlate = plateWithHole(100, 40, 10, [20, 20]);
  const lidPlate = plateWithHole(60, 20, lidHeight, [10, 10]);
  const lid: PartInstance = { id: 'lid', name: 'Lid', doc: lidPlate, position: [0, 0, 30], rotation: [0, 0, 0], part: { id: 'lid-def', rev: 'A', source: './lid.bcad' } };
  const mates: Mate[] = [
    { id: 'c', kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: 'lid', face: 'n2.side0' } },
    { id: 'f', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'lid', face: 'n1.bottom' } },
  ];
  return solveDoc({ ...basePlate, instances: [lid], mates }).doc;
}

test('3-level nested coordinate hierarchy matches independent rigid transform arithmetic and preserves stable face names', () => {
  const leaf = rectanglePart(16, 10, 6);
  const subLeaf: PartInstance = {
    id: 'leaf',
    name: 'Leaf',
    doc: leaf,
    position: [12, 4, 8],
    rotation: [0, 0, 90],
    part: { id: 'leaf-def', rev: 'A' },
  };
  const midDoc: StudioDoc = {
    ...rectanglePart(40, 20, 5),
    instances: [subLeaf],
  };
  const subMid: PartInstance = {
    id: 'mid',
    name: 'Mid Sub',
    doc: midDoc,
    position: [20, -10, 15],
    rotation: [0, 90, 0],
    part: { id: 'mid-def', rev: 'A' },
  };
  const outerDoc: StudioDoc = {
    ...rectanglePart(80, 30, 4),
    instances: [subMid],
  };
  const root: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'outer1', name: 'Outer 1', doc: outerDoc, position: [100, 50, 25], rotation: [90, 0, 0], part: { id: 'outer-def', rev: 'A' } },
      { id: 'outer2', name: 'Outer 2', doc: outerDoc, position: [250, -30, 10], rotation: [0, 0, -90], part: { id: 'outer-def', rev: 'A' } },
    ],
  };

  // Independent 3-level forward kinematics for leaf centroid (local [8, 5, 3]):
  const expectedWorldCentroid = (outer: PartInstance) => {
    const pLeaf: [number, number, number] = [8, 5, 3];
    const rLeaf = rotationMatrix(subLeaf.rotation);
    const inMid = applyRot(rLeaf, pLeaf).map((v, i) => v + subLeaf.position[i]);
    const rMid = rotationMatrix(subMid.rotation);
    const inOuter = applyRot(rMid, inMid).map((v, i) => v + subMid.position[i]);
    const rOuter = rotationMatrix(outer.rotation);
    return applyRot(rOuter, inOuter).map((v, i) => v + outer.position[i]);
  };

  for (const outer of root.instances!) {
    const ev = evaluateDoc(placedDoc(outer, root), 1);
    assert.ok(ev.ok);
    assert.equal(ev.bodies.length, 3, 'outer + mid + leaf bodies');
    const actualLeafCentroid = centroidOf(ev.bodies[2].mesh.positions);
    nearVec(actualLeafCentroid, expectedWorldCentroid(outer), `3-level centroid (${outer.id})`, 1e-3);
    near(ev.bodies[2].volume ?? Number.NaN, 16 * 10 * 6, `3-level leaf volume (${outer.id})`, 1e-4);
  }

  // Nested part enumeration & face origin round-trips across 3-level nested occurrences & flattening.
  assert.deepEqual(nestedParts(root).map(p => p.path), ['outer1', 'outer1/mid', 'outer1/mid/leaf', 'outer2', 'outer2/mid', 'outer2/mid/leaf']);
  const folded = flattenAssembly(root);
  for (const name of Object.keys(faceTableOf(folded))) {
    const origin = faceOriginOf(root, name);
    assert.equal(flatFaceOf(root, origin.path, origin.face), name);
  }
});

test('shared vs independent definitions preserve independent nested poses, looks, and BOM across linked/copied revisions and .bcad roundtrip', async () => {
  const hinge = hingeSubassembly();
  const basePlate = plateWithHole(100, 40, 10, [20, 20]);
  const holeAxis = faceTableOf(basePlate)['n2.side0'];
  assert.equal(holeAxis.kind, 'cylinder');

  const occ = (id: string, x: number, rev = 'A', source?: string): PartInstance => ({
    id,
    name: id,
    doc: structuredClone(hinge),
    position: [x, 0, 0],
    rotation: [90, 0, 0],
    grounded: true,
    part: { id: 'hinge-def', rev, ...(source ? { source } : {}) },
    looks: id === 'h2' ? { b1: { color: '#cc5500' } } : undefined,
  });

  let doc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      occ('h1', 0, 'A', './hinge.bcad'),
      occ('h2', 200, 'A', './hinge.bcad'),
      occ('h3', 400, 'A', './hinge.bcad'),
    ],
  };

  // Mark h2 flexible and articulate to 75 deg, keep h1 rigid at 0 deg, split h3 independent at 30 deg.
  doc = setInstanceRigidity(doc, { part: 'h2', rigidity: 'flexible' }).doc;
  doc = setInstanceJoints(doc, { part: 'h2', joints: { 'base~lid': 75 } }).doc;
  doc = setInstanceJoints(doc, { part: 'h3', joints: { 'base~lid': 30 } }).doc;
  doc = makeIndependent(doc, 'h3');

  assert.deepEqual(sharing(doc, 'hinge-def').map(i => i.id), ['h1', 'h2']);
  const h3DefId = doc.instances![2].part!.id;
  assert.notEqual(h3DefId, 'hinge-def');
  assert.equal(doc.instances![2].part!.source, './hinge.bcad', 'makeIndependent splits sharing id while retaining project source until edited');
  assert.equal(instanceRigidity(doc.instances![0]), 'rigid');
  assert.equal(instanceRigidity(doc.instances![1]), 'flexible');
  near(instanceJointsOf(doc, 'h2').joints[0].value, 75, 'h2 pose', 1e-6);
  near(instanceJointsOf(doc, 'h3').joints[0].value, 30, 'h3 pose', 1e-6);

  // Incoming updated hinge revision: Lid extruded taller (thickness 8 instead of 5).
  const revisedBase = plateWithHole(100, 40, 10, [20, 20]);
  const revisedLid = plateWithHole(60, 20, 8, [10, 10]);
  const revisedHinge = solveDoc({
    ...revisedBase,
    instances: [{ id: 'lid', name: 'Lid', doc: revisedLid, position: [0, 0, 30], rotation: [0, 0, 0], part: { id: 'lid-def', rev: 'B', source: './lid.bcad' } }],
    mates: hinge.mates,
  }).doc;

  const offered = offerRevision(doc, 'hinge-def', revisedHinge, './hinge.bcad');
  assert.ok('doc' in offered);
  const dismissed = dismissRevision(offered.doc, 'hinge-def');
  assert.equal(dismissed.pendingParts, undefined);
  assert.deepEqual(dismissed.instances!.map(i => i.part!.rev), ['A', 'A', 'A']);

  const reoffered = offerRevision(dismissed, 'hinge-def', revisedHinge, './hinge.bcad');
  assert.ok('doc' in reoffered);
  const accepted = acceptRevision(reoffered.doc, 'hinge-def');

  assert.deepEqual(accepted.instances!.map(i => i.part!.rev), ['B', 'B', 'A'], 'shared updated to B while independent stays A');
  assert.equal(heightOf(accepted.instances![0].doc.instances![0].doc), 8);
  assert.equal(heightOf(accepted.instances![1].doc.instances![0].doc), 8);
  assert.equal(heightOf(accepted.instances![2].doc.instances![0].doc), 5, 'independent copy unchanged');
  assert.equal(accepted.instances![0].part!.source, './hinge.bcad');
  assert.equal(accepted.instances![1].part!.source, './hinge.bcad');
  assert.deepEqual(accepted.instances![1].looks, { b1: { color: '#cc5500' } }, 'per-occurrence look kept');
  assert.equal(instanceRigidity(accepted.instances![1]), 'flexible');
  near(instanceJointsOf(accepted, 'h2').joints[0].value, 75, 'h2 joint preserved across revision', 1e-6);

  // Verify posed geometry & BOM & editDefinition propagation after container encode/read roundtrip.
  const encoded = encodeStudioFile(accepted);
  const decoded = await readStudioFile(encoded);
  assert.ok('doc' in decoded);
  assert.ok('doc' in readStudioDoc(JSON.stringify(decoded.doc)));

  const r1 = evaluatePart(placedDoc(decoded.doc.instances![0], decoded.doc), 1);
  const r2 = evaluatePart(placedDoc(decoded.doc.instances![1], decoded.doc), 1);
  assert.ok(r1.ok && r2.ok);
  const lidCentroid1 = r1.bodies[1].centroid!;
  const lidCentroid2 = r2.bodies[1].centroid!;
  // h2 lid was turned 75 deg about Z-axis (rotated into Y in world) and shifted +200 X vs h1 at 0 deg.
  const axisPoint = (holeAxis as { point: [number, number, number]; axis: [number, number, number] }).point;
  const axisDir = (holeAxis as { point: [number, number, number]; axis: [number, number, number] }).axis;
  const R90 = rotationMatrix([90, 0, 0]);
  const R90T = [R90[0], R90[3], R90[6], R90[1], R90[4], R90[7], R90[2], R90[5], R90[8]];
  const localC1 = applyRot(R90T, lidCentroid1);
  const turnedC = applyRot(axisAngle(axisDir, 75 * DEG), localC1.map((v, k) => v - axisPoint[k])).map((v, k) => v + axisPoint[k]);
  const expectedC2 = applyRot(R90, turnedC).map((v, k) => v + (k === 0 ? 200 : 0));
  nearVec(lidCentroid2, expectedC2, 'posed h2 lid after .bcad roundtrip', 1e-2);

  const bom = bomViewOf(decoded.doc, d => evaluateDoc(d, 1));
  assert.equal(bom.parts.length, 6);
  assert.equal(heightOf(bodyDocOf(decoded.doc.instances![0]).instances![0].doc), 8);
  const edited = editDefinition(decoded.doc, 'h1', hingeSubassembly(7));
  assert.ok('doc' in edited);
  assert.equal(edited.doc.instances![0].part!.rev, 'C');
  assert.equal(edited.doc.instances![1].part!.rev, 'C');
  assert.equal(edited.doc.instances![2].part!.rev, 'A', 'independent definition remains isolated on editDefinition');
  const editedIndependent = editDefinition(edited.doc, 'h3', hingeSubassembly(6));
  assert.ok('doc' in editedIndependent);
  assert.equal(editedIndependent.doc.instances![2].part!.source, 'hinge.bcad (edited)', 'editDefinition drops ./ link prefix and marks edited locally');

  const shop = resolveShopRows(decoded.doc);
  assert.equal(shop.doc.instances!.length, 3);
});

test('#284 explicit nested face repair stays scoped to target owner and round-trips through .bcad container', async () => {
  const path = 'sub1/leaf1';
  const at = (id: string, d: StudioDoc, x: number): PartInstance => ({ id, name: id, doc: d, position: [x, 0, 0], rotation: [0, 0, 0], part: { id: `${id}-def`, rev: 'A' } });
  const wrap = (part: StudioDoc, sibling: StudioDoc): StudioDoc => ({
    ...emptyDoc(),
    instances: [
      at('sub1', { ...emptyDoc(), instances: [at('leaf1', part, 0)] }, 0),
      at('sub2', { ...emptyDoc(), instances: [at('leaf1', sibling, 0)] }, 40),
    ],
  });
  const approved = wrap(taggedPlate('west'), taggedPlate('west'));
  const renamed = wrap(taggedPlate('west2'), taggedPlate('west'));

  const report = await requirementEvidenceOf(approved, path, evaluate);
  if ('error' in report) assert.fail(report.error);
  const source = { version: 'v' + '2'.repeat(16), evidenceRevision: report.revision, sha256: 'b'.repeat(64) };
  const repair = identifyNestedFaceRepair(approved, renamed, report, 'WIDTH', source);
  assert.ok(repair);
  assert.equal(repair.part, path);
  assert.equal(repair.to, 'n1.side[west2]');

  // Capture #284 top-level signature + verify repair proposal keeps sibling untouched.
  const built = evaluateDoc(renamed, 1);
  if (!built.ok) assert.fail('renamed assembly must evaluate');
  const sigs = captureSignatures(renamed, built.bodies);
  const verified = await verifyReferences(sigs, built.bodies, evaluate);
  assert.deepEqual(verified.problems, []);

  const state: ChatState = { doc: renamed, bodies: [] };
  const proposed = await proposeNestedFaceReferenceRepair(state, repair, evaluate);
  assert.equal(proposed.isError, false, proposed.content);
  const accepted = await acceptProposal(proposed.state, proposed.state.doc.proposals![0].id, evaluate);
  if ('error' in accepted) assert.fail(accepted.error);

  // Target occurrence repaired, sibling sub2/leaf1 untouched, .bcad roundtrip valid.
  const bytes = encodeStudioFile(accepted.state.doc);
  const reopened = await readStudioFile(bytes);
  assert.ok('doc' in reopened);
  const repairedEvidence = await requirementEvidenceOf(reopened.doc, path, evaluate);
  if ('error' in repairedEvidence) assert.fail(repairedEvidence.error);
  assert.equal(repairedEvidence.evidence[0].result.verdict, 'pass');
  assert.equal(repairedEvidence.evidence[0].result.number, 12);
  const siblingCheck = reopened.doc.instances![1].doc.instances![0].doc.requirements![0].check;
  assert.ok(!('kind' in siblingCheck) && siblingCheck.query.fn === 'distance_between');
  if (siblingCheck.query.fn === 'distance_between') assert.equal(siblingCheck.query.a, 'n1.side[west]');
});
