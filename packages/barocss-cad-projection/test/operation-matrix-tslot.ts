// Supplemental literal geometry checks, distinct from the original conformance predicates.
import assert from 'node:assert/strict';
import { faceGeometry, type CadPartSnapshot } from '@barocss/cad';
import { cutPiece, cutList } from '@barocss/cad-frames';

type ExpectedCutRow = { quantity: number; pieces: string[]; fromVolume: boolean; axisLength: number; longPoint: number; mass: number; ends: Array<{ kind: string; mitre: number; bevel: number }> };
export interface TslotSource {
  input: { partDocument: { features: Array<{ id: string; kind: string; points: number[][]; segments: number[][]; section: { size: number; opening: number; depth: number; undercut: number; bore: number } }> } };
  expect: { cutList: { density: number; absTol: number; rows: ExpectedCutRow[]; totals: { quantity: number; axisLength: number; mass: number } } };
}
const dot=(a:readonly number[],b:readonly number[])=>a.reduce((s,x,i)=>s+x*b[i],0);
const close=(x:number,y:number,e=1e-9)=>assert.ok(Number.isFinite(x)&&Math.abs(x-y)<=e,`${x} differs from ${y}`);
const point=(p:readonly number[],q:readonly number[],e=1e-9)=>{assert.equal(p.length,q.length);p.forEach((x,i)=>close(x,q[i],e));};
export function verifyFrame(snapshot:CadPartSnapshot, source:TslotSource){
 const f=source.input.partDocument.features[0], outputs=snapshot.outputs, sec=f.section;
 assert.deepEqual([f.id,f.kind,source.input.partDocument.features.length,f.points.length,f.segments.length],['n0','frame',1,24,12]);
 assert.deepEqual(sec,{kind:'tslot',size:20,cells:1,openSlots:4,opening:6.2,lip:1.8,undercut:11,depth:6.1,bore:4.2});
 const area=sec.size**2-4*(sec.opening*sec.depth+(sec.undercut-sec.opening)**2/4)-Math.PI*(sec.bore/2)**2;
 const bounds={min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity]}, records:unknown[]=[];
 for(let k=0;k<outputs.length;k++){
  const o=outputs[k],m=o.member;assert.ok(m);const[from,to]=f.segments[k],start=f.points[from],end=f.points[to],delta=end.map((x:number,i:number)=>x-start[i]),length=Math.hypot(...delta);
  assert.equal(o.id,'n0/'+k);assert.equal(o.feature,'n0');assert.equal(m.sectionKind,'tslot');assert.deepEqual(m.frame,{member:k,from,to});
  close(m.area,area);point(m.centroid,[0,0]);point(m.start,start);point(m.end,end);close(m.length,length);point(m.axis,delta.map((x:number)=>x/length));
  assert.equal(m.anchor,'centroid');assert.deepEqual(m.offset,[0,0]);assert.equal(m.roll,0);assert.equal(m.mirrored,undefined);assert.equal(m.curve,undefined);
  for(const axis of[m.axis,m.xAxis,m.yAxis])close(dot(axis,axis),1,1024*Number.EPSILON);
  close(dot(m.xAxis,m.yAxis),0,1024*Number.EPSILON);
  point([m.xAxis[1]*m.yAxis[2]-m.xAxis[2]*m.yAxis[1],m.xAxis[2]*m.yAxis[0]-m.xAxis[0]*m.yAxis[2],m.xAxis[0]*m.yAxis[1]-m.xAxis[1]*m.yAxis[0]],m.axis);
  point(m.centroidLine.start,start);point(m.centroidLine.end,end);
  const local=(p:readonly number[])=>{const d=p.map((x,i)=>x-start[i]);return[dot(d,m.xAxis),dot(d,m.yAxis),dot(d,m.axis)];};
  const verts=o.brep.vertices.map(v=>local(v.point));
  for(const v of o.brep.vertices)for(let i=0;i<3;i++){bounds.min[i]=Math.min(bounds.min[i],v.point[i]);bounds.max[i]=Math.max(bounds.max[i],v.point[i]);}
  for(const p of verts){assert.ok(Math.abs(p[0])<=10+1e-9&&Math.abs(p[1])<=10+1e-9&&p[2]>=-1e-9&&p[2]<=length+1e-9);}
  for(let i=0;i<3;i++){close(Math.min(...verts.map(p=>p[i])),[-10,-10,0][i]);close(Math.max(...verts.map(p=>p[i])),[10,10,length][i]);}
  const floors:unknown[]=[];
  for(const[slot,axis,sign]of[['t1',1,1],['r',0,1],['b1',1,-1],['l',0,-1]]as const){
   const names=o.brep.faces.filter(face=>(face.name??face.id).replace(/#\d+$/,'')===`n0.m${k}.${slot}.floor`);assert.equal(names.length,1);
   const face=names[0],g=faceGeometry(face);assert.equal(g.kind,'plane');assert.ok(g.kind==='plane');
   const outward=(axis===0?m.xAxis:m.yAxis).map(x=>sign*x);point(g.n,outward);
   assert.ok(face.surface.kind==='surface');assert.equal(face.surface.degreeU,1);assert.equal(face.surface.degreeV,1);
   const poles=face.surface.controlPoints.flat().map(local);assert.equal(poles.length,4);
   const expected=[-3.1,3.1].flatMap(t=>[0,length].map(z=>axis===0?[sign*3.9,t,z]:[t,sign*3.9,z]));
   for(const p of poles)assert.ok(expected.some(q=>Math.hypot(...p.map((x,i)=>x-q[i]))<=1e-9));
   for(const q of expected)assert.ok(poles.some(p=>Math.hypot(...p.map((x,i)=>x-q[i]))<=1e-9));
   floors.push({slot,nativeFaceId:face.id,name:face.name,localPoles:poles,normal:g.n});
  }
  const bore=o.brep.faces.filter(face=>(face.name??face.id).replace(/#\d+$/,'')===`n0.m${k}.core0`);assert.ok(bore.length>0);
  const boreProof=bore.map(face=>{const g=faceGeometry(face);assert.equal(g.kind,'cylinder');assert.ok(g.kind==='cylinder');close(g.r,2.1);close(Math.abs(dot(g.a,m.axis)),1,1024*Number.EPSILON);assert.equal(g.out,-1);point(local(g.c).slice(0,2),[0,0]);assert.ok(face.surface.kind==='surface');const z=face.surface.controlPoints.flat().map(p=>local(p)[2]);close(Math.min(...z),0);close(Math.max(...z),length);return{nativeFaceId:face.id,name:face.name,carrier:g,axialSpan:[Math.min(...z),Math.max(...z)]};});
  records.push({id:o.id,feature:o.feature,source:o.brep.source,member:m,floors,bore:boreProof});
 }
 point(bounds.min,[-10,-10,0]);point(bounds.max,[410,310,500]);
 // The exact owning conformance cut-list predicates, including its density2.7 and fixed absTol.
 const w=source.expect.cutList,list=cutList(outputs.filter(o=>o.member).map(o=>cutPiece(o)),{density:w.density});
 const match=(x:number,y:number)=>assert.ok(Math.abs(x-y)<=w.absTol*Math.max(1,Math.abs(y)));
 assert.equal(list.rows.length,w.rows.length);
 w.rows.forEach((r:ExpectedCutRow,i:number)=>{const g=list.rows[i];assert.deepEqual([g.quantity,g.pieces,g.fromVolume],[r.quantity,r.pieces,r.fromVolume]);match(g.axisLength,r.axisLength);match(g.longPoint,r.longPoint);match(g.mass!,r.mass);r.ends.forEach((e:ExpectedCutRow['ends'][number],k:number)=>{const end=g.ends[k];assert.equal(end.kind,e.kind);assert.ok(typeof end.mitre==='number'&&typeof end.bevel==='number','This exact square-end cut-list requires numeric mitre and bevel values.');match(end.mitre,e.mitre);match(end.bevel,e.bevel);});});
 assert.equal(list.totals.quantity,w.totals.quantity);match(list.totals.axisLength,w.totals.axisLength);match(list.totals.mass!,w.totals.mass);
 return{nativeMembers:records,bodyCount:outputs.reduce((n,o)=>n+o.brep.bodies.length,0),areaByAuthoredDimensions:area,bounds,cutList:list,slotDimensionsAreAuthoredEstimates:true,manufacturingOrStructuralQualification:false,stepRoundTripRun:false};
}
