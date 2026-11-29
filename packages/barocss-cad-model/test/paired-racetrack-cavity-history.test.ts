import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep, massPropertiesOf } from '@barocss/cad';
import { pairedRacetrackCavityDepthField } from '../src/app/rectangularSweepCavityEdit';
import { acceptProposal, agentMayNotAccept, dispatchTool, rebaseProposal, runTool } from '../src/chat/tools';
import type { ChatState } from '../src/chat/toolKit';
import type { Proposal } from '../src/engine/schema/proposals';
import { evaluateDoc } from '../src/engine/evaluate';
import { revisionOf } from '../src/util/revision';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, withNode, type DocPlane, type ModelNode, type SketchNode } from '../src/engine/doc';
import { partSnapshot } from '../src/engine/part';

type Rectangle = Extract<SketchNode, { profile: 'rectangle' }>;
type Vec3 = [number, number, number];
const q = Math.SQRT1_2;
const rail: Vec3[] = [[-18,-10,0],[0,-10,0],[18,-10,0],[28,-10,0],[28,0,0],[28,10,0],[18,10,0],
  [0,10,0],[-18,10,0],[-28,10,0],[-28,0,0],[-28,-10,0],[-18,-10,0]];
function fixture(axis = 1, reverse = false, swap = false, sign = 1) {
  const corners = (low: number, high: number) => {
    const points: [number, number][] = [[-1,low],[1,low],[1,high],[-1,high]];
    return (reverse ? points.reverse() : points).map(point => ({ kind: 'line' as const,
      start: (axis === 1 ? point : [point[1],point[0]]) as [number, number] }));
  };
  const holes = [corners(-3,-1),corners(1,3)];
  if (swap) holes.reverse();
  const xAxis: Vec3 = axis === 1 ? [0,sign,0] : [0,0,sign];
  const plane: DocPlane = { origin: [1,2,3], normal: [1,0,0], xAxis };
  return withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle',
    min: axis === 1 ? [-2,-5] : [-5,-2], max: axis === 1 ? [2,5] : [5,2], plane, holes,
    sideTags: { outer: ['a','b','c','d'], holes: [['e','f','g','h'],['i','j','k','l']] },
  }), { kind: 'sweep-curve', sketch: 0, name: 'Racetrack', mode: 'exact', path: { degree: 2,
    controlPoints: rail, knots: [0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,6], weights: [1,1,1,q,1,q,1,1,1,q,1,q,1] } });
}

test('paired History moves only authored cavity 2 toward the web across signed rolls, order and winding', async () => {
  for (const axis of [0,1]) for (const sign of [-1,1]) for (const reverse of [false,true]) for (const swap of [false,true]) {
    const doc = fixture(axis, reverse, swap, sign), field = pairedRacetrackCavityDepthField(doc.nodes,1);
    assert.ok(field?.kind === 'number');
    assert.deepEqual([field.key,field.label,field.unit,field.get(doc.nodes)], ['cavity2AxialDepth','Cavity 2 axial depth','mm',2]);
    const original = doc.nodes[0] as Rectangle, nodes = field.set(doc.nodes,3), edited = nodes[0] as Rectangle;
    assert.equal(field.get(nodes),3);
    assert.equal(nodes[1],doc.nodes[1]);
    assert.equal(edited.min,original.min); assert.equal(edited.max,original.max); assert.equal(edited.plane,original.plane);
    assert.equal(edited.sideTags,original.sideTags); assert.equal(edited.holes![0],original.holes![0]);
    assert.deepEqual(edited.holes![1].map(seg => seg.start), original.holes![1].map(({start}) => {
      const result = [...start];
      if (result[axis] === (swap ? -1 : 1)) result[axis] = 0;
      return result;
    }));
    const before = partSnapshot(doc).outputs[0], after = partSnapshot({...doc,nodes}).outputs[0];
    assert.equal(checkBrep(after.brep,{strict:true}).valid,true);
    const unchanged = (brep: typeof after.brep) => ({
      shells: brep.shells.slice(0,2), faces: brep.faces.filter(face => brep.shells.slice(0,2).some(shell => shell.faces.includes(face.id))),
      edges: brep.edges.filter(edge => !edge.id.includes('_hole1')),
    });
    assert.deepEqual(unchanged(after.brep),unchanged(before.brep));
    for (const mass of [massPropertiesOf(after),brepMassProperties(after.brep,1)])
      assert.ok(Math.abs(mass.volume - 30*(72+20*Math.PI)) < 1e-7);
    if (axis === 1 && sign === 1 && !reverse && !swap) {
      const candidate = {...doc,nodes}, reopened = await readStudioFile(encodeStudioFile(candidate));
      assert.ok('doc' in reopened); assert.deepEqual(reopened.doc,candidate);
      assert.deepEqual(partSnapshot(reopened.doc).outputs[0].brep,after.brep);
    }
  }
});

