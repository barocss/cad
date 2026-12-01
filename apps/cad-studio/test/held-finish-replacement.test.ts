import test from 'node:test';
import assert from 'node:assert/strict';
import { rectanglePart, withNode } from '@barocss/cad-model/engine/doc';
import { evaluatePart } from '@barocss/cad-model/engine/evaluate';
import type { DisplayEdge } from '@barocss/cad-model/engine/mesh';
import { toSig } from '@barocss/cad-model/engine/references';
import { signaturesOf } from '@barocss/cad-model/engine/rematch';
import { heldFinishGroupProblems, heldFinishPassthroughBody, heldFinishRadiusText, heldFinishCandidate, heldFinishProblem, heldFinishReplaceable,
 heldFinishReplacement, replaceHeldFinishGroup, type HeldFinish } from '../src/state/heldFinishReplacement';
import { heldChamferThroughHole, heldPairedFilletThroughHole, parentChamferEdge, parentPairedFilletEdge } from '@barocss/cad-model/engine/heldChamferThroughHole';
const finish:Extract<HeldFinish,{kind:'fillet'}> & { radius: number }={id:'repair',kind:'fillet',parent:{node:1,side:'solid'},edges:['missing'],radius:1,held:'missing edge',suppressed:true,radii:[{at:[0,0,0],radius:1,atEnd:true},{at:[10,0,0],radius:3,atEnd:true}]};
const edge:DisplayEdge={index:0,faces:[0,1],a:[0,20,10],b:[30,20,10],straight:true,axis:'x',names:['new-edge'],nativeLine:true};
const sig={k:'curve' as const,p:[15,20,10] as [number,number,number],s:30};
const doc=withNode(rectanglePart(30,20,10),finish);
test('explicit replacement preserves radius values and feature identity and assigns candidate endpoint order atomically',()=>{
 const before=structuredClone(doc), result=heldFinishReplacement(doc,2,edge,[edge],sig);assert.ok(result);
 const changed=result.nodes[2];assert.equal(changed.kind,'fillet');if(changed.kind!=='fillet')return;
 assert.equal(changed.id,doc.nodes[2].id);assert.equal(changed.parent,finish.parent);assert.equal(changed.radius,1);
 assert.deepEqual(changed.radii,finish.radii!.map((point,i)=>({...point,at:i?edge.b:edge.a})));
 assert.equal(changed.held,undefined);assert.equal(changed.suppressed,undefined);assert.deepEqual(changed.edges,['new-edge']);assert.equal(changed.sigs?.['new-edge'],sig);
 assert.equal(result.nodes[0],doc.nodes[0]);assert.equal(result.outputs,doc.outputs);assert.deepEqual(doc,before);
 const reverse={...edge,a:edge.b,b:edge.a};const candidate=heldFinishCandidate(finish,reverse,[reverse]);assert.ok('endpoints'in candidate);if('endpoints'in candidate)assert.deepEqual(candidate.endpoints,{start:edge.b,end:edge.a});
});
test('unshaped two-end laws require valid values or resolvable parameters and terminal replacement',()=>{
 assert.ok(heldFinishReplaceable(finish));
 const cases:HeldFinish[]=[{...finish,held:undefined},{...finish,edges:['a','b']},{...finish,section:{kind:'conic',rho:0.5}},{...finish,radius:{parameter:'R'}},{...finish,radii:[]},{...finish,radii:[finish.radii![0]]},{...finish,radii:finish.radii!.map(p=>({...p,atEnd:undefined}))},{...finish,radii:finish.radii!.map(p=>({...p,fraction:0.5}))},{...finish,radii:finish.radii!.map(p=>({...p,radius:{parameter:'R'}}))},{...finish,radii:finish.radii!.map(p=>({...p,radius:NaN}))},{...finish,radii:finish.radii!.map(p=>({...p,radius:0}))},{...finish,radii:finish.radii!.map(p=>({...p,at:[0,0,0]}))}];
 for(const item of cases)assert.equal(heldFinishReplaceable(item),false);
 assert.equal(heldFinishReplacement({...doc,nodes:[...doc.nodes,doc.nodes[0]]},2,edge,[edge],sig),null);
});
test('varying candidates require unique exact unmerged straight finite distinct endpoints',()=>{
 for(const candidate of [{...edge,nativeLine:undefined},{...edge,names:['a','b']},{...edge,names:['a+b']},{...edge,a:[NaN,0,0] as [number,number,number]},{...edge,b:edge.a}])assert.ok('error'in heldFinishCandidate(finish,candidate,[candidate]));
 assert.ok('error'in heldFinishCandidate(finish,edge,[edge,{...edge,index:1}]));
 assert.ok('error'in heldFinishCandidate(finish,{...edge},[edge]));
 assert.ok('error'in heldFinishCandidate(finish,undefined,[edge]));
 const nativeFinish={...edge,nativeLine:undefined,nativeFinishLine:true as const};assert.ok('name'in heldFinishCandidate(finish,nativeFinish,[nativeFinish]));
});
test('constant fillet and chamfer keep their existing unconstrained edge replacement behavior',()=>{
 const constant={...finish,radii:undefined}, curved={...edge,nativeLine:undefined,straight:false};
 for(const node of [constant,{id:'chamfer',kind:'chamfer' as const,parent:finish.parent,edges:['missing'],distance:2,held:'missing edge'}]){
  assert.ok(heldFinishReplaceable(node));const source=withNode(rectanglePart(30,20,10),node),next=heldFinishReplacement(source,2,curved,[curved],sig);assert.ok(next);assert.equal(next.nodes[2].kind,node.kind);assert.ok('edges'in next.nodes[2]);if('edges'in next.nodes[2])assert.deepEqual(next.nodes[2].edges,['new-edge']);
 }
});

