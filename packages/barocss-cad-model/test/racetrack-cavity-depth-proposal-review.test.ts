import assert from 'node:assert/strict';
import test from 'node:test';
import { faceGeometry, type Brep } from '@barocss/cad';
import { pairedRacetrackCavityDepthField } from '../src/app/rectangularSweepCavityEdit';
import { racetrackCavityDepthProposal, reviewedRacetrackCavityDepthEvidence } from '../src/chat/racetrackCavityDepthProposalReview';
import { measurePairedRacetrackCavity } from '../src/chat/racetrackPairedCavityEvidence';
import { emptyDoc, withNode, type DocPlane, type SketchNode } from '../src/engine/doc';
import type { Proposal } from '../src/engine/schema/proposals';
import { dot, type Vec3 } from '../src/engine/vec3';
import { digestOf } from '../src/util/digest';
import { revisionOf } from '../src/util/revision';

type Rectangle = Extract<SketchNode, { profile: 'rectangle' }>;
const q = Math.SQRT1_2;
const rail: Vec3[] = [[-18,-10,0],[0,-10,0],[18,-10,0],[28,-10,0],[28,0,0],[28,10,0],[18,10,0],
  [0,10,0],[-18,10,0],[-28,10,0],[-28,0,0],[-28,-10,0],[-18,-10,0]];
const near = (a: number, b: number, tolerance = 1e-7) => assert.ok(Math.abs(a - b) <= tolerance, `${a} differs from ${b}`);

function fixture(radialX = true, sign = 1, swap = false, reverse = false, gauge = 1, depth = 2.5) {
  const corners = (half: number, low: number, high: number) => {
    const points = [[-half,low],[half,low],[half,high],[-half,high]];
    return (reverse ? points.reverse() : points).map(([r,z]) => ({ kind: 'line' as const,
      start: (radialX ? [4 + sign*r,7 + sign*z] : [4 - sign*z,7 + sign*r]) as [number,number] }));
  };
  const holes = [corners(2,-2,-1),corners(1.25,0,2)];
  if (swap) holes.reverse();
  const plane: DocPlane = { origin:[1,2,3], normal:[1,0,0], xAxis: radialX ? [0,sign,0] : [0,0,-sign] };
  const base = withNode(withNode(emptyDoc(), { kind:'sketch',profile:'rectangle', min:[1,4],max:[7,10],plane,holes,
    sideTags: { outer:['a','b','c','d'],holes:[['e','f','g','h'],['i','j','k','l']] } }),
  {kind:'sweep-curve',sketch:0,name:'Racetrack',mode:'exact',path:{degree:2,controlPoints:rail,
    knots:[-2,-2,-2,-1,-1,.2,.2,.7,.7,2,2,4,4,7,7,7],weights:[1,1,1,q,1,q,1,1,1,q,1,q,1].map(w => gauge*w)}});
  const proposal: Proposal = { id:'P1',title:'Deepen cavity 2',status:'open',by:{agent:'chat'},at:'2026-11-30T00:00:00Z',base:'test',
    ops:[{tool:'edit_feature',args:{index:1,expectedRevision:revisionOf(base),values:{cavity2AxialDepth:depth}}}],
    risk:{level:'low',features_touched:1,references_broken:0,hard_requirements_changed:[],approval:['Sweep cavity depth']},summary:'Deepen cavity 2' };
  const field = pairedRacetrackCavityDepthField(base.nodes,1);
  assert.ok(field?.kind === 'number');
  return {base,candidate:{...base,nodes:field.set(base.nodes,depth)},proposal};
}

