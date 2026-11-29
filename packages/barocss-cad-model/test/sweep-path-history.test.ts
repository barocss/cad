import assert from 'node:assert/strict';
import test from 'node:test';
import {checkBrep,evaluateCadPart,faceGeometry,massPropertiesOf} from '@barocss/cad';
import {sweepPathHistoryEdit} from '../src/app/sweepPathHistoryEdit';
import type {Ctx} from '../src/app/commands';
import {emptyDoc,withNode,type StudioDoc,type ModelNode} from '../src/engine/doc';
import {emptyDirect,importSource} from '../src/engine/direct';
import {toPartDocument} from '../src/engine/part';
import {encodeStudioFile,readStudioFile} from '../src/engine/container';
import { proposalIsStale } from '../src/chat/proposals';
import type { Proposal } from '../src/engine/schema/proposals';
import { requirementEvidenceRevision } from '../src/util/digest';
import { revisionOf } from '../src/util/revision';
const source=(x:number,h:number,unit='mm')=>`@model rail { version: 0; length-unit: ${unit}; @curve #line { type: nurbs; degree: 1; knots: [0,0,1,1]; control-points: [[${x},0,0],[${x},0,${h}]]; weights: [1,1]; } }`;
function fixture(){const direct=importSource(importSource(emptyDirect(),source(0,32),'Rail A'),source(30,22),'Rail B');return withNode(withNode({...emptyDoc(),direct},{kind:'sketch',profile:'circle',center:[9,7],radius:3}),{kind:'sweep-curve',sketch:0,name:'Saved A',mode:'exact-straight',path:{degree:1,knots:[0,0,1,1],controlPoints:[[0,0,0],[0,0,32]],weights:[1,1]}});}
const ctx=(doc:StudioDoc):Ctx=>({doc,bodies:[],selection:{bodies:[],faces:[],edges:[]}});
function command(d:StudioDoc){const c=sweepPathHistoryEdit(d,1);assert.ok(c?.build&&c.fields);return c;}
function build(d:StudioDoc,id=d.direct!.objects[1].id){return command(d).build!(ctx(d),{path:id});}
const near=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);
function oracle(d:StudioDoc,x:number,h:number){const outputs=evaluateCadPart(toPartDocument(d)).outputs;assert.equal(outputs.length,1);const out=outputs[0];assert.equal(checkBrep(out.brep,{strict:true}).valid,true);assert.equal(out.brep.bodies.length,1);const mass=massPropertiesOf(out);near(mass.volume,9*Math.PI*h);[x,0,h/2].forEach((v,i)=>near(mass.centroid[i],v));const cylinders=out.brep.faces.map(faceGeometry).filter(g=>g.kind==='cylinder');assert.ok(cylinders.length);for(const c of cylinders){near(c.r,3);near(Math.abs(c.a[2]),1);}for(const p of out.brep.vertices.map(v=>v.point)){near(Math.hypot(p[0]-x,p[1]),3);assert.ok(Math.abs(p[2])<1e-7||Math.abs(p[2]-h)<1e-7);}}
test('path and name copy alone changes native placement and length; source stays untouched through file replay',async()=>{
 const d=fixture(),before=structuredClone(d),next=build(d);oracle(d,0,32);oracle(next,30,22);assert.equal(next.nodes[0],d.nodes[0]);assert.equal(next.direct,d.direct);assert.equal(next.outputs,d.outputs);assert.equal(next.nextId,d.nextId);const n=next.nodes[1],old=d.nodes[1];assert.ok(n.kind==='sweep-curve'&&old.kind==='sweep-curve');assert.deepEqual({...n,name:old.name,path:old.path},old);assert.notEqual(n.path,old.path);assert.deepEqual(d,before);assert.equal(build(d,''),d);
 const open=await readStudioFile(encodeStudioFile(next));assert.ok('doc'in open);assert.deepEqual(open.doc,JSON.parse(JSON.stringify(next)));oracle(open.doc,30,22);
});
test('saved path is independent when its original Direct source later changes',()=>{
 const d=fixture(),a=d.direct!.objects[0];d.direct!.sources[a.source]=source(10,45);const before=structuredClone(d);oracle(d,0,32);assert.equal(build(d,''),d);oracle(build(d),30,22);assert.deepEqual(d,before);
});
test('hidden, trimmed, ambiguous, non-mm candidates are excluded',()=>{
 for(const change of ['hidden','trim','duplicate','unit','metadata','missing']){
  const d=fixture(),b=d.direct!.objects[1];
  if(change==='hidden')b.hidden=true;
  if(change==='trim')b.trims=[];
  if(change==='duplicate')d.direct!.objects.push({...b});
  if(change==='unit')d.direct!.sources[b.source]=source(30,22,'cm');
  if(change==='metadata')Object.assign(b,{transform:{}});
  if(change==='missing')delete d.direct!.sources[b.source];
  const c=command(d),f=c.fields!(ctx(d))[0];assert.ok(f.kind==='choice');assert.equal(f.options.some(o=>o.value===b.id),false,change);assert.throws(()=>c.build!(ctx(d),{path:b.id}));
 }
});
test('captured owner and source revision, unknown choice and invalid original cannot change saved document',()=>{
 const d=fixture(),c=command(d),before=structuredClone(d);assert.throws(()=>c.build!(ctx(structuredClone(d)),{path:''}));assert.throws(()=>c.build!(ctx(d),{path:'missing'}));assert.deepEqual(d,before);d.direct!.objects[1].name='Changed';assert.throws(()=>c.build!(ctx(d),{path:''}));
 const invalid=fixture();const n=invalid.nodes[1];assert.ok(n.kind==='sweep-curve');n.path.controlPoints[1]=[0,0,0];const frozen=structuredClone(invalid);assert.throws(()=>build(invalid));assert.deepEqual(invalid,frozen);
});
test('metadata consumers and nonplain profiles or downstream nodes do not receive the command',()=>{
 const d=fixture(),patch=(i:number,p:object):StudioDoc=>({...d,nodes:d.nodes.map((n,j)=>i===j?{...n,...p} as ModelNode:n)});
 for(const bad of [{...d,instances:[]},{...d,drawing:{} as StudioDoc['drawing']},{...d,nodes:[...d.nodes,d.nodes[0]]},patch(0,{radius:{parameter:'R'}}),patch(0,{association:{}}),patch(0,{plane:{}}),patch(1,{made:{}}),patch(1,{mode:undefined}),patch(1,{routeBundleMember:{}}),patch(1,{id:'n0'})])assert.equal(sweepPathHistoryEdit(bad,1),null);
});
test('structurally safe nonstraight and zero-length curves stay selectable but native preview refuses without mutation',()=>{
 for(const text of [source(30,0),`@model bent { version: 0; length-unit: mm; @curve #line { type: nurbs; degree: 2; knots: [0,0,0,1,1,1]; control-points: [[30,0,0],[35,0,11],[30,0,22]]; weights: [1,1,1]; } }`]){
  const d=fixture(),b=d.direct!.objects[1];d.direct!.sources[b.source]=text;const before=structuredClone(d),c=command(d),f=c.fields!(ctx(d))[0];
  assert.ok(f.kind==='choice');assert.ok(f.options.some(o=>o.value===b.id));assert.throws(()=>c.build!(ctx(d),{path:b.id}));assert.deepEqual(d,before);
 }
});