test('a through Hole leaves a complete original top edge available for the held Chamfer', () => {
 const stock = rectanglePart(60, 40, 10);
 const chamfer = withNode(stock, {
  kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: ['retired'], distance: 3,
  held: 'Missing Chamfer edge', suppressed: true, sigs: { retired: { k: 'line', p: [30, -4, 10], d: [1, 0, 0], s: 60 } },
 });
 const hole = { kind: 'hole', parent: { node: 2, side: 'solid' }, face: 'n1.top', center: [20, 20], radius: 2 } as const;
 const through = (center: [number, number]) => withNode(chamfer, { ...hole, center });
 const doc = through([20, 20]);
 const before = evaluatePart(stock, 1), held = evaluatePart(doc, 2);
 assert.ok(before.ok && held.ok);
 const [parent] = before.bodies, [visible] = held.bodies;
 const scope = heldChamferThroughHole(doc, 2, held.bodies);
 assert.ok(scope);
 const edge = visible.mesh.edges.find(edge => edge.nativeLine && edge.a[1] === 0 && edge.b[1] === 0 && edge.a[2] === 10 && edge.b[2] === 10);
 assert.ok(edge);
 const original = parent.mesh.edges.find(item => item.names[0] === edge.names[0]);
 assert.ok(original);
 assert.equal(parentChamferEdge(scope, parent, edge), original);
 assert.equal(parentChamferEdge(scope, parent, visible.mesh.edges.find(edge => edge.nativeCircle)), undefined);

 const using = (changed: DisplayEdge, extra: DisplayEdge[] = []) => {
  const edges = visible.mesh.edges.map(item => item === edge ? changed : item).concat(extra);
  return { ...scope, body: { ...visible, mesh: { ...visible.mesh, edges } } };
 };
 const reversed = { ...edge, a: edge.b, b: edge.a };
 assert.equal(parentChamferEdge(using(reversed), parent, reversed), original);
 const shortened: DisplayEdge = { ...edge, a: [edge.a[0] + Math.sign(edge.b[0] - edge.a[0]) * 1e-8, edge.a[1], edge.a[2]] };
 assert.equal(parentChamferEdge(using(shortened), parent, shortened), undefined);
 assert.equal(parentChamferEdge(using(edge, [{ ...edge }]), parent, edge), undefined);

 const close = through([20, 4]), closeResult = evaluatePart(close, 3);
 assert.ok(closeResult.ok);
 const closeScope = heldChamferThroughHole(close, 2, closeResult.bodies);
 assert.ok(closeScope);
 const closeEdge = closeScope.body.mesh.edges.find(item => item.names[0] === edge.names[0]);
 assert.ok(closeEdge?.nativeLine);
 assert.equal(parentChamferEdge(closeScope, parent, closeEdge), undefined);
 assert.equal(heldChamferThroughHole(withNode(chamfer, { ...hole, center: [20, 20], depth: 2 }), 2, held.bodies), undefined);
});

