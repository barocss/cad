import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, facetBrepFromTriangles, facetBoolean, checkBrep, projectBrepHiddenLines, mergeBreps, transformBrep } from '../dist/index.js';

const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
function subject() {
  const P = [], I = [], keys = new Map(), n = 4;
  const vertex = p => { const key = p.join(','); if (!keys.has(key)) { keys.set(key, P.length / 3); P.push(...p); } return keys.get(key); };
  const sides = [[[0,0,0],[0,1,0],[1,0,0]], [[0,0,1],[1,0,0],[0,1,0]], [[0,0,0],[1,0,0],[0,0,1]], [[0,1,0],[0,0,1],[1,0,0]], [[0,0,0],[0,0,1],[0,1,0]], [[1,0,0],[0,1,0],[0,0,1]]];
  for (const [o,u,v] of sides) for (let i=0;i<n;i++) for(let j=0;j<n;j++) {
    const point = (a,b) => vertex([0,1,2].map(k=>20*(o[k]+u[k]*a/n+v[k]*b/n)));
    const a=point(i,j),b=point(i+1,j),c=point(i+1,j+1),d=point(i,j+1); I.push(a,b,c,a,c,d);
  }
  const cube=facetBrepFromTriangles(P,I,{id:'m'});
  const sphere=evaluateCadPart(doc([{id:'ss',kind:'sketch',profile:'loop',segments:[{kind:'line',start:[0,-6]},{kind:'arc',start:[0,6],center:[0,0],direction:'cw'}],plane:{origin:[20,20,20],normal:[0,-1,0],xAxis:[1,0,0]}},{id:'sp',kind:'revolve',sketch:'ss',axis:{origin:[0,0],direction:'y'},angle:360}])).outputs[0].brep;
  return facetBoolean(cube,sphere,'intersection',{id:'quarter'});
}
const VIEW={toward:[0,-1,0],up:[0,0,1]};
const edgeOf = body => body.edges.find(edge=>edge.curve.degree===1 && edge.curve.controlPoints.length>20 && edge.curve.controlPoints.every(point=>Math.abs(point[1]-20)<1e-10));
const projected = (projection,edge) => projection.edges.find(candidate=>candidate.name===edge.id);
const hiddenLength = edge => edge.pieces.filter(piece=>!piece.visible).reduce((sum,piece)=>sum+piece.curve.points.slice(1).reduce((length,p,k)=>length+Math.hypot(p[0]-piece.curve.points[k][0],p[1]-piece.curve.points[k][1]),0),0);
test('an exposed approximate sphere boundary retains its complete native polyline contour',()=>{
  const body=subject(), before=JSON.stringify(body), edge=edgeOf(body), report=checkBrep(body);
  assert.equal(report.valid,true); assert.deepEqual(report.topology.map(part=>part.genus),[0]);
  assert.ok(edge && edge.tolerance>0 && edge.tolerance<.004);
  const curve=projected(projectBrepHiddenLines([body],VIEW),edge);
  assert.ok(curve); assert.equal(hiddenLength(curve),0,'the entire exposed quarter-circle polyline is visible, including its former one-chord gap');
  assert.ok(curve.pieces.every(piece=>piece.curve.kind==='polyline'),'drawing stays sampled, not a fabricated analytic arc');
  assert.equal(JSON.stringify(body),before);
});
test('surface probes keep independent and same-BRep foreground occlusion',()=>{
  const body=subject(), edge=edgeOf(body), cover=evaluateCadPart(doc([{id:'cover_s',kind:'sketch',profile:'rectangle',min:[18.8,10],max:[19.6,12]},{id:'cover',kind:'extrude',sketch:'cover_s',from:13.8,height:.7}])).outputs[0].brep;
  for(const inputs of [[body,cover],[mergeBreps([body,cover],{family:'test',id:'same-brep'})]]) {
    const curve=projected(projectBrepHiddenLines(inputs,VIEW),edge);
    assert.ok(curve && hiddenLength(curve)>.3,'real foreground triangles still hide the corrected boundary');
  }
});
test('a closest surface point outside the declared edge binding is not used',()=>{
  const body=structuredClone(subject()), edge=edgeOf(body);
  // Deliberately tighter than the represented chord/surface separation. This is an
  // out-of-binding control, not a claim that the modified B-rep is valid at that tolerance.
  edge.tolerance=1e-12;
  assert.ok(hiddenLength(projected(projectBrepHiddenLines([body],VIEW),edge))>.2,'an ineligible displacement does not get an owner-face exemption');
});
test('two translated native mixed solids fit the camera and four standard views',()=>{
  const body=subject(), inputs=[body,transformBrep(body,{matrix:[1,0,0,0,1,0,0,0,1],offset:[9,0,0]})];
  const views=[{toward:[275,-420,235],up:[0,0,1]},VIEW,{toward:[0,0,1],up:[0,1,0]},{toward:[1,0,0],up:[0,0,1]},{toward:[1,-1,1],up:[0,0,1]}];
  for(const view of views) {
    const projection=projectBrepHiddenLines(inputs,view,{prefixes:['first/','second/']});
    assert.ok(projection.edges.some(edge=>edge.pieces.some(piece=>piece.visible)));
    assert.ok(projection.edges.some(edge=>edge.name.startsWith('first/')) && projection.edges.some(edge=>edge.name.startsWith('second/')));
  }
});
test('excess approximate-boundary probe work refuses explicitly instead of omitting correction',()=>{
  const body=subject();
  assert.throws(()=>projectBrepHiddenLines(Array(128).fill(body),VIEW),/Approximate boundary visibility probe work budget exceeded/);
});