function racetrackPath(x: number, radius = 10, endZ = 0, offset: [number, number, number] = [0, 0, 0]) {
  const q = Math.SQRT1_2;
  const points = [[-x, -radius, 0], [0, -radius, 0], [x, -radius, 0], [x + radius, -radius, 0],
    [x + radius, 0, 0], [x + radius, radius, 0], [x, radius, 0], [0, radius, 0], [-x, radius, 0],
    [-x - radius, radius, 0], [-x - radius, 0, 0], [-x - radius, -radius, 0], [-x, -radius, endZ]];
  return { degree: 2, knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 6],
    weights: [1, 1, 1, q, 1, q, 1, 1, 1, q, 1, q, 1],
    controlPoints: points.map(([a, b, c]): [number, number, number] => [a + offset[0], b + offset[1], c + offset[2]]) };
}
const track = ({ knots, weights, controlPoints }: ReturnType<typeof racetrackPath>) =>
  `@model track { version: 0; length-unit: mm; @curve #rail { type: nurbs; degree: 2;
  knots: ${JSON.stringify(knots)}; control-points: ${JSON.stringify(controlPoints)}; weights: ${JSON.stringify(weights)}; } }`;

test('exact racetrack replacement copies an admitted rail and refuses an open candidate without changing the original', () => {
 const direct = importSource(importSource(importSource(emptyDirect(), track(racetrackPath(18)), 'Long track'),
  track(racetrackPath(15, 10, .1)), 'Open track'), source(0,32), 'Line');
 const d = withNode(withNode({...emptyDoc(),direct},{kind:'sketch',profile:'circle',center:[0,0],radius:2}),
  {kind:'sweep-curve',sketch:0,name:'Short track',mode:'exact',path:racetrackPath(15)});
 const before = structuredClone(d), edit = command(d);
 const field = edit.fields!(ctx(d))[0];
 assert.ok(field.kind === 'choice');
 assert.deepEqual(field.options.slice(1).map(option=>option.value), [direct.objects[0].id,direct.objects[1].id]);
 assert.throws(() => edit.build!(ctx(d), {path:direct.objects[1].id}), /racetrack sweep needs two equal parallel lines/);
 const next = edit.build!(ctx(d), {path:direct.objects[0].id});
 assert.deepEqual(next.nodes[1], {...d.nodes[1],path:racetrackPath(18),name:direct.objects[0].name});
 assert.deepEqual(d,before);
 assert.equal(next.direct,d.direct);
 const [native] = evaluateCadPart(toPartDocument(next)).outputs;
 near(massPropertiesOf(native).volume, 4*Math.PI*(72+20*Math.PI));
 assert.equal(checkBrep(native.brep,{strict:true}).topology[0].genus,1);
});