test('paired Constant Fillet replaces only the held slot and its signature', () => {
 const stock = rectanglePart(30, 20, 10);
 const evaluated = evaluatePart(stock, 1);
 assert.ok(evaluated.ok);
 const [body] = evaluated.bodies;
 const edges = body.mesh.edges;
 const [retained, missing, picked] = edges.filter(edge => edge.nativeLine && edge.names.length === 1);
 const [keep, old, next] = [retained, missing, picked].map(edge => edge.names[0]);
 const signatures = signaturesOf(body).edges;
 const saved = { [keep]: toSig(signatures.get(keep)!), [old]: toSig(signatures.get(old)!) };
 const problem = { index: 1, where: 'feature 2', node: 2, name: old, candidates: [next] };
 for (const names of [[keep, old], [old, keep]]) {
  const node = { ...finish, radii: undefined, edges: names, sigs: saved };
  const source = withNode(stock, node);
  assert.equal(heldFinishProblem(source, 2, [problem], body), problem);
  assert.equal(heldFinishProblem(source, 2, [problem, { ...problem, name: keep }], body), undefined);
  const stale = withNode(stock, { ...node, sigs: { ...saved, [keep]: { ...saved[keep], s: 99 } } });
  assert.equal(heldFinishProblem(stale, 2, [problem], body), undefined);
  assert.equal(heldFinishProblem({ ...source, nodes: [...source.nodes, stock.nodes[0]] }, 2, [problem], body), undefined);
  assert.ok('error' in heldFinishCandidate(node, retained, edges, {}, old));
  assert.ok('error' in heldFinishCandidate(node, picked, [...edges, { ...picked }], {}, old));
  const result = heldFinishReplacement(source, 2, picked, edges, toSig(signatures.get(next)!), old);
  assert.ok(result);
  const changed = result.nodes[2];
  assert.ok(changed.kind === 'fillet');
  assert.deepEqual(changed.edges, names.map(name => name === old ? next : name));
  assert.equal(changed.sigs?.[keep], saved[keep]);
  assert.deepEqual(changed.sigs?.[next], toSig(signatures.get(next)!));
  assert.equal(changed.sigs?.[old], undefined);
  assert.equal(changed.held, undefined);
  assert.equal(changed.suppressed, undefined);
  assert.deepEqual(source.nodes[2], node);
 }
});

for (const kind of ['fillet', 'chamfer'] as const) test(`both unresolved ${kind} slots accept crossed aliases in one replacement and refuse duplicates`, () => {
 const stock = rectanglePart(30, 20, 10);
 const evaluated = evaluatePart(stock, 1);
 assert.ok(evaluated.ok);
 const [body] = evaluated.bodies;
 const [first, second] = body.mesh.edges.filter(edge => edge.nativeLine && edge.nativeJoint && edge.names.length === 1);
 const [a, b] = [first.names[0], second.names[0]];
 const signatures = signaturesOf(body).edges;
 const liveA = toSig(signatures.get(a)!), liveB = toSig(signatures.get(b)!);
 const stale = { edges: [a, b], sigs: { [a]: { ...liveA, s: 99 }, [b]: { ...liveB, s: 98 } } };
 const node: HeldFinish = kind === 'fillet' ? { ...finish, ...stale, radii: undefined }
  : { id: finish.id, kind, parent: finish.parent, distance: { parameter: 'Bevel' },
   held: finish.held, suppressed: finish.suppressed, ...stale };
 const source = withNode({ ...stock, parameters: { ...stock.parameters, Bevel: 2 } }, node);
 const problems = [b, a].map((name, index) => ({ index, name, where: 'feature 2', node: 2, candidates: [] }));
 assert.deepEqual(heldFinishGroupProblems(source, 2, problems)?.map(problem => problem.name), [a, b]);
 if (kind === 'chamfer') {
  assert.equal(heldFinishGroupProblems({ ...source, parameters: {} }, 2, problems), undefined);
  assert.equal(heldFinishProblem(source, 2, problems.slice(0, 1), body), undefined);
 }
 assert.equal(heldFinishGroupProblems({ ...source, nodes: [...source.nodes, stock.nodes[0]] }, 2, problems), undefined);
 assert.equal(replaceHeldFinishGroup(source, 2, problems, body, [first, first]), null);
 assert.equal(replaceHeldFinishGroup(source, 2, problems.slice(0, 1), body, [first, second]), null);
 assert.equal(replaceHeldFinishGroup(source, 2, problems, body, [first, undefined]), null);
 assert.equal(replaceHeldFinishGroup(source, 2, problems, body, [first, { ...second }]), null);
 const result = replaceHeldFinishGroup(source, 2, problems, body, [second, first]);
 assert.ok(result);
 const changed = result.nodes[2];
 assert.equal(changed.kind, kind);
 assert.ok(changed.kind === 'chamfer' || changed.kind === 'fillet');
 if (changed.kind === 'chamfer') assert.deepEqual(changed.distance, { parameter: 'Bevel' });
 assert.deepEqual(changed.edges, [b, a]);
 assert.deepEqual(changed.sigs, { [a]: liveA, [b]: liveB });
 assert.equal(changed.held, undefined);
 assert.equal(changed.suppressed, undefined);
 assert.deepEqual(source.nodes[2], node);
});

