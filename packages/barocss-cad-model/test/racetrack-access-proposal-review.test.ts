import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, faceGeometry, type Brep } from '@barocss/cad';
import { racetrackAccessProposal, reviewedRacetrackAccessEvidence } from '../src/chat/racetrackAccessProposalReview';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import type { Proposal } from '../src/engine/schema/proposals';
import { digestOf } from '../src/util/digest';
import { revisionOf } from '../src/util/revision';

const q = Math.SQRT1_2;
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) <= 1e-7, `${a} versus ${b}`);
function fixture(width = 2, y = -10, floor = 1.75, roof = 3.25, reverse = false, swap = false) {
  const hole = (r: number, low: number, high: number) => [[-r, low], [-r, high], [r, high], [r, low]]
    .map(start => ({ kind: 'line' as const, start: start as [number, number] }));
  const holes = [hole(2, -2, -1), hole(1.25, -.5, 2)];
  if (swap) holes.reverse();
  const points: [number, number, number][] = [[-18,-10,0],[0,-10,0],[18,-10,0],[28,-10,0],[28,0,0],[28,10,0],[18,10,0],
    [0,10,0],[-18,10,0],[-28,10,0],[-28,0,0],[-28,-10,0],[-18,-10,0]];
  const weights = [1,1,1,q,1,q,1,1,1,q,1,q,1];
  let base = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-3,-3], max: [3,3], holes,
    sideTags: { outer: ['South','East','North','West'], holes: [['A1','A2','A3','A4'],['B1','B2','B3','B4']] } }),
  { kind: 'sweep-curve', sketch: 0, mode: 'exact', name: 'Rectangular racetrack', path: { degree: 2,
    knots: [0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,6], controlPoints: reverse ? points.slice().reverse() : points,
    weights: reverse ? weights.slice().reverse() : weights } });
  base = withNode(withNode(base, { kind: 'sketch', profile: 'rectangle', min: [-width/2,y-.5], max: [width/2,y+.5] }),
    { kind: 'extrude', sketch: 2, from: floor, height: roof-floor });
  // Preserve inert authored direct data as in the live MCP document.
  base = { ...base, direct: { sources: { reference: 'preserved' }, objects: [] } };
  return { base, candidate: withNode(base, { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } }) };
}
function proposal(base: StudioDoc): Proposal {
  return { id: 'P1', title: 'Open authored cavity 2', status: 'open', by: { agent: 'chat' }, at: '2026-11-30T00:00:00Z', base: 'test',
    ops: [{ tool: 'run_command', args: { command: 'difference', bodies: ['b1','b3'], expectedRevision: revisionOf(base) } }],
    risk: { level: 'low', features_touched: 1, references_broken: 0, hard_requirements_changed: [], approval: [] }, summary: '1 added' };
}