test('web contact refuses natively and the original closure corrects it without accepting unrelated edits', () => {
  const doc = fixture(), field = pairedRacetrackCavityDepthField(doc.nodes,1);
  assert.ok(field?.kind === 'number');
  const contact = field.set(doc.nodes,4);
  assert.equal(field.get(contact),4);
  assert.throws(() => partSnapshot({...doc,nodes:contact}),/clearance|separat|web/);
  const corrected = field.set(contact,3.5);
  assert.equal(field.get(corrected),3.5);
  assert.equal(checkBrep(partSnapshot({...doc,nodes:corrected}).outputs[0].brep,{strict:true}).valid,true);
  for (const invalid of [NaN,Infinity,-Infinity,0,-1]) assert.deepEqual(field.set(doc.nodes,invalid),doc.nodes);
  const sketch = doc.nodes[0] as Rectangle;
  for (const stale of [
    [{...sketch,min:[-2,-6]},doc.nodes[1]],
    [{...sketch,holes:[structuredClone(sketch.holes![0]),sketch.holes![1]]},doc.nodes[1]],
    [{...sketch,holes:[sketch.holes![0],sketch.holes![1].map((segment,i) => i ? segment : {...segment,start:[0,1]})]},doc.nodes[1]],
    [sketch,{...doc.nodes[1]}],
    [...doc.nodes,{kind:'extrude',id:'shared',sketch:0,height:2}],
  ] as ModelNode[][]) {
    assert.ok(Number.isNaN(field.get(stale))); assert.deepEqual(field.set(stale,3),stale);
  }
});

test('admission rejects malformed, degenerate, shared, linked and nonliteral profiles and paths', () => {
  const doc = fixture(), sketch = doc.nodes[0] as Rectangle;
  const sweep = doc.nodes[1] as Extract<ModelNode,{kind:'sweep-curve'}>;
  const nodes = (profile: unknown = sketch, feature: unknown = sweep) => [profile,feature] as ModelNode[];
  for (const candidate of [
    nodes({...sketch,holes:[]}), nodes({...sketch,holes:[sketch.holes![0]]}),
    nodes({...sketch,holes:[sketch.holes![0],null]}),
    nodes({...sketch,holes:[sketch.holes![0],[null,null,null,null]]}),
    nodes({...sketch,min:[-2,{parameter:'Axial'}]}), nodes({...sketch,held:'held'}),
    nodes({...sketch,holes:[sketch.holes![0],sketch.holes![1].map((seg,i) => i ? seg : {...seg,start:[{parameter:'X'},1]})]}),
    nodes({...sketch,on:{node:0,face:'x'}}), nodes({...sketch,association:{}}),
    nodes({...sketch,holes:[sketch.holes![0],sketch.holes![0]]}),
    nodes({...sketch,holes:[sketch.holes![0],sketch.holes![1].map((seg,i) => i ? seg : {...seg,start:[0,1]})]}),
    nodes(sketch,{...sweep,path:{...sweep.path,knots:sweep.path.knots.map(()=>0)}}),
    nodes(sketch,{...sweep,path:{...sweep.path,knots:sweep.path.knots.map(()=>NaN)}}),
    nodes(sketch,{...sweep,path:{...sweep.path,controlPoints:sweep.path.controlPoints.map(()=>[0,NaN,0])}}),
    nodes(sketch,{...sweep,mode:'exact-straight'}),
    [...doc.nodes,{id:'shared',kind:'extrude',sketch:0,height:2}] as ModelNode[],
  ]) assert.equal(pairedRacetrackCavityDepthField(candidate,1),undefined);
});