test('native paired depth binds signed roll, authored cavity order, winding and global path gauge', () => {
  for (const radialX of [true,false]) for (const sign of [-1,1]) for (const swap of [false,true]) {
    const {base,candidate,proposal} = fixture(radialX,sign,swap,sign<0,3,swap ? 1.5 : 2.5);
    const original = digestOf([base,candidate]), edit = racetrackCavityDepthProposal(base,proposal);
    assert.ok(edit);
    assert.equal(edit.revision,digestOf(proposal));
    const evidence = reviewedRacetrackCavityDepthEvidence(base,candidate,edit);
    assert.ok(evidence,JSON.stringify({radialX,sign,swap}));
    const {before,after,railLengthMM,cavityFaces,inspectFaces,movedWallFaces,exteriorBoundsMM,exteriorSha256,firstCavitySha256} = evidence.racetrackCavityDepthEdit;
    near(railLengthMM,72+20*Math.PI);
    assert.deepEqual(exteriorBoundsMM,{min:[-31,-13,-3],max:[31,13,3]});
    assert.deepEqual(before.firstAxialIntervalMM,swap ? [0,2] : [-2,-1]);
    assert.deepEqual(before.secondAxialIntervalMM,swap ? [-2,-1] : [0,2]);
    assert.deepEqual(after.secondAxialIntervalMM,swap ? [-2,-.5] : [-.5,2]);
    assert.deepEqual([before.cavityDepthMM,after.cavityDepthMM,before.axialWebMM,after.axialWebMM],swap ? [1,1.5,1,.5] : [2,2.5,1,.5]);
    assert.match(exteriorSha256,/^[a-f0-9]{64}$/); assert.match(firstCavitySha256,/^[a-f0-9]{64}$/);
    assert.equal(cavityFaces.length,16); assert.equal(inspectFaces.length,12); assert.equal(movedWallFaces.length,4);
    assert.ok(inspectFaces.every(name => cavityFaces.includes(name)));
    for (const name of movedWallFaces) {
      assert.ok(inspectFaces.includes(name));
      const face: Brep['faces'][number] | undefined = evidence.brep.faces.find(face => face.name===name);
      assert.ok(face);
      const geometry = faceGeometry(face);
      assert.equal(geometry.kind,'plane');
      if (geometry.kind !== 'plane') throw new Error('Expected axial wall');
      near(dot(geometry.o,edit.frame.binormal),-.5);
      near(dot(geometry.n,edit.frame.binormal),swap ? -1 : 1);
    }
    for (const [state,depth] of [[before,swap ? 1 : 2],[after,swap ? 1.5 : 2.5]] as const) {
      near(state.signedShellVolumeMM3.exterior,36*railLengthMM);
      near(state.signedShellVolumeMM3.firstCavity,-(swap ? 5 : 4)*railLengthMM);
      near(state.signedShellVolumeMM3.secondCavity,-(swap ? 4 : 2.5)*depth*railLengthMM);
      near(state.materialVolumeMM3,(36-(swap ? 5 : 4)-(swap ? 4 : 2.5)*depth)*railLengthMM);
    }
    assert.equal(digestOf([base,candidate]),original);
  }
});

test('review binds the original operation, expected revision and exact candidate without mutating the source', () => {
  const {base,candidate,proposal} = fixture(), edit = racetrackCavityDepthProposal(base,proposal);
  assert.ok(edit);
  const source = digestOf([base,candidate]);
  for (const modified of [base,{...candidate,outputs:{}},{...candidate,parameters:{spare:1}},
    {...candidate,bodies:{unrelated:{name:'Changed'}}},{...candidate,direct:{sources:{},objects:[]}},
    {...candidate,nodes:[candidate.nodes[0],{...candidate.nodes[1],name:'Renamed'}]}])
    assert.equal(reviewedRacetrackCavityDepthEvidence(base,modified,edit),undefined);
  for (const changed of [{...edit},{...edit,frame:{...edit.frame,bendRadius:11}},{...edit,depth:3},{...edit,revision:'0'.repeat(64)}])
    assert.equal(reviewedRacetrackCavityDepthEvidence(base,candidate,changed),undefined);
  const depth = edit.depth;
  edit.depth = 3;
  assert.equal(reviewedRacetrackCavityDepthEvidence(base,candidate,edit),undefined);
  edit.depth = depth;
  const title = proposal.title;
  proposal.title = 'Tampered';
  assert.equal(reviewedRacetrackCavityDepthEvidence(base,candidate,edit),undefined);
  proposal.title = title;
  assert.equal(reviewedRacetrackCavityDepthEvidence({...base,parameters:{changed:1}},candidate,edit),undefined);
  const args = proposal.ops[0].args!;
  for (const next of [{...args,expectedRevision:'0'.repeat(16)},{...args,extra:true},{...args,values:{cavity2AxialDepth:2.5,cavityWidth:3}},
    {...args,values:{cavity2AxialDepth:2}},{...args,expectedRevision:undefined}])
    assert.equal(racetrackCavityDepthProposal(base,{...proposal,ops:[{tool:'edit_feature',args:next}]}),undefined);
  assert.equal(racetrackCavityDepthProposal(base,{...proposal,status:'accepted'}),undefined);
  assert.equal(racetrackCavityDepthProposal(base,{...proposal,ops:[...proposal.ops,...proposal.ops]}),undefined);
  assert.equal(digestOf([base,candidate]),source);
  assert.ok(reviewedRacetrackCavityDepthEvidence(base,candidate,edit));
});