test('access review binds original walls, exact removed volume and geometrically retained first sealed cavity', () => {
  for (const [width,y,reverse] of [[2,-10,false],[4,-10,false],[2,10,false],[2,-10,true]] as const) {
    const { base, candidate } = fixture(width,y,1.75,3.25,reverse), proposed = proposal(base), before = digestOf([base,candidate]);
    const edit = racetrackAccessProposal(base,proposed);
    assert.ok(edit); assert.equal(edit.revision,digestOf(proposed));
    const reviewed = reviewedRacetrackAccessEvidence(base,candidate,edit);
    assert.ok(reviewed,JSON.stringify({width,y,reverse}));
    const result = reviewed.racetrackAccess;
    assert.deepEqual([result.body,result.feature,result.pair,result.cutter,result.pairFeature,result.cutterFeature],['b4','n4','b1','b3','n1','n3']);
    assert.deepEqual(result.portWallFaces,['n3.side0','n3.side1','n3.side2','n3.side3']);
    assert.deepEqual(result.inspectFaces,result.portWallFaces);
    assert.equal(result.cavityFaces.length,10);
    assert.deepEqual(result.dimensions,{widthMM:width,lengthMM:1,wallDepthMM:1,
      firstAxialIntervalMM:reverse ? [1,2] : [-2,-1],secondAxialIntervalMM:reverse ? [-2,.5] : [-.5,2]});
    near(result.volume.before,25.75*(72+20*Math.PI)); near(result.volume.after,result.volume.before-width);
    near(result.volume.removed,width); near(result.volume.expectedRemoved,width);
    assert.ok(result.maximumGapMM<=1e-7);
    assert.equal(result.retainedFirstCavity.faces.length,10);
    assert.ok(result.retainedFirstCavity.matchedBoundaryEdges>0);
    near(result.retainedFirstCavity.beforeVolumeMM3,4*(72+20*Math.PI));
    near(result.retainedFirstCavity.afterVolumeMM3,result.retainedFirstCavity.beforeVolumeMM3);
    assert.notEqual(result.retainedFirstCavity.sourceSha256,result.retainedFirstCavity.resultSha256);
    for (const name of result.portWallFaces) {
      const face: Brep['faces'][number] | undefined = reviewed.brep.faces.find(face => face.name===name);
      assert.ok(face); assert.equal(faceGeometry(face).kind,'plane');
      assert.equal(face.loops.length,1);
    }
    assert.ok(checkBrep(reviewed.brep,{strict:true}).valid);
    assert.ok(reviewed.brep.coedges.every(use=>use.pcurve));
    assert.equal(digestOf([base,candidate]),before);
  }
});

test('opaque review refuses stale or changed proposals and any unrelated candidate model change', () => {
  const {base,candidate} = fixture(), proposed = proposal(base), edit = racetrackAccessProposal(base,proposed);
  assert.ok(edit);
  assert.equal(reviewedRacetrackAccessEvidence(base,candidate,{...edit}),undefined);
  for(const changed of [base,{...candidate,nextId:99},{...candidate,outputs:{}},{...candidate,parameters:{other:1}},
    {...candidate,direct:undefined},{...candidate,bodies:{b4:{name:'Unrelated'}}},
    {...candidate,nodes:[...base.nodes,{kind:'difference' as const,id:'n4',parent:{node:3,side:'solid' as const},tool:{node:1,side:'solid' as const}}]}])
    assert.equal(reviewedRacetrackAccessEvidence(base,changed,edit),undefined);
  assert.equal(reviewedRacetrackAccessEvidence({...base,direct:undefined},candidate,edit),undefined);
  const args = proposed.ops[0].args!;
  for(const changed of [{...args,bodies:['b3','b1']},{...args,bodies:['b1','b1']},{...args,extra:true},
    {...args,expectedRevision:'stale'},{...args,command:'intersect'}])
    assert.equal(racetrackAccessProposal(base,{...proposed,ops:[{tool:'run_command',args:changed}]}),undefined);
  assert.equal(racetrackAccessProposal(base,{...proposed,status:'accepted'}),undefined);
  assert.equal(racetrackAccessProposal(base,{...proposed,ops:[...proposed.ops,...proposed.ops]}),undefined);
  proposed.title = 'Changed after review';
  assert.equal(reviewedRacetrackAccessEvidence(base,candidate,edit),undefined);
});

test('shallow pockets, contact, either cavity crossing and radial breakouts receive no access evidence', () => {
  for(const [width,y,floor,roof,swap] of [[2,-10,2.25,3.25,false],[2,-10,2,3.25,false],[2,-10,1.75,3,false],
    [2,-10,-1.5,3.25,false],[2,-12,1.75,3.25,false],[2,-10,1.75,3.25,true]] as const) {
    const {base,candidate} = fixture(width,y,floor,roof,false,swap), edit = racetrackAccessProposal(base,proposal(base));
    assert.ok(edit); assert.equal(reviewedRacetrackAccessEvidence(base,candidate,edit),undefined);
  }
});