test('Agent discovers the paired History field and requires user approval for the same native edit', async () => {
  const doc = fixture(), evaluation = evaluateDoc(doc, 1);
  assert.ok(evaluation.ok);
  const evaluate = async (next: typeof doc) => evaluateDoc(next, 2);
  const state: ChatState = { doc, bodies: evaluation.bodies };
  const revision = revisionOf(doc);
  const edit = { action: 'edit', index: 1, expectedRevision: revision, values: { cavity2AxialDepth: 3 } };
  const fields = await dispatchTool(state, 'query', { action: 'edit_fields', index: 1 }, evaluate);
  assert.equal(fields.isError, false);
  assert.deepEqual(JSON.parse(fields.content).fields, [
    { key: 'cavity2AxialDepth', kind: 'number', label: 'Cavity 2 axial depth', unit: 'mm', value: 2 },
  ]);
  for (const candidate of [
    { ...state, partOf: 'nested' },
    { ...state, doc: { ...doc, nodes: [doc.nodes[0], { ...doc.nodes[1], mode: 'exact-straight' }] } },
  ] as ChatState[]) {
    const hidden = await dispatchTool(candidate, 'query', { action: 'edit_fields', index: 1 }, evaluate);
    assert.ok(!JSON.parse(hidden.content).fields.some((field: {key: string}) => field.key === 'cavity2AxialDepth'));
  }
  const staged = (args: Record<string, unknown>) => runTool(state, 'proposals',
    { action: 'propose', title: 'Deepen cavity 2', ops: [{ tool: 'features', args }] }, evaluate);
  const previousAutonomy = process.env.CAD_AUTONOMY;
  process.env.CAD_AUTONOMY = '4';
  try {
    for (const [tool, args] of [
      ['features', edit],
      ['features', { action: 'batch', ops: [{ tool: 'features', args: edit }] }],
    ] as const) {
      const blocked = await dispatchTool(state, tool, args, evaluate);
      assert.ok(blocked.isError, blocked.content);
      assert.match(JSON.parse(blocked.content).error, /approval by the user in Studio/);
      assert.equal(blocked.state.doc, doc);
    }
    for (const [args, message] of [
      [{ ...edit, expectedRevision: '0'.repeat(16) }, /changed since the requested revision/],
      [{ ...edit, expectedRevision: undefined }, /expectedRevision/],
      [{ ...edit, values: { cavity2AxialDepth: 4 } }, /clearance|separat|web/],
      [{ ...edit, values: { cavity2AxialDepth: 2 } }, /already has this axial depth/],
      [{ ...edit, values: { cavity2AxialDepth: Number.MIN_VALUE } }, /does not change the saved Sweep cavity/],
      ...[0, -1, NaN, Infinity, -Infinity, '3'].map(value =>
        [{ ...edit, values: { cavity2AxialDepth: value } }, /positive depth/] as const),
      [{ ...edit, values: { cavity2AxialDepth: 3, cavityWidth: 3 } }, /only values.cavity2AxialDepth/],
      [{ ...edit, feature: doc.nodes[1] }, /only values.cavity2AxialDepth/],
      [{ ...edit, index: '1' }, /only values.cavity2AxialDepth/],
    ] as const) {
      const refused = await staged(args);
      assert.ok(refused.isError, refused.content);
      assert.match(JSON.parse(refused.content).error, message);
      assert.equal(refused.state.doc, doc);
    }
    const made = await staged(edit);
    assert.equal(made.isError, false, made.content);
    assert.equal(JSON.parse(made.content).applied, false);
    const pending = made.state.doc.proposals?.[0];
    assert.ok(pending);
    assert.deepEqual(made.state.doc.nodes, doc.nodes);
    assert.ok(pending.risk.approval.includes('Sweep cavity depth'));
    for (const ops of [pending.ops, [{ tool: 'features', args: edit }]]) {
      const withoutReason: Proposal = { ...pending, ops, risk: { ...pending.risk, approval: [] } };
      const tampered: ChatState = { ...made.state, doc: { ...made.state.doc, proposals: [withoutReason] } };
      const blocked = await acceptProposal(tampered, pending.id, evaluate, { by: { agent: 'chat' } });
      assert.ok('error' in blocked);
      assert.match(blocked.error, /approval by the user in Studio/);
      assert.match(agentMayNotAccept(withoutReason, 4) ?? '', /approval by the user in Studio/);
      const completed = await runTool(tampered, 'proposals', { action: 'accept', id: pending.id }, evaluate);
      assert.ok(completed.isError);
      assert.match(JSON.parse(completed.content).error, /approval by the user in Studio/);
      assert.equal(completed.state.doc, tampered.doc);
    }
    const field = pairedRacetrackCavityDepthField(doc.nodes, 1);
    assert.ok(field?.kind === 'number');
    const staleState = { ...made.state, doc: { ...made.state.doc, nodes: field.set(doc.nodes, 2.5) } };
    const stale = await acceptProposal(staleState, pending.id, evaluate);
    assert.ok('error' in stale && stale.stale);
    const rebased = await rebaseProposal(staleState, pending.id, evaluate);
    assert.ok('error' in rebased);
    assert.match(rebased.error, /changed since the requested revision/);
    const approved = await acceptProposal(made.state, pending.id, evaluate);
    assert.ok('state' in approved);
    assert.equal(approved.state.doc.proposals?.[0].status, 'accepted');
    assert.deepEqual(approved.state.doc.nodes, field.set(doc.nodes, 3));
    assert.equal(approved.state.doc.history?.at(-1)?.by.agent, 'user');
    assert.deepEqual(partSnapshot(approved.state.doc).outputs[0].brep,
      partSnapshot({ ...doc, nodes: field.set(doc.nodes, 3) }).outputs[0].brep);
  } finally {
    if (previousAutonomy === undefined) delete process.env.CAD_AUTONOMY;
    else process.env.CAD_AUTONOMY = previousAutonomy;
  }
});