for (const kind of ['chamfer', 'fillet'] as const) test(`three held ${kind} slots require complete distinct native picks on the terminal source`, () => {
 const stock = rectanglePart(30, 20, 10);
 const evaluated = evaluatePart(stock, 1);
 assert.ok(evaluated.ok);
 const [body] = evaluated.bodies;
 const [first, second, third, fourth] = body.mesh.edges.filter(edge => edge.nativeLine && edge.nativeJoint && edge.names.length === 1);
 const [a, b, c, d] = [first, second, third, fourth].map(edge => edge.names[0]);
 const signatures = signaturesOf(body).edges;
 const live = (name: string) => toSig(signatures.get(name)!);
 const sigs = Object.fromEntries([a, b, c].map(name => [name, { ...live(name), s: live(name).s + 100 }]));
 const size = { parameter: 'FinishSize' };
 const node: HeldFinish = {
  id: finish.id, parent: finish.parent, edges: [a, b, c], sigs, held: finish.held, suppressed: true,
  ...(kind === 'fillet' ? { kind, radius: size } : { kind, distance: size }),
 };
 const source = withNode({ ...stock, parameters: { FinishSize: 2 } }, node);
 const before = structuredClone(source);
 const problems = [c, a, b].map((name, index) => ({ index, name, where: 'feature 2', node: 2, candidates: [] }));
 assert.deepEqual(heldFinishGroupProblems(source, 2, problems), [problems[1], problems[2], problems[0]]);
 assert.equal(heldFinishGroupProblems(source, 2, [problems[0], problems[1], { ...problems[2], index: 0 }]), undefined);
 assert.equal(heldFinishGroupProblems(source, 2, problems.slice(1)), undefined);
 assert.equal(heldFinishGroupProblems(withNode(stock, { ...finish, edges: node.edges, sigs }), 2, problems), undefined);
 assert.equal(heldFinishGroupProblems({ ...source, parameters: {} }, 2, problems), undefined);
 assert.equal(heldFinishProblem(source, 2, [problems[1]], body), undefined);
 assert.equal(heldFinishReplacement(source, 2, fourth, body.mesh.edges, live(d), a), null);
 assert.equal(heldFinishGroupProblems(withNode(stock, { ...node, edges: [a, b, c, d] }), 2, problems), undefined);
 assert.equal(heldFinishGroupProblems({ ...source, nodes: [...source.nodes, stock.nodes[0]] }, 2, problems), undefined);
 for (const picks of [[third, second], [third, second, undefined], [third, second, third], [third, second, { ...fourth }]]) {
  assert.equal(replaceHeldFinishGroup(source, 2, problems, body, picks), null);
 }
 const accepted = replaceHeldFinishGroup(source, 2, problems, body, [third, second, fourth]);
 assert.ok(accepted);
 const changed = accepted.nodes[2];
 assert.ok(changed.kind === 'chamfer' || changed.kind === 'fillet');
 assert.equal(changed.kind, kind);
 assert.deepEqual(changed.edges, [c, b, d]);
 assert.deepEqual(changed.sigs, { [c]: live(c), [b]: live(b), [d]: live(d) });
 assert.deepEqual(changed.kind === 'fillet' ? changed.radius : changed.distance, size);
 assert.equal(changed.held, undefined);
 assert.equal(changed.suppressed, undefined);
 assert.deepEqual(source, before);
});