test('annular racetrack replacement preserves the bore and previous approvals and stales open proposals', async () => {
  const offset: [number, number, number] = [50, -20, 7];
  const original = racetrackPath(18), replacement = racetrackPath(23, 13, 0, offset);
  const candidates = [original, replacement, racetrackPath(18, 10, .05), racetrackPath(18, 1.75)];
  const direct = candidates.reduce((state, path, index) => importSource(state, track(path), `Rail ${index}`), emptyDirect());
  const part = withNode(withNode({ ...emptyDoc(), parameters: { BoreRadius: 1.5 }, direct }, {
    kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2,
    holes: [[{ kind: 'arc', start: [{ parameter: 'BoreRadius' }, 0], center: [0, 0], direction: 'cw' }]],
  }), { kind: 'sweep-curve', sketch: 0, name: direct.objects[0].name, mode: 'exact', path: original });
  const proposal: Proposal = {
    id: 'P2', title: 'Change bore radius', status: 'open', by: { agent: 'chat' }, at: '2026-11-29T00:00:00Z', base: 'test',
    base_evidence_revision: requirementEvidenceRevision(part), ops: [{ tool: 'set_parameters', args: { set: { BoreRadius: 1.25 } } }],
    risk: { level: 'medium', features_touched: 0, references_broken: 0, hard_requirements_changed: [], approval: [] }, summary: 'Change bore radius',
  };
  const accepted: Proposal = { ...proposal, id: 'P1', status: 'accepted', decided: { by: 'user', at: proposal.at, model_hash: 'original' } };
  const doc: StudioDoc = { ...part, proposals: [accepted, proposal],
    history: [{ id: 'H1', at: proposal.at, kind: 'accept', by: { agent: 'user' }, proposal: 'P1', model_hash: 'original' }] };
  const before = structuredClone(doc), edit = command(doc);
  assert.equal(proposalIsStale(proposal, requirementEvidenceRevision(doc)), false);
  assert.equal(edit.build!(ctx(doc), { path: direct.objects[0].id }), doc);
  assert.throws(() => edit.build!(ctx(doc), { path: direct.objects[2].id }), /racetrack sweep needs two equal parallel lines/);
  assert.throws(() => edit.build!(ctx(doc), { path: direct.objects[3].id }), /positive radial clearance/);
  const updated = edit.build!(ctx(doc), { path: direct.objects[1].id });
  assert.deepEqual(doc, before);
  assert.equal(updated.parameters, doc.parameters);
  assert.equal(updated.direct, doc.direct);
  assert.equal(updated.nodes[0], doc.nodes[0]);
  assert.equal(updated.history, doc.history);
  assert.equal(updated.proposals, doc.proposals);
  assert.deepEqual(updated.nodes[1], { ...doc.nodes[1], name: direct.objects[1].name, path: replacement });
  assert.notEqual(revisionOf(updated), revisionOf(doc));
  assert.equal(proposalIsStale(proposal, requirementEvidenceRevision(updated)), true);
  assert.throws(() => edit.build!(ctx(updated), { path: direct.objects[0].id }), /Open the current Sweep/);

  const reopened = await readStudioFile(encodeStudioFile(updated));
  assert.ok('doc' in reopened);
  assert.deepEqual(reopened.doc, updated);
  const [native] = evaluateCadPart(toPartDocument(reopened.doc)).outputs;
  const check = checkBrep(native.brep, { strict: true });
  assert.equal(check.valid, true);
  assert.equal(check.topology[0].genus, 2);
  assert.deepEqual(check.counts, { bodies: 1, shells: 2, faces: 16, loops: 16, coedges: 64, edges: 32, vertices: 16 });
  assert.ok(native.brep.coedges.every(use => use.pcurve));
  const props = massPropertiesOf(native);
  near(props.volume, 1.75 * Math.PI * (92 + 26 * Math.PI));
  offset.forEach((value, index) => near(props.centroid[index], value));
});
