import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep, massPropertiesOf } from '@barocss/cad';
import { pairedRacetrackCavityDepthField } from '../src/app/rectangularSweepCavityEdit';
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