test('one and two interior positions reassign along candidate direction without changing the authored law',()=>{
 for(const fractions of [[0.12345678912345678],[0.25,0.75]])for(const reverse of [false,true]){
  const controls=[finish.radii![0],...fractions.map(fraction=>({at:[fraction*10,0,0] as [number,number,number],radius:2,fraction})),finish.radii![1]];
  const node={...finish,radii:controls},source=withNode(rectanglePart(30,20,10),node),before=structuredClone(source),selected=reverse?{...edge,a:edge.b,b:edge.a}:edge;
  assert.ok(heldFinishReplaceable(node));const candidate=heldFinishCandidate(node,selected,[selected]);assert.ok('endpoints'in candidate);if(!('endpoints'in candidate))return;
  assert.deepEqual(candidate.endpoints!.stations,fractions.map((fraction,i)=>({label:fractions.length===1?'Interior':`Interior ${i+1}`,fraction,at:selected.a.map((v,k)=>v+(selected.b[k]-v)*fraction)})));
  const next=heldFinishReplacement(source,2,selected,[selected],sig);assert.ok(next);const changed=next.nodes[2];assert.equal(changed.kind,'fillet');if(changed.kind!=='fillet')return;
  assert.deepEqual(changed.radii!.map(p=>p.radius),controls.map(p=>p.radius));assert.deepEqual(changed.radii!.map(p=>p.fraction),controls.map(p=>p.fraction));
  assert.deepEqual(changed.radii!.map(p=>p.at),[selected.a,...candidate.endpoints!.stations!.map(p=>p.at),selected.b]);
  assert.equal(changed.id,source.nodes[2].id);assert.deepEqual(source,before);
 }
});
test('invalid interior geometry and unresolved bound radii are not offered',()=>{
 const interior={at:[5,0,0] as [number,number,number],radius:2,fraction:0.5};
 const laws=[...[-1,0,1e-9,1-1e-9,1,NaN,Infinity].map(fraction=>[ {...interior,fraction} ]),
  [{...interior,fraction:0.75},{...interior,fraction:0.25}], [{...interior,fraction:0.5},{...interior,fraction:0.5+1e-10}],
  [{...interior,atEnd:true as const}], [{...interior,fraction:undefined}], [{...interior,radius:{parameter:'Inner'}}],
  [{...interior,radius:0}], [{...interior,radius:Infinity}], [{...interior,at:[NaN,0,0] as [number,number,number]}],
  [{...interior,fraction:0.2},{...interior,fraction:0.4},{...interior,fraction:0.6}]];
 for(const inner of laws)assert.equal(heldFinishReplaceable({...finish,radii:[finish.radii![0],...inner,finish.radii![1]]}),false);
});