test('native refusal and a non-axial sketch split cannot receive depth evidence', () => {
  const {base,proposal} = fixture();
  const contact = {...proposal,ops:[{tool:'edit_feature',args:{...proposal.ops[0].args,values:{cavity2AxialDepth:3}}}]};
  const edit = racetrackCavityDepthProposal(base,contact);
  assert.ok(edit);
  assert.equal(reviewedRacetrackCavityDepthEvidence(base,{...base,nodes:edit.nodes},edit),undefined);
  const sketch = base.nodes[0] as Rectangle;
  const radialSplit = {...base,nodes:[{...sketch,plane:{origin:[1,2,3],normal:[1,0,0],xAxis:[0,0,1]}},base.nodes[1]]} as typeof base;
  const wrongProposal = {...proposal,ops:[{tool:'edit_feature',args:{...proposal.ops[0].args,expectedRevision:revisionOf(radialSplit)}}]};
  const wrongEdit = racetrackCavityDepthProposal(radialSplit,wrongProposal);
  assert.ok(wrongEdit);
  assert.equal(reviewedRacetrackCavityDepthEvidence(radialSplit,{...radialSplit,nodes:wrongEdit.nodes},wrongEdit),undefined);
  assert.equal(measurePairedRacetrackCavity(base,edit.body,'unrelated',edit.frame,edit.profile),undefined);
  assert.equal(measurePairedRacetrackCavity(base,'unrelated',edit.feature,edit.frame,edit.profile),undefined);
  assert.equal(measurePairedRacetrackCavity(base,edit.body,edit.feature,{...edit.frame,bendRadius:11},edit.profile),undefined);
});

test('large thin covers and web retain independent material volume and positive clearance', () => {
  const {base: source,proposal: originalProposal} = fixture(), wall = 2 ** -18;
  const hole = (low: number,high: number) => [[-1300+wall,low],[1300-wall,low],[1300-wall,high],[-1300+wall,high]]
    .map(point => ({kind:'line' as const,start:point as [number,number]}));
  const sketch = source.nodes[0] as Rectangle, sweep = source.nodes[1];
  assert.equal(sweep.kind,'sweep-curve');
  if (sweep.kind !== 'sweep-curve') throw new Error('Expected Sweep');
  const path: Vec3[] = [[-900,-3000,0],[0,-3000,0],[900,-3000,0],[3900,-3000,0],[3900,0,0],[3900,3000,0],
    [900,3000,0],[0,3000,0],[-900,3000,0],[-3900,3000,0],[-3900,0,0],[-3900,-3000,0],[-900,-3000,0]];
  const base = {...source,nodes:[{...sketch,min:[-1300,-2200],max:[1300,2200],
    holes:[hole(-2200+wall,-200),hole(-200+wall,2200-wall)]},{...sweep,path:{...sweep.path,controlPoints:path}}]} as typeof source;
  const depth = 2400 - 1.5*wall;
  const proposal = {...originalProposal,ops:[{tool:'edit_feature',args:{index:1,expectedRevision:revisionOf(base),values:{cavity2AxialDepth:depth}}}]};
  const edit = racetrackCavityDepthProposal(base,proposal);
  assert.ok(edit);
  const result = reviewedRacetrackCavityDepthEvidence(base,{...base,nodes:edit.nodes},edit);
  assert.ok(result);
  const {after,railLengthMM} = result.racetrackCavityDepthEdit;
  near(after.axialWebMM,wall/2,1e-10);
  near(after.cavityDepthMM,depth,1e-10);
  const area = 2600*2.5*wall + 2*wall*(4400-2.5*wall);
  near(after.materialVolumeMM3,area*railLengthMM,.01);
});
