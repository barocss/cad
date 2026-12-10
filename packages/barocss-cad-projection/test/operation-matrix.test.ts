import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadSheetOperations } from '@barocss/cad-sheet';
registerCadSheetOperations();
import { registerCadFramesOperations } from '@barocss/cad-frames';
registerCadFramesOperations();
import {ORIGINAL_INPUT_SHA256 as blindInputSha256,BLIND_MODES,prepareBlindNativeProof,verifyBlindTop} from './operation-matrix-blind.js';
import {verifyFiniteNative as verifyPrismaticNative} from './operation-matrix-prismatic-native.mjs';
import {verifyPrismaticTop} from './operation-matrix-prismatic.js';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { projectBreps, projectFourViews, renderSvg, renderPng, type ProjectionDocument } from '../src/index.js';
import { admitCoupling, verifyCouplingTop } from './operation-matrix-coupling.js';
import { verifyTableReports } from './operation-matrix-weldment.js';
import { verifyFrame, type TslotSource } from './operation-matrix-tslot.js';
// Existing checks from owning test/conformance.test.mjs; no new mass solver or geometry oracle.
import assert from 'node:assert/strict';
import { evaluateCadPart, checkOutput, checkBrep, massPropertiesOf, surfaceAreaOf, flatPatternOf, tessellateBrep, type CadPartOutput, type CadPartDocument, type Brep } from '@barocss/cad';
// Same position-key watertightness convention as CAD scripts/rb/stages.mjs.
function openEdges(positions: ArrayLike<number>, indices: ArrayLike<number>) {
  const key = (i: number) => `${positions[3*i]},${positions[3*i+1]},${positions[3*i+2]}`, uses = new Map<string, number>();
  for (let t=0;t<indices.length;t+=3) for(let k=0;k<3;k++) { const a=key(indices[t+k]),b=key(indices[t+(k+1)%3]),edge=a<b?`${a}|${b}`:`${b}|${a}`; uses.set(edge,(uses.get(edge)??0)+1); }
  let open=0;for(const count of uses.values())if(count!==2)open++;return open;
}
type ExpectedOutput = {
  volume: { value: number; relTol: number; absTol?: number }; centroid: { value: number[]; absTol: number };
  bodies: number; topology: Array<{ shells: number; genus: number }>; faceNames?: string[];
  area?: { value: number; relTol: number }; decimate?: { trianglesAtMost: number; hausdorffMMAtMost: number };
  sheet?: { thickness: number; bendRadius: number; kFactor: number; absTol: number; bends: Array<{ name: string; angle: number; allowance: number }> };
  member?: { area: number; length: number; centroid: number[]; xAxis?: number[]; yAxis?: number[]; upFallback?: number[]; derived?: unknown; absTol: number };
  flat?: { area: { value: number; relTol: number }; box?: { value: number[]; absTol: number }; loops?: number; bends: Array<{ name: string; direction: string; angle: number }> };
  tessellation?: { segmentsPerQuarter: number; watertight: boolean };
};
function verifySourceOutput(output: CadPartOutput, want: ExpectedOutput) {
  const report = checkOutput(output); 
  const strict = checkBrep(output.brep, { strict: true }); 
  const mass = massPropertiesOf(output); 
  // Fresh public checks retain the original fixed conformance predicates and tolerances.
  assert.equal(report.valid, true, report.issues[0]); assert.equal(strict.valid, true, strict.issues[0]);
  assert.ok(Math.abs(mass.volume - want.volume.value) <= Math.max(want.volume.relTol * Math.abs(want.volume.value), want.volume.absTol ?? 0));
  mass.centroid.forEach((x, i) => assert.ok(Math.abs(x - want.centroid.value[i]) <= want.centroid.absTol));
  assert.equal(output.bodyCount, want.bodies);
  assert.deepEqual(report.topology.map(t => ({ shells: t.shells, genus: t.genus })), want.topology);
  if (want.faceNames) assert.deepEqual([...new Set(output.brep.faces.map(f => (f.name ?? f.id).replace(/#\d+$/, '')))].sort(), want.faceNames);
  if (want.area) { const area = surfaceAreaOf(output);  assert.ok(Math.abs(area - want.area.value) <= want.area.relTol * want.area.value); }
  if (want.decimate) {
     assert.ok(output.decimate);
    assert.ok(output.decimate.trianglesAfter <= want.decimate.trianglesAtMost);
    assert.ok(output.decimate.distance);
    assert.ok(output.decimate.distance.hausdorff <= want.decimate.hausdorffMMAtMost);
  }
  if (want.sheet) {
    const r = output.sheet, w = want.sheet;  assert.ok(r);
    assert.deepEqual({ t: r.thickness, r: r.bendRadius, k: r.kFactor, n: r.bends.length }, { t: w.thickness, r: w.bendRadius, k: w.kFactor, n: w.bends.length });
    w.bends.forEach((b, i) => { assert.equal(r.bends[i].name, b.name); assert.ok(Math.abs(r.bends[i].angle - b.angle) <= w.absTol && Math.abs(r.bends[i].allowance - b.allowance) <= w.absTol); });
  }
  if (want.member) {
    const r = output.member, w = want.member;  assert.ok(r);
    const close = (x: number, y: number) => assert.ok(Math.abs(x - y) <= w.absTol * Math.max(1, Math.abs(y)));
    close(r.area, w.area); close(r.length, w.length); w.centroid.forEach((x, i) => close(r.centroid[i], x));
    for (const key of ['xAxis', 'yAxis', 'upFallback'] as const) w[key]?.forEach((x, i) => close(r[key]![i], x));
    if (w.derived !== undefined) assert.deepEqual(r.derived ?? null, w.derived);
  }
  if (want.flat) {
    const w = want.flat, f = flatPatternOf(output, {}); 
    assert.ok(Math.abs(f.area - w.area.value) <= w.area.relTol * w.area.value);
    if (w.box) f.box.max.forEach((x, i) => assert.ok(Math.abs(x - w.box!.value[i]) <= w.box!.absTol));
    if (w.loops !== undefined) assert.equal(f.loops.length, w.loops);
    assert.deepEqual(f.bends.map(b => ({ name: b.name, direction: b.direction })).sort((a, b) => a.name < b.name ? -1 : 1), w.bends.map(b => ({ name: b.name, direction: b.direction })));
    w.bends.forEach(b => assert.ok(Math.abs(f.bends.find(x => x.name === b.name)!.angle - b.angle) <= 1e-9));
  }
  if (want.tessellation?.watertight) {
    const mesh = tessellateBrep(output.brep, { segmentsPerQuarter: want.tessellation.segmentsPerQuarter });
     const count = openEdges(mesh.positions, mesh.indices);  assert.equal(count, 0);
  }
}

const cases = [
  {
    "id": "r12-base-plate-with-hole",
    "kind": "sheet-base",
    "feature": "b",
    "file": "r12/base-plate-with-hole.json",
    "sha256": "1a99eb30434cd5e7f3ae26f1e11e89ea98d4b8db04357bb6d5f488bbf3b55892"
  },
  {
    "id": "r12-flat-l-bracket-120",
    "kind": "sheet-contour",
    "feature": "c",
    "file": "r12/flat-l-bracket-120.json",
    "sha256": "37e30fe1830b6f2158254191c7d8e6d5ee2d3f9d0d13dcdc4b1b98c2de6fe9da"
  },
  {
    "id": "fr-member-round-tube-vertical",
    "kind": "frame-member",
    "feature": "m",
    "file": "fr/member-round-tube-vertical.json",
    "sha256": "e9e92eea4cd9d84934b86398d4a5be5f08582c39f07548559b9335730d919c8c"
  },
  {
    "id": "sf-plane-line",
    "kind": "split-face",
    "feature": "p",
    "file": "sf/plane-line.json",
    "sha256": "3a61b7af316e00a49a1cb442d4db0fdeed16281400cc4b2e61c98c44c969e6ce"
  },
  {
    "id": "r9-decimate-grid-box",
    "kind": "decimate",
    "feature": "d",
    "file": "r9/decimate-grid-box.json",
    "sha256": "585beda3d8af3b130d2ac76843a6601c4f1d2daeba45651ff278ff7068e5e74f"
  }
] as const;
const camera = { position: [340,-420,300], target: [65,0,65], up: [0,0,1] } as const;
const sizes = [{ width:900,height:700,padding:40,hiddenLines:false },{ width:320,height:240,padding:16,hiddenLines:false }] as const;
const CONFORMANCE_ROOTS = [
  '../barocss-cad/conformance',
  '../barocss-cad-sheet/conformance',
  '../barocss-cad-frames/conformance',
  '../barocss-cad-parts/conformance',
] as const;

function resolveConformanceFile(file: string): string {
  for (const rootDir of CONFORMANCE_ROOTS) {
    const candidate = resolve(rootDir, file);
    if (existsSync(candidate)) return candidate;
  }
  return resolve(CONFORMANCE_ROOTS[0], file);
}

const wire = (value: unknown) => JSON.stringify(value);
function buildCase(item: typeof cases[number]) {
  const bytes=readFileSync(resolveConformanceFile(item.file));assert.equal(createHash('sha256').update(bytes).digest('hex'),item.sha256);
  const source=JSON.parse(bytes.toString()) as { id:string;input:{partDocument:CadPartDocument};expect:{outputs:ExpectedOutput[]} };
  const input=source.input.partDocument,before=wire(input);assert.equal(source.id,item.id);assert.equal(input.features.at(-1)!.kind,item.kind);assert.equal(input.features.at(-1)!.id,item.feature);
  const snapshot=evaluateCadPart(input,undefined,{profile:true});assert.equal(wire(input),before);assert.equal(snapshot.outputs.length,source.expect.outputs.length);assert.ok(snapshot.outputs.length>0);
  snapshot.outputs.forEach((output,i)=>{assert.equal(output.feature,item.feature);verifySourceOutput(output,source.expect.outputs[i]);});
  return {input,snapshot,breps:snapshot.outputs.map(output=>output.brep)};
}
const originalVariantCases = [
  {
    "id": "sf-cone-isocline",
    "originalVariantKind": "split-face",
    "file": "sf/cone-isocline.json",
    "sha256": "931d42a5e8b0e36c092f1749318aeb9d09bd7afb5f9d96d584fd221d9167baa6",
    "qualifiedMembers": [
      {
        "id": "p",
        "kind": "split-face"
      }
    ]
  },
  {
    "id": "r12-accept-pcb-enclosure",
    "originalVariantKind": "sheet-base",
    "file": "r12/accept-pcb-enclosure.json",
    "sha256": "291981ad8c859111e79dced1f55404408d8223699ecb3a77be4c19969807e559",
    "qualifiedMembers": [
      {
        "id": "n1",
        "kind": "sheet-base"
      },
      {
        "id": "n2",
        "kind": "sheet-corner-relief"
      },
      {
        "id": "n3",
        "kind": "sheet-corner-relief"
      },
      {
        "id": "n4",
        "kind": "sheet-corner-relief"
      },
      {
        "id": "n5",
        "kind": "sheet-corner-relief"
      },
      {
        "id": "n6",
        "kind": "sheet-flange"
      },
      {
        "id": "n7",
        "kind": "sheet-flange"
      },
      {
        "id": "n8",
        "kind": "sheet-flange"
      },
      {
        "id": "n9",
        "kind": "sheet-flange"
      }
    ]
  },
  {
    "id": "r12-accept-l-bracket",
    "originalVariantKind": "sheet-contour",
    "file": "r12/accept-l-bracket.json",
    "sha256": "288470b1cc8cabb31c8cf55ed06e0529880d6b9c85b81c997f345f702a33aca7",
    "qualifiedMembers": [
      {
        "id": "n0",
        "kind": "sheet-contour"
      }
    ]
  },
  {
    "id": "fr-member-angle-heel",
    "originalVariantKind": "frame-member",
    "file": "fr/member-angle-heel.json",
    "sha256": "bd849319c25676db77e142201fa6d2d2f3f42ea07e5c33ff14ccb981095ecec7",
    "qualifiedMembers": [
      {
        "id": "m",
        "kind": "frame-member"
      }
    ]
  }
] as const;
function buildOriginalCase(item: { readonly id: string; readonly file: string; readonly sha256: string; readonly qualifiedMembers: readonly { readonly id: string; readonly kind: string }[] }) {
  const bytes = readFileSync(resolveConformanceFile(item.file));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), item.sha256);
  const source = JSON.parse(bytes.toString()) as { id: string; input: { partDocument: CadPartDocument }; expect: { outputs: ExpectedOutput[] } };
  const input = source.input.partDocument, before = wire(input);
  assert.equal(source.id, item.id);
  const snapshot = evaluateCadPart(input, undefined, { profile: true });
  assert.equal(wire(input), before); assert.equal(wire(snapshot.document), before);
  const authored = input.features.map(feature => ({ id: feature.id, kind: feature.kind }));
  const actual = snapshot.features.map(feature => ({ id: feature.id, kind: feature.kind }));
  const ids = new Set(authored.map(feature => feature.id));
  assert.equal(ids.size, authored.length); assert.deepEqual(actual, authored);
  assert.ok(snapshot.profile); assert.deepEqual(Object.keys(snapshot.profile).sort(), [...ids].sort());
  for (const record of Object.values(snapshot.profile)) {
    assert.ok(Number.isFinite(record.wallTime) && record.wallTime >= 0);
    assert.ok(Object.values(record.calls).every(value => Number.isFinite(value) && value >= 0));
  }
  for (const member of item.qualifiedMembers) {
    assert.ok(authored.some(feature => feature.id === member.id && feature.kind === member.kind));
    assert.ok(actual.some(feature => feature.id === member.id && feature.kind === member.kind));
    assert.ok(snapshot.recomputation.evaluated.includes(member.id), 'These qualified non-sketch members must be recomputed in the fresh full document.');
  }
  // Profile call counts are observations, not implementation-specific acceptance constants.
  for (const feature of snapshot.features) assert.ok(feature.dependencies.every(id => ids.has(id)));
  assert.ok([...snapshot.recomputation.evaluated, ...snapshot.recomputation.reused].every(id => ids.has(id)));
  assert.equal(snapshot.outputs.length, source.expect.outputs.length); assert.ok(snapshot.outputs.length > 0);
  snapshot.outputs.forEach((output, i) => {
    assert.ok(ids.has(output.feature), 'Retain every actual authored output producer, not only the selected intermediate kind.');
    verifySourceOutput(output, source.expect.outputs[i]);
  });
  return { input, snapshot, source, breps: snapshot.outputs.map(output => output.brep) };
}

function pngImage(bytes:Uint8Array) {
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),chunks:Uint8Array[]=[];assert.deepEqual([...bytes.subarray(0,8)],[137,80,78,71,13,10,26,10]);
  for(let at=8;at<bytes.length;){const n=v.getUint32(at);assert.ok(at+n+12<=bytes.length);if(String.fromCharCode(...bytes.subarray(at+4,at+8))==='IDAT')chunks.push(bytes.subarray(at+8,at+8+n));at+=n+12;}
  assert.equal(v.getUint8(24),8);assert.equal(v.getUint8(25),2);assert.equal(v.getUint8(28),0);
  const width=v.getUint32(16),height=v.getUint32(20),stride=width*3+1,rows=inflateSync(Buffer.concat(chunks));assert.equal(rows.length,stride*height);for(let y=0;y<height;y++)assert.equal(rows[y*stride],0);
  return {width,height,hasBlack:rows.some((x,i)=>i%stride!==0&&x<128),pixel(x:number,y:number){assert.ok(x>=0&&y>=0&&x<width&&y<height);const at=y*stride+1+x*3;return [...rows.subarray(at,at+3)];}};
}
function checkDocument(document:ProjectionDocument) {
  assert.equal(document.views.length,1);assert.equal(document.views[0].id,'camera');const p=document.views[0].projection;
  assert.ok([...p.min,...p.max,...p.right,...p.up,...p.toward].every(Number.isFinite));assert.ok(p.max.every((x,i)=>x>p.min[i]));
  const axes=[p.right,p.up,p.toward];axes.forEach(axis=>assert.ok(Math.abs(Math.hypot(...axis)-1)<=1e-12));for(let i=0;i<3;i++)for(let j=i+1;j<3;j++)assert.ok(Math.abs(axes[i].reduce((sum,x,k)=>sum+x*axes[j][k],0))<=1e-12);
  const toward=camera.position.map((x,i)=>x-camera.target[i]),length=Math.hypot(...toward);toward.forEach((x,i)=>assert.ok(Math.abs(x/length-p.toward[i])<=1e-12));
  const horizontal=Math.hypot(420,275),right=[420/horizontal,275/horizontal,0];right.forEach((x,i)=>assert.ok(Math.abs(x-p.right[i])<=1e-12));
  const up=[p.toward[1]*right[2]-p.toward[2]*right[1],p.toward[2]*right[0]-p.toward[0]*right[2],p.toward[0]*right[1]-p.toward[1]*right[0]];up.forEach((x,i)=>assert.ok(Math.abs(x-p.up[i])<=1e-12));
  assert.ok(p.edges.flatMap(edge=>edge.pieces).some(piece=>piece.visible&&piece.ink!==false));
}
async function checkRenderedFixture(fixture: ReturnType<typeof buildCase>) {
  const before=wire(fixture.breps),authored=wire(fixture.input);
  const document=projectBreps(fixture.breps,{camera,segmentsPerQuarter:12,fills:fixture.breps.map((_body,bodyIndex)=>({bodyIndex,color:'#dbeafe'}))});checkDocument(document);
  assert.deepEqual(document.fillSelections?.map(row=>({bodyIndex:row.bodyIndex,faces:[...row.faces].sort(),color:row.color})),fixture.breps.map((brep,bodyIndex)=>({bodyIndex,faces:brep.faces.map(face=>face.id).sort(),color:'#dbeafe'})));
  for(const size of sizes){const svg=renderSvg(document,size),png=pngImage(await renderPng(document,size));assert.match(svg,new RegExp(`width="${size.width}" height="${size.height}"`));assert.match(svg,/data-edge=/);assert.ok(!/NaN|Infinity|stroke-dasharray/.test(svg));assert.deepEqual([png.width,png.height],[size.width,size.height]);assert.ok(png.hasBlack);}
  assert.equal(wire(fixture.breps),before);assert.equal(wire(fixture.input),authored);
}
for (const item of cases) test(`authored ${item.kind}: exact existing input projects headlessly at both sizes`, async () => {
  await checkRenderedFixture(buildCase(item));
});
for (const item of originalVariantCases) test(`original authored ${item.id}: full chain and all outputs project headlessly at both sizes`, async () => {
  await checkRenderedFixture(buildOriginalCase(item));
});
// Existing fixed source predicates above are bounded regressions. They do not run STEP round-trip or qualify manufacturing.

function inside(polygon: readonly (readonly number[])[], point: readonly number[]) {
  let answer = false;
  for (let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
    const a=polygon[i],b=polygon[j];
    if ((a[1]>point[1])!==(b[1]>point[1]) && point[0]<(b[0]-a[0])*(point[1]-a[1])/(b[1]-a[1])+a[0]) answer=!answer;
  }
  return answer;
}
function segmentDistance(point:readonly number[],a:readonly number[],b:readonly number[]) {
  const x=b[0]-a[0],y=b[1]-a[1],l=x*x+y*y,t=l?Math.max(0,Math.min(1,((point[0]-a[0])*x+(point[1]-a[1])*y)/l)):0;
  return Math.hypot(point[0]-a[0]-t*x,point[1]-a[1]-t*y);
}
function splitNativePolygons(brep:Brep) {
  const eps=1024*Number.EPSILON*40,close=(a:readonly number[],b:readonly number[])=>a.length===b.length&&a.every((x,i)=>Math.abs(x-b[i])<=eps);
  const loops=new Map(brep.loops.map(row=>[row.id,row])),coedges=new Map(brep.coedges.map(row=>[row.id,row])),edges=new Map(brep.edges.map(row=>[row.id,row]));
  const named=(name:string)=>{const faces=brep.faces.filter(face=>face.name===name);assert.equal(faces.length,1);return faces[0];};
  const left=named('b.top.left'),right=named('b.top.right');
  const polygon=(face:typeof left,expected:readonly (readonly number[])[])=>{
    const surface=face.surface;assert.equal(surface.kind,'surface');if(surface.kind!=='surface')throw new Error('Native plane required.');
    assert.equal(surface.degreeU,1);assert.equal(surface.degreeV,1);assert.deepEqual(surface.knotsU,[0,0,1,1]);assert.deepEqual(surface.knotsV,[0,0,1,1]);assert.deepEqual(surface.weights,[[1,1],[1,1]]);
    assert.ok(surface.controlPoints.flat().every(point=>point[2]===10));assert.equal(face.sense,'forward');
    const du=surface.controlPoints[1][0].map((x,i)=>x-surface.controlPoints[0][0][i]),dv=surface.controlPoints[0][1].map((x,i)=>x-surface.controlPoints[0][0][i]);assert.ok(du[0]*dv[1]-du[1]*dv[0]>0);
    assert.equal(face.loops.length,1);const loop=loops.get(face.loops[0]);assert.ok(loop);assert.equal(loop.kind,'outer');assert.equal(loop.coedges.length,4);
    const rows=loop.coedges.map(id=>{const coedge=coedges.get(id);assert.ok(coedge);const edge=edges.get(coedge.edge);assert.ok(edge);const c=edge.curve;assert.equal(c.degree,1);assert.deepEqual(c.knots,[0,0,1,1]);assert.deepEqual(c.weights,[1,1]);assert.equal(c.controlPoints.length,2);const[a,b]=coedge.sense==='forward'?c.controlPoints:[...c.controlPoints].reverse();return{coedge,edge,a,b};});
    rows.forEach((row,i)=>{assert.equal(row.coedge.loop,loop.id);assert.equal(row.coedge.next,rows[(i+1)%4].coedge.id);assert.equal(row.coedge.prev,rows[(i+3)%4].coedge.id);assert.ok(close(row.b,rows[(i+1)%4].a));});
    assert.ok(expected.every(point=>rows.some(row=>close(row.a,point))));return rows;
  };
  const leftRows=polygon(left,[[0,0,10],[10,0,10],[25,30,10],[0,30,10]]),rightRows=polygon(right,[[10,0,10],[40,0,10],[40,30,10],[25,30,10]]);
  const shared=leftRows.filter(a=>rightRows.some(b=>a.edge===b.edge));assert.equal(shared.length,1);assert.ok(close(shared[0].edge.curve.controlPoints[0],[10,0,10])&&close(shared[0].edge.curve.controlPoints[1],[25,30,10]));
  const opposite=rightRows.find(row=>row.edge===shared[0].edge)!;assert.equal(shared[0].coedge.twin,opposite.coedge.id);assert.equal(opposite.coedge.twin,shared[0].coedge.id);assert.notEqual(shared[0].coedge.sense,opposite.coedge.sense);
  // Padded Boolean plane poles are not material bounds. Use full actual linear trim loops.
  for(const face of brep.faces){const surface=face.surface;assert.equal(surface.kind,'surface');if(surface.kind!=='surface')throw new Error('Fixed planar box required.');assert.equal(surface.degreeU,1);assert.equal(surface.degreeV,1);assert.deepEqual(surface.weights,[[1,1],[1,1]]);
    const poles=surface.controlPoints.flat(),axes=[0,1,2].filter(axis=>poles.every(point=>Math.abs(point[axis]-poles[0][axis])<=eps));assert.equal(axes.length,1);const axis=axes[0],offset=poles[0][axis];
    for(const loopId of face.loops){const loop=loops.get(loopId);assert.ok(loop);assert.equal(loop.kind,'outer');for(const id of loop.coedges){const coedge=coedges.get(id);assert.ok(coedge);const edge=edges.get(coedge.edge);assert.ok(edge);const curve=edge.curve;assert.equal(curve.degree,1);assert.deepEqual(curve.knots,[0,0,1,1]);assert.deepEqual(curve.weights,[1,1]);assert.equal(curve.controlPoints.length,2);for(const point of curve.controlPoints){assert.ok(Math.abs(point[axis]-offset)<=eps);assert.ok(point[2]>=-eps&&point[2]<=10+eps);}}}
  }
  return{left,right,leftRows,rightRows};
}
test('authored split-face: exact native left trim alone changes opaque material at both sizes',async()=>{
  const fixture=buildCase(cases.find(item=>item.id==='sf-plane-line')!),brep=fixture.breps[0],before=wire(fixture.breps),inputBefore=wire(fixture.input),native=splitNativePolygons(brep);
  assert.equal(brep.faces.filter(face=>face.id===native.left.id||face.name===native.left.id).length,1);
  const baseline=projectBreps(fixture.breps,{camera,segmentsPerQuarter:12,fills:[{bodyIndex:0,color:'#dbeafe'}]});
  const selected=projectBreps(fixture.breps,{camera,segmentsPerQuarter:12,fills:[{bodyIndex:0,color:'#dbeafe'},{bodyIndex:0,face:native.left.id,color:'#fed7aa'}]});
  assert.equal(wire(selected.views.map(view=>view.projection)),wire(baseline.views.map(view=>view.projection)));
  const orange=selected.fillSelections!.filter(row=>row.color==='#fed7aa');assert.deepEqual(orange,[{bodyIndex:0,faces:[native.left.id],color:'#fed7aa'}]);
  const blue=selected.fillSelections!.filter(row=>row.color==='#dbeafe');assert.equal(blue.length,1);assert.deepEqual([...blue[0].faces].sort(),brep.faces.filter(face=>face!==native.left).map(face=>face.id).sort());
  const pr=selected.views[0].projection;assert.ok(pr.toward[2]>0);const xy=(point:readonly number[]):[number,number]=>[point.reduce((sum,x,i)=>sum+x*pr.right[i],0),point.reduce((sum,x,i)=>sum+x*pr.up[i],0)];
  for(const size of sizes){const svg=renderSvg(selected,size),png=pngImage(await renderPng(selected,size)),dx=pr.max[0]-pr.min[0],dy=pr.max[1]-pr.min[1],scale=Math.min((size.width-2*size.padding)/dx,(size.height-2*size.padding)/dy),ox=(size.width-dx*scale)/2-pr.min[0]*scale,oy=(size.height+dy*scale)/2+pr.min[1]*scale;
    const transform=/<g data-view="camera" transform="translate\(([^)]+)\) scale\(([^)]+)\)">/.exec(svg);assert.ok(transform);assert.deepEqual(transform[1].split(' ').map(Number),[ox,oy]);assert.deepEqual(transform[2].split(' ').map(Number),[scale,-scale]);
    const polygons=[...svg.matchAll(/<path fill="(#[a-fA-F0-9]{6})" fill-rule="nonzero" stroke="none" d="([^"]*)"/g)].flatMap(match=>[...match[2].matchAll(/M\s+([^Z]+)Z/g)].map(ring=>{const values=ring[1].replaceAll('L',' ').trim().split(/\s+/).map(Number);assert.equal(values.length%2,0);assert.ok(values.every(Number.isFinite));return{color:match[1].toLowerCase(),points:Array.from({length:values.length/2},(_,i)=>values.slice(i*2,i*2+2))};}));
    for(const witness of [{point:[5,15,10],rows:native.leftRows,color:'#fed7aa',rgb:[254,215,170]},{point:[30,15,10],rows:native.rightRows,color:'#dbeafe',rgb:[219,234,254]}]){
      assert.ok(witness.rows.every(row=>(row.b[0]-row.a[0])*(witness.point[1]-row.a[1])-(row.b[1]-row.a[1])*(witness.point[0]-row.a[0])>0));
      const point=xy(witness.point);assert.ok(witness.rows.every(row=>segmentDistance(point,xy(row.a),xy(row.b))*scale>=4));
      assert.ok(selected.views[0].fills?.some(fill=>fill.color===witness.color&&fill.polygons.some(polygon=>inside(polygon,point))));assert.ok(polygons.some(polygon=>polygon.color===witness.color&&inside(polygon.points,point)));
      for(const edge of pr.edges)for(const piece of edge.pieces)if(piece.visible&&piece.ink!==false){const curve=piece.curve;assert.ok(curve.kind==='line'||curve.kind==='polyline');const points=curve.kind==='line'?[curve.a,curve.b]:curve.points;for(let i=1;i<points.length;i++)assert.ok(segmentDistance(point,points[i-1],points[i])*scale>=4);}
      assert.deepEqual(png.pixel(Math.floor(ox+point[0]*scale),Math.floor(oy-point[1]*scale)),witness.rgb);
    }
  }
  assert.equal(wire(fixture.breps),before);assert.equal(wire(fixture.input),inputBefore);
});

const couplingWeldmentCases = [
  {
    "id": "r12c-coupling-stepped-sleeve",
    "file": "r12c/coupling-stepped-sleeve.json",
    "sha256": "9d3f6ae4da59bc6f430a47dc7e6c7be179151ab3cbfde205d6f03ba5a7ae5c51",
    "qualifiedMembers": [
      {
        "id": "k",
        "kind": "coupling"
      }
    ],
    "highlights": [
      {
        "id": "coupling",
        "featureIds": [
          "k"
        ]
      }
    ]
  },
  {
    "id": "frk-accept-weldment-table",
    "file": "frk/accept-weldment-table.json",
    "sha256": "ff1a41c14dca63351644b344433f2774556fec017026f108e52effdd171745cb",
    "qualifiedMembers": [
      {
        "id": "n1",
        "kind": "gusset"
      },
      {
        "id": "n2",
        "kind": "gusset"
      },
      {
        "id": "n3",
        "kind": "gusset"
      },
      {
        "id": "n4",
        "kind": "gusset"
      },
      {
        "id": "n5",
        "kind": "end-cap"
      },
      {
        "id": "n6",
        "kind": "end-cap"
      },
      {
        "id": "n7",
        "kind": "end-cap"
      },
      {
        "id": "n8",
        "kind": "end-cap"
      },
      {
        "id": "bead_b0_part8_start",
        "kind": "weld-bead"
      },
      {
        "id": "bead_b0_part8_end",
        "kind": "weld-bead"
      },
      {
        "id": "bead_b0_part9_start",
        "kind": "weld-bead"
      },
      {
        "id": "bead_b0_part9_end",
        "kind": "weld-bead"
      },
      {
        "id": "bead_b0_part10_start",
        "kind": "weld-bead"
      },
      {
        "id": "bead_b0_part10_end",
        "kind": "weld-bead"
      },
      {
        "id": "bead_b0_part11_start",
        "kind": "weld-bead"
      },
      {
        "id": "bead_b0_part11_end",
        "kind": "weld-bead"
      }
    ],
    "highlights": [
      {
        "id": "gusset",
        "featureIds": [
          "n1",
          "n2",
          "n3",
          "n4"
        ]
      },
      {
        "id": "end-cap",
        "featureIds": [
          "n5",
          "n6",
          "n7",
          "n8"
        ]
      }
    ]
  }
] as const;

for (const item of couplingWeldmentCases) test(`original authored ${item.id}: complete native scene, four views and selected opaque material`, async () => {
  const fixture = buildOriginalCase(item), nativeBefore = wire(fixture.breps), inputBefore = wire(fixture.input);
  const ids = fixture.input.features.map(feature => feature.id);
  assert.deepEqual(fixture.snapshot.recomputation.evaluated, ids);
  assert.deepEqual(fixture.snapshot.recomputation.reused, []);
  // Supplemental literal metadata/trim checks are distinct from the original source wants above.
  const coupling = item.id === 'r12c-coupling-stepped-sleeve' ? admitCoupling(fixture.snapshot.outputs[0]) : undefined;
  if (!coupling) verifyTableReports(fixture.snapshot);
  await checkRenderedFixture(fixture);
  const fills = fixture.breps.map((_body, bodyIndex) => ({ bodyIndex, color: '#dbeafe' }));
  const baseline = projectBreps(fixture.breps, { camera, segmentsPerQuarter: 12, fills });
  const four = projectFourViews(fixture.breps, { segmentsPerQuarter: 12, fills });
  assert.deepEqual(four.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
  for (const view of four.views) {
    assert.ok([...view.projection.min, ...view.projection.max].every(Number.isFinite));
    assert.ok(view.projection.edges.some(edge => edge.pieces.some(piece => piece.visible && piece.ink !== false)));
  }
  const fourSize = { width: 1000, height: 1000, padding: 40, hiddenLines: false };
  const fourSvg = renderSvg(four, fourSize), fourBytes = await renderPng(four, fourSize), fourImage = pngImage(fourBytes);
  assert.deepEqual([fourImage.width, fourImage.height], [1000, 1000]);
  assert.ok(fourImage.hasBlack); assert.ok(!/NaN|Infinity|stroke-dasharray/.test(fourSvg));
  if (coupling) verifyCouplingTop(coupling, four, fourSvg, fourBytes);
  for (const selection of item.highlights) {
    const indices = fixture.snapshot.outputs.flatMap((output, index) => selection.featureIds.some(id => id === output.feature) ? [index] : []);
    assert.ok(indices.length > 0);
    assert.ok(selection.featureIds.every(id => fixture.snapshot.outputs.some(output => output.feature === id)));
    const selected = projectBreps(fixture.breps, { camera, segmentsPerQuarter: 12, fills: fixture.snapshot.outputs.flatMap((output, bodyIndex) => output.brep.faces.map(face => ({ bodyIndex, face: face.id, color: indices.includes(bodyIndex) ? '#fed7aa' : '#ffffff' }))) });
    assert.equal(wire(selected.views.map(view => view.projection)), wire(baseline.views.map(view => view.projection)));
    assert.deepEqual(selected.fillSelections?.map(row => ({ bodyIndex: row.bodyIndex, faces: [...row.faces].sort(), color: row.color })), fixture.breps.map((brep, bodyIndex) => ({ bodyIndex, faces: brep.faces.map(face => face.id).sort(), color: indices.includes(bodyIndex) ? '#fed7aa' : '#ffffff' })));
    for (const size of sizes) {
      const svg = renderSvg(selected, size), image = pngImage(await renderPng(selected, size));
      assert.deepEqual([image.width, image.height], [size.width, size.height]);
      assert.ok(image.hasBlack); assert.ok(!/NaN|Infinity|stroke-dasharray/.test(svg));
    }
  }
  assert.equal(wire(fixture.breps), nativeBefore); assert.equal(wire(fixture.input), inputBefore);
});

test('original authored fr-accept-tslot-frame: all twelve slotted members retain cut-list and native section checks', async () => {
  const fixture = buildOriginalCase({ id: 'fr-accept-tslot-frame', file: 'fr/accept-tslot-frame.json', sha256: '141452f4a52a015646264bf8d72a1a62c43da0837e99e44b94a58ca2945f2f6e', qualifiedMembers: [{ id: 'n0', kind: 'frame' }] });
  const before = wire(fixture.breps), inputBefore = wire(fixture.input);
  assert.deepEqual(fixture.input.features.map(feature => ({ id: feature.id, kind: feature.kind })), [{ id: 'n0', kind: 'frame' }]);
  assert.deepEqual(fixture.snapshot.recomputation.evaluated, ['n0']);
  assert.deepEqual(fixture.snapshot.recomputation.reused, []);
  assert.equal(fixture.snapshot.outputs.length, 12);
  const proof = verifyFrame(fixture.snapshot, fixture.source as unknown as TslotSource);
  assert.equal(proof.bodyCount, 12);
  assert.equal(proof.nativeMembers.length, 12);
  // Original cut-list density and wants are checked in verifyFrame; supplemental slot/bore geometry is separate.
  await checkRenderedFixture(fixture);
  const four = projectFourViews(fixture.breps, { segmentsPerQuarter: 12, fills: fixture.breps.map((_body, bodyIndex) => ({ bodyIndex, color: '#dbeafe' })) });
  assert.deepEqual(four.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
  assert.deepEqual(four.fillSelections?.map(row => ({ bodyIndex: row.bodyIndex, faces: [...row.faces].sort(), color: row.color })), fixture.breps.map((brep, bodyIndex) => ({ bodyIndex, faces: brep.faces.map(face => face.id).sort(), color: '#dbeafe' })));
  for (const view of four.views) {
    const p = view.projection;
    assert.ok([...p.min, ...p.max, ...p.right, ...p.up, ...p.toward].every(Number.isFinite));
    assert.ok(p.max.every((value, i) => value > p.min[i]));
    assert.ok(p.edges.some(edge => edge.pieces.some(piece => piece.visible && piece.ink !== false)));
  }
  const size = { width: 1000, height: 1000, padding: 40, hiddenLines: false }, svg = renderSvg(four, size), image = pngImage(await renderPng(four, size));
  assert.deepEqual([image.width, image.height], [1000, 1000]);
  assert.ok(image.hasBlack); assert.ok(!/NaN|Infinity|stroke-dasharray/.test(svg));
  assert.equal(wire(fixture.breps), before); assert.equal(wire(fixture.input), inputBefore);
});

// These original positive documents come from the owning kernel tests, not conformance JSON.
// The original blind case has its separate four-mode positive/negative TOP regression below.
const prismaticDetailCases = [
  {
    "kind": "rib",
    "sha256": "1e870415f266a9f0a8900048b457807bccfbbab22e6dc1de3f7c74a4f8d1496a",
    "featureIds": [
      "s",
      "base",
      "rib"
    ],
    "outputIds": [
      "rib"
    ]
  },
  {
    "kind": "profile-relief",
    "sha256": "918e1bd06ff6f05caed5ea881b918925edef5bfff59afac07b4ffaae145a1fea",
    "featureIds": [
      "s",
      "base",
      "ring",
      "stroke",
      "relief"
    ],
    "outputIds": [
      "relief"
    ]
  }
] as const;
for(const item of prismaticDetailCases)test(`original authored ${item.kind}: complete native prism and fixed TOP material`,async()=>{
 const bytes=readFileSync(resolve('test/fixtures/operation-matrix-prismatic',item.kind+'.json'));assert.equal(createHash('sha256').update(bytes).digest('hex'),item.sha256);
 const input=JSON.parse(bytes.toString()) as CadPartDocument,before=wire(input),snapshot=evaluateCadPart(input,undefined,{profile:true});
 assert.equal(wire(input),before);assert.equal(wire(snapshot.document),before);assert.deepEqual(snapshot.features.map(f=>({id:f.id,kind:f.kind})),input.features.map(f=>({id:f.id,kind:f.kind})));assert.deepEqual(input.features.map(f=>f.id),item.featureIds);assert.deepEqual(snapshot.outputs.map(o=>o.id),item.outputIds);assert.deepEqual(snapshot.recomputation.evaluated,input.features.filter(f=>f.kind!=='sketch').map(f=>f.id));assert.deepEqual(snapshot.recomputation.reused,[]);assert.ok(snapshot.profile);assert.deepEqual(Object.keys(snapshot.profile).sort(),[...item.featureIds].sort());for(const record of Object.values(snapshot.profile)){assert.ok(Number.isFinite(record.wallTime)&&record.wallTime>=0);assert.ok(Object.values(record.calls).every(n=>Number.isFinite(n)&&n>=0));}
 const native=verifyPrismaticNative(item.kind,snapshot),fixture={input,snapshot,breps:snapshot.outputs.map(o=>o.brep)},nativeBefore=wire(fixture.breps);
 await checkRenderedFixture(fixture);
 const four=projectFourViews(fixture.breps,{segmentsPerQuarter:12,fills:fixture.breps.map((_b,bodyIndex)=>({bodyIndex,color:'#dbeafe'}))});assert.deepEqual(four.views.map(v=>v.id),['front','top','right','iso']);const size={width:1000,height:1000,padding:40,hiddenLines:false},svg=renderSvg(four,size),png=await renderPng(four,size),image=pngImage(png);assert.deepEqual([image.width,image.height],[1000,1000]);assert.ok(image.hasBlack);verifyPrismaticTop(item.kind,native,fixture.breps[0],four,svg,png);assert.equal(wire(input),before);assert.equal(wire(fixture.breps),nativeBefore);
});

const originalBlindCase = {
  kind: 'blind-drill-hole', sha256: 'b5a3b8b0078e2287f057668b756b05a1c5fa693ad3069f904eb1819cfe90774e',
  featureIds: ['s', 'stock', 'drill'], outputIds: ['drill'],
} as const;
test('original authored blind-drill-hole: complete native cone and four-mode TOP have no false radial ink', async () => {
  const bytes = readFileSync(resolve('test/fixtures/operation-matrix-prismatic', originalBlindCase.kind + '.json'));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), originalBlindCase.sha256);
  assert.equal(originalBlindCase.sha256, blindInputSha256);
  const input = JSON.parse(bytes.toString()) as CadPartDocument, before = wire(input), snapshot = evaluateCadPart(input, undefined, { profile: true });
  assert.equal(wire(input), before); assert.equal(wire(snapshot.document), before);
  assert.deepEqual(snapshot.features.map(f => ({ id: f.id, kind: f.kind })), input.features.map(f => ({ id: f.id, kind: f.kind })));
  assert.deepEqual(input.features.map(f => f.id), originalBlindCase.featureIds);
  assert.deepEqual(snapshot.outputs.map(o => o.id), originalBlindCase.outputIds);
  assert.deepEqual(snapshot.outputs.map(o => o.feature), ['drill']);
  assert.deepEqual(snapshot.recomputation.evaluated, ['stock', 'drill']); assert.deepEqual(snapshot.recomputation.reused, []);
  assert.ok(snapshot.profile); assert.deepEqual(Object.keys(snapshot.profile).sort(), [...originalBlindCase.featureIds].sort());
  for (const record of Object.values(snapshot.profile)) { assert.ok(Number.isFinite(record.wallTime) && record.wallTime >= 0); assert.ok(Object.values(record.calls).every(n => Number.isFinite(n) && n >= 0)); }
  const proof = prepareBlindNativeProof(snapshot, () => {}), fixture = { input, snapshot, breps: snapshot.outputs.map(o => o.brep) }, nativeBefore = wire(snapshot.outputs.map(o => o.brep));
  // Existing helper checks default custom camera main/small. Physical absence proof is actual four TOP in every mode.
  await checkRenderedFixture(fixture);
  assert.equal(BLIND_MODES.length, 4);
  for (const mode of BLIND_MODES) {
    const four = projectFourViews(fixture.breps, { segmentsPerQuarter: 12, fills: fixture.breps.map((_b, bodyIndex) => ({ bodyIndex, color: '#dbeafe' })), ...mode });
    const size = { width: 1000, height: 1000, padding: 40, hiddenLines: false }, svg = renderSvg(four, size), png = await renderPng(four, size);
    verifyBlindTop(proof, four, svg, png, { width: 1000, height: 1000, padding: 40 });
  }
  assert.equal(wire(input), before); assert.equal(wire(fixture.breps), nativeBefore);
});