test('bound and mixed radii retain their exact authored objects while candidate direction assigns positions',()=>{
 const start={parameter:'StartR'},end={parameter:'EndR'},inner={parameter:'InnerR'};
 for(const reverse of [false,true]) {
  const node={...finish,radius:start,radii:[{...finish.radii![0],radius:start},{at:[2.5,0,0] as [number,number,number],radius:inner,fraction:0.25},{at:[7.5,0,0] as [number,number,number],radius:2,fraction:0.75},{...finish.radii![1],radius:end}]};
  const source={...withNode(rectanglePart(30,20,10),node),parameters:{StartR:1,EndR:3,InnerR:2}},before=structuredClone(source);
  const selected=reverse?{...edge,a:edge.b,b:edge.a}:edge;
  assert.ok(heldFinishReplaceable(node,source.parameters));
  assert.ok('name'in heldFinishCandidate(node,selected,[selected],source.parameters));
  const next=heldFinishReplacement(source,2,selected,[selected],sig);assert.ok(next);
  const changed=next.nodes[2];assert.equal(changed.kind,'fillet');if(changed.kind!=='fillet')return;
  assert.equal(changed.radius,start);assert.equal(changed.radii![0].radius,start);assert.equal(changed.radii![1].radius,inner);assert.equal(changed.radii![3].radius,end);
  assert.deepEqual(changed.radii!.map(p=>p.at),[selected.a,...[0.25,0.75].map(f=>selected.a.map((v,k)=>v+(selected.b[k]-v)*f)),selected.b]);
  assert.deepEqual(changed.radii!.map(p=>p.fraction),node.radii.map(p=>p.fraction));
  assert.equal(next.parameters,source.parameters);assert.equal(changed.parent,node.parent);assert.equal(next.outputs,source.outputs);assert.deepEqual(source,before);
  assert.equal(heldFinishReplacement({...source,parameters:{...source.parameters,InnerR:0}},2,selected,[selected],sig),null);
 }
});

test('bound radius admission requires an exact reference and an own finite positive parameter at every station',()=>{
 const bound={parameter:'R'};
 for(const position of ['base','start','interior','end'] as const){
  const controls=[finish.radii![0],{at:[5,0,0] as [number,number,number],radius:2,fraction:0.5},finish.radii![1]];
  const node={...finish,radius:position==='base'?bound:1,radii:controls.map((p,i)=>({...p,radius:i===({start:0,interior:1,end:2,base:-1}[position])?bound:p.radius}))};
  assert.ok(heldFinishReplaceable(node,{R:1}));
  for(const parameters of [{},...[-1,0,NaN,Infinity,-Infinity].map(R=>({R})),Object.create({R:1}) as Record<string,number>]){
   assert.equal(heldFinishReplaceable(node,parameters),false);
   assert.ok('error'in heldFinishCandidate(node,edge,[edge],parameters));
   assert.equal(heldFinishReplacement({...withNode(rectanglePart(30,20,10),node),parameters},2,edge,[edge],sig),null);
  }
 }
 const malformed={parameter:'R',extra:1};
 assert.equal(heldFinishReplaceable({...finish,radius:malformed},{R:1}),false);
 const inherited=Object.assign(Object.create({parameter:'R'}),{extra:1});
 assert.equal(heldFinishReplaceable({...finish,radius:inherited},{R:1}),false);
 assert.equal(heldFinishReplaceable({...finish,radius:{parameter:'constructor'}},{}),false);
});

 test('replacement radius review distinguishes bound current values from unavailable bindings',()=>{
  assert.equal(heldFinishRadiusText(1.234567891,{}),'1.234567891');
  assert.equal(heldFinishRadiusText({parameter:'StartR'},{StartR:1}),'StartR (1)');
  assert.equal(heldFinishRadiusText({parameter:'StartR'},{StartR:2}),'StartR (2)');
  for(const parameters of [{},{StartR:NaN},{StartR:0}] as Record<string,number>[])assert.equal(heldFinishRadiusText({parameter:'StartR'},parameters),'StartR (unavailable)');
 });

 test('a through Hole leaves a complete original straight edge available for a held paired Constant Fillet', () => {
  const stock = rectanglePart(60, 40, 10);
  const before = evaluatePart(stock, 1);
  assert.ok(before.ok);
  const [parent] = before.bodies;
  const parentSigs = signaturesOf(parent).edges;
  const verticalEdges = parent.mesh.edges.filter(item => item.nativeLine && item.a[2] !== item.b[2]);
  const [pickedOrigin, retainedOrigin] = verticalEdges;
  assert.ok(pickedOrigin && retainedOrigin);
  const keep = retainedOrigin.names[0], targetName = pickedOrigin.names[0], retired = 'retired-edge';
  const savedKeep = toSig(parentSigs.get(keep)!);
  const fillet = withNode(stock, {
   kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [retired, keep], radius: 2,
   held: 'Missing Fillet edge', suppressed: true,
   sigs: { [retired]: { k: 'line', p: [-4, -4, 5], d: [0.6, 0.8, 0], s: 10 }, [keep]: savedKeep },
  });
  const hole = { kind: 'hole', parent: { node: 2, side: 'solid' }, face: 'n1.top', center: [30, 20], radius: 2 } as const;
  const through = (center: [number, number]) => withNode(fillet, { ...hole, center });
  const doc = through([30, 20]);
  const held = evaluatePart(doc, 2);
  assert.ok(held.ok);
  const [visible] = held.bodies;
  const scope = heldPairedFilletThroughHole(doc, 2, held.bodies);
  assert.ok(scope);
  const problem = { index: 0, where: 'feature 2', node: 2, name: retired, candidates: [] };
  assert.equal(heldFinishProblem(doc, 2, [problem], visible), undefined);
  assert.equal(heldFinishProblem(doc, 2, [problem], visible, true), problem);

  const visibleEdge = visible.mesh.edges.find(item => item.names[0] === targetName);
  assert.ok(visibleEdge);
  assert.equal(parentPairedFilletEdge(scope, parent, visibleEdge), pickedOrigin);
  assert.equal(parentPairedFilletEdge(scope, parent, visible.mesh.edges.find(item => item.nativeCircle)), undefined);

  const using = (changed: DisplayEdge, extra: DisplayEdge[] = []) => {
   const edges = visible.mesh.edges.map(item => item === visibleEdge ? changed : item).concat(extra);
   return { ...scope, body: { ...visible, mesh: { ...visible.mesh, edges } } };
  };
  const reversed = { ...visibleEdge, a: visibleEdge.b, b: visibleEdge.a };
  assert.equal(parentPairedFilletEdge(using(reversed), parent, reversed), pickedOrigin);
  const shortened: DisplayEdge = { ...visibleEdge, a: [visibleEdge.a[0], visibleEdge.a[1], visibleEdge.a[2] + 1e-8] };
  assert.equal(parentPairedFilletEdge(using(shortened), parent, shortened), undefined);
  assert.equal(parentPairedFilletEdge(using(visibleEdge, [{ ...visibleEdge }]), parent, visibleEdge), undefined);

  const closeCenter: [number, number] = [
   pickedOrigin.a[0] === 0 ? 3 : 57,
   pickedOrigin.a[1] === 0 ? 3 : 37,
  ];
  const closeDoc = through(closeCenter), closeResult = evaluatePart(closeDoc, 3);
  assert.ok(closeResult.ok);
  const closeScope = heldPairedFilletThroughHole(closeDoc, 2, closeResult.bodies);
  assert.ok(closeScope);
  const closeEdge = closeScope.body.mesh.edges.find(item => item.names[0] === targetName);
  assert.ok(closeEdge?.nativeLine);
  assert.equal(parentPairedFilletEdge(closeScope, parent, closeEdge), undefined);
  assert.equal(heldPairedFilletThroughHole(withNode(fillet, { ...hole, center: [30, 20], depth: 2 }), 2, held.bodies), undefined);

  const next = heldFinishReplacement(doc, 2, pickedOrigin, parent.mesh.edges, toSig(parentSigs.get(targetName)!), retired, true);
  assert.ok(next);
  const repaired = next.nodes[2];
  assert.equal(repaired.kind, 'fillet');
  if (repaired.kind === 'fillet') {
   assert.deepEqual(repaired.edges, [targetName, keep]);
   assert.equal(repaired.sigs?.[keep], savedKeep);
   assert.deepEqual(repaired.sigs?.[targetName], toSig(parentSigs.get(targetName)!));
   assert.equal(repaired.held, undefined);
   assert.equal(repaired.suppressed, undefined);
  }
  assert.deepEqual(next.nodes[3], doc.nodes[3]);
  assert.equal(heldFinishReplacement(doc, 2, pickedOrigin, parent.mesh.edges, toSig(parentSigs.get(targetName)!), retired), null);

  const bothRetired = withNode(withNode(stock, {
   kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['retired1', 'retired2'], radius: 2,
   held: 'Missing Fillet edges', suppressed: true,
   sigs: {
    retired1: { k: 'line', p: [-4, -4, 5], d: [0.6, 0.8, 0], s: 10 },
    retired2: { k: 'line', p: [64, 44, 5], d: [-0.6, 0.8, 0], s: 10 },
   },
  }), { ...hole, center: [30, 20] });
  const bothProblems = [
   { index: 0, where: 'feature 2', node: 2, name: 'retired1', candidates: [] },
   { index: 1, where: 'feature 2', node: 2, name: 'retired2', candidates: [] },
  ];
  assert.equal(heldFinishGroupProblems(bothRetired, 2, bothProblems), undefined);
  assert.deepEqual(heldFinishGroupProblems(bothRetired, 2, bothProblems, true), bothProblems);
  assert.equal(replaceHeldFinishGroup(bothRetired, 2, bothProblems, parent, [pickedOrigin, pickedOrigin], true), null);
  assert.equal(replaceHeldFinishGroup(bothRetired, 2, bothProblems, parent, [pickedOrigin, retainedOrigin]), null);
  const groupNext = replaceHeldFinishGroup(bothRetired, 2, bothProblems, parent, [pickedOrigin, retainedOrigin], true);
  assert.ok(groupNext);
  const groupRepaired = groupNext.nodes[2];
  assert.equal(groupRepaired.kind, 'fillet');
  if (groupRepaired.kind === 'fillet') {
   assert.deepEqual(groupRepaired.edges, [targetName, keep]);
   assert.deepEqual(groupRepaired.sigs, { [targetName]: toSig(parentSigs.get(targetName)!), [keep]: savedKeep });
   assert.equal(groupRepaired.held, undefined);
   assert.equal(groupRepaired.suppressed, undefined);
  }
  assert.deepEqual(groupNext.nodes[3], bothRetired.nodes[3]);
 });

 test('held single-edge finish exposes passthrough body only when every downstream body feature is a held finish', () => {
  const stock = rectanglePart(60, 40, 10);
  const n2 = {
   kind: 'chamfer' as const, parent: { node: 1, side: 'solid' as const }, edges: ['retired-n2'], distance: 4,
   held: 'Missing edge', suppressed: true as const,
   sigs: { 'retired-n2': { k: 'line' as const, p: [0, 0, 5] as [number, number, number], d: [0, 0, 1] as [number, number, number], s: 10 } },
  };
  const n3 = {
   kind: 'chamfer' as const, parent: { node: 2, side: 'solid' as const }, edges: ['retired-n3'], distance: 1,
   held: 'Missing bevel edge', suppressed: true as const,
   sigs: { 'retired-n3': { k: 'line' as const, p: [4, 0, 5] as [number, number, number], d: [0, 0, 1] as [number, number, number], s: 10 } },
  };
  const chained = withNode(withNode(stock, n2), n3);
  const evaluated = evaluatePart(chained, 1);
  assert.ok(evaluated.ok);
  assert.equal(evaluated.bodies.length, 1);
  assert.equal(evaluated.bodies[0].key, 'b3');
  assert.equal(heldFinishPassthroughBody(chained, 2, evaluated.bodies), evaluated.bodies[0]);
  // Terminal held finish uses direct key match, not passthrough fallback.
  assert.equal(heldFinishPassthroughBody(chained, 3, evaluated.bodies), undefined);
  // Manually suppressed (non-held) downstream finish is refused.
  const manuallySuppressed = withNode(withNode(stock, n2), { ...n3, held: undefined });
  assert.equal(heldFinishPassthroughBody(manuallySuppressed, 2, evaluated.bodies), undefined);
  // Active downstream hole is refused (handled by heldChamferThroughHole instead).
  const activeHole = withNode(withNode(stock, n2), { kind: 'hole' as const, parent: { node: 2, side: 'solid' as const }, face: 'n1.top', center: [30, 20], radius: 2 });
  const holeEval = evaluatePart(activeHole, 2);
  assert.ok(holeEval.ok);
  assert.equal(heldFinishPassthroughBody(activeHole, 2, holeEval.bodies), undefined);
  // Variable-radius fillet is refused.
  const varying = withNode(withNode(stock, { ...finish, parent: { node: 1, side: 'solid' as const } }), n3);
  assert.equal(heldFinishPassthroughBody(varying, 2, evaluated.bodies), undefined);
 });
