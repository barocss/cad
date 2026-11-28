// Independent fixed-fixture physical assertions. No geometry work occurs at import.
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import type {CadPartSnapshot,Brep} from '@barocss/cad';
import type {ProjectionDocument} from '../src/index.js';
import {verifyFiniteNative} from './operation-matrix-prismatic-native.mjs';
import {verifyPrismaticTop} from './operation-matrix-prismatic.js';
import {parseBlackArcs,parsedLines,onArc} from './operation-matrix-svg.js';
export const ORIGINAL_INPUT_SHA256='b5a3b8b0078e2287f057668b756b05a1c5fa693ad3069f904eb1819cfe90774e';
export const BLIND_MODES=[{}, {tangentEdges:true}, {faceGuides:true}, {tangentEdges:true,faceGuides:true}] as const;
const E=1e-8,near=(a:number,b:number,t=E)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=t,`${a} vs ${b}`);
const dist=(a:readonly number[],b:readonly number[])=>Math.hypot(a[0]-b[0],a[1]-b[1]);
type Native=ReturnType<typeof verifyFiniteNative>;
export interface BlindNativeProof {native:Native;brep:Brep;topFaceId:string;owners:string[];lines:Array<{edgeId:string;owner:string;a:number[];b:number[]}>;scope:string}
/** Explicit geometry-preparation stage. Caller must save its raw native reports before this call. */
export function prepareBlindNativeProof(snapshot:CadPartSnapshot,persist:(name:string,value:unknown)=>void):BlindNativeProof {
 persist('snapshot-before-native-oracle',snapshot);
 assert.deepEqual(snapshot.document.features.map(f=>f.id),['s','stock','drill']);
 assert.equal(snapshot.outputs.length,1);const out=snapshot.outputs[0];assert.equal(out.id,'drill');assert.ok(out.brep);
 const native=verifyFiniteNative('blind-drill-hole',snapshot),b=out.brep;
 const tops=b.faces.filter(f=>f.name==='stock.top');assert.equal(tops.length,1);const top=tops[0];
 assert.equal(top.sense,'forward');assert.ok(top.surface.kind==='surface');assert.equal(top.surface.degreeU,1);assert.equal(top.surface.degreeV,1);
 for(const row of top.surface.controlPoints)for(const p of row)near(p[2],20);
 assert.equal(top.loops.length,2);const loops=top.loops.map(id=>{const a=b.loops.find(l=>l.id===id);assert.ok(a);return a;});
 const outer=loops.filter(l=>l.kind==='outer'),inner=loops.filter(l=>l.kind==='inner');assert.equal(outer.length,1);assert.equal(inner.length,1);assert.equal(outer[0].coedges.length,4);assert.equal(inner[0].coedges.length,2);
 const corners=[[0,0,20],[32,0,20],[32,24,20],[0,24,20]],lines:BlindNativeProof['lines']=[];const starts:number[][]=[],ends:number[][]=[];
 for(const cid of outer[0].coedges){const c=b.coedges.find(c=>c.id===cid);assert.ok(c);const e=b.edges.find(e=>e.id===c.edge);assert.ok(e);assert.ok(e.name);assert.equal(e.curve.degree,1);assert.equal(e.curve.controlPoints.length,2);assert.deepEqual(e.curve.weights,[1,1]);
  const a=e.curve.controlPoints[c.sense==='forward'?0:1],z=e.curve.controlPoints[c.sense==='forward'?1:0];for(const p of[a,z])assert.ok(corners.some(q=>q.every((x,i)=>Math.abs(x-p[i])<=E)));
  assert.ok((Math.abs(a[0]-z[0])<=E)!==(Math.abs(a[1]-z[1])<=E));starts.push(Array.from(a));ends.push(Array.from(z));lines.push({edgeId:e.id,owner:e.name,a:Array.from(a),b:Array.from(z)});
 }
 for(let i=0;i<4;i++)ends[i].forEach((x,j)=>near(x,starts[(i+1)%4][j]));for(const q of corners)assert.ok(starts.some(p=>p.every((x,i)=>Math.abs(x-q[i])<=E)));
 const circleOwners=native.topCircles.map(c=>{const e=b.edges.find(e=>e.id===c.edgeId);assert.ok(e?.name);assert.ok(inner[0].coedges.some(id=>b.coedges.find(c=>c.id===id)?.edge===e.id));return e.name;});assert.equal(circleOwners.length,2);
 native.topFaces=[{faceId:top.id,loops:[{loopId:outer[0].id,kind:'outer',points:starts,box:[0,0,32,24],z:20,area:768,edgeIds:lines.map(x=>x.edgeId),edges:lines.map(x=>({edgeId:x.edgeId,edgeName:x.owner}))}]}] as Native['topFaces'];
 const proof={native,brep:b,topFaceId:top.id,owners:[...lines.map(x=>x.owner),...circleOwners],lines,scope:'Fixed original blind drill only; no manufacturing or all-cone claim.'};assert.equal(new Set(proof.owners).size,6);persist('native-bound-top-proof',proof);return proof;
}
function pngRgb(png:Uint8Array,width:number,height:number){
 assert.deepEqual(Array.from(png.subarray(0,8)),[137,80,78,71,13,10,26,10]);const v=new DataView(png.buffer,png.byteOffset,png.byteLength);assert.deepEqual([v.getUint32(16),v.getUint32(20),v.getUint8(24),v.getUint8(25),v.getUint8(28)],[width,height,8,2,0]);const chunks:Uint8Array[]=[];
 for(let at=8;at<png.length;){const n=v.getUint32(at);assert.ok(at+n+12<=png.length);const kind=Buffer.from(png.subarray(at+4,at+8)).toString();if(kind==='IDAT')chunks.push(png.subarray(at+8,at+8+n));at+=n+12;}
 const stride=1+3*width,rows=inflateSync(Buffer.concat(chunks),{maxOutputLength:height*stride});assert.equal(rows.length,height*stride);for(let y=0;y<height;y++)assert.equal(rows[y*stride],0);
 return(x:number,y:number)=>{assert.ok(x>=0&&y>=0&&x<width&&y<height);return Array.from(rows.subarray(y*stride+1+3*x,y*stride+4+3*x));};
}
export function verifyBlindImageEnvelope(svg:string,png:Uint8Array,options:{width:number;height:number}){const m=/<svg\b[^>]*\bwidth="([^"]+)"[^>]*\bheight="([^"]+)"/.exec(svg);assert.ok(m);assert.equal(+m[1],options.width);assert.equal(+m[2],options.height);pngRgb(png,options.width,options.height);return{...options,rgb8:true};}
function topGroup(svg:string){assert.equal((svg.match(/data-view="top"/g)??[]).length,1);const start=svg.indexOf('<g data-view="top"');assert.ok(start>=0);let depth=0;for(const m of svg.slice(start).matchAll(/<\/?g\b[^>]*>/g)){depth+=m[0].startsWith('</')?-1:1;if(depth===0)return svg.slice(start,start+m.index!+m[0].length);}throw Error('Unclosed TOP');}
function segmentDistance(p:readonly number[],a:readonly number[],b:readonly number[]){const x=b[0]-a[0],y=b[1]-a[1],n=x*x+y*y,t=n?Math.max(0,Math.min(1,((p[0]-a[0])*x+(p[1]-a[1])*y)/n)):0;return dist(p,[a[0]+t*x,a[1]+t*y]);}
function inside(poly:readonly(readonly number[])[],p:readonly number[]){let yes=false;for(let i=0,j=poly.length-1;i<poly.length;j=i++){if(segmentDistance(p,poly[i],poly[j])<=E)return true;const a=poly[i],b=poly[j];if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])yes=!yes;}return yes;}
/** Pure consumed-record assertions: no CAD, evaluator, tessellator, HLR or renderer calls. */
export function verifyBlindTop(proof:BlindNativeProof,document:ProjectionDocument,svg:string,png:Uint8Array,options={width:1000,height:1000,padding:40}){
 assert.deepEqual(options,{width:1000,height:1000,padding:40});verifyBlindImageEnvelope(svg,png,options);
 const top=document.views.find(v=>v.id==='top');assert.ok(top);assert.equal(document.views.length,4);const p=top.projection;assert.deepEqual(p.right,[1,0,0]);assert.deepEqual(p.up,[0,1,0]);assert.deepEqual(p.toward,[0,0,1]);assert.deepEqual(p.min,[0,0]);assert.deepEqual(p.max,[32,24]);
 assert.ok(document.fillSelections?.length);for(const f of document.fillSelections!){assert.equal(f.bodyIndex,0);assert.equal(f.color,'#dbeafe');assert.deepEqual(new Set(f.faces),new Set(proof.brep.faces.map(x=>x.id)));}for(const f of top.fills??[])assert.equal(f.color,'#dbeafe');
 const visible=p.edges.filter(e=>e.pieces.some(s=>s.visible&&s.ink!==false));assert.equal(visible.length,6);assert.deepEqual(new Set(visible.map(e=>e.name)),new Set(proof.owners));for(const e of visible){assert.notEqual(e.faceGuide,true);assert.equal(e.pieces.filter(s=>s.visible&&s.ink!==false).length,1);}
 // Reuse unchanged finite native/raw/SVG complete intervals and full entrance circle proof.
 const coverage=verifyPrismaticTop('blind-drill-hole',proof.native,proof.brep,document,svg,png);
 const g=topGroup(svg),tm=/transform="translate\(([^)]+)\) scale\(([^)]+)\)"/.exec(g);assert.ok(tm);const [ox,oy]=tm[1].split(' ').map(Number),[scale,sy]=tm[2].split(' ').map(Number);near(scale,13.125);near(sy,-scale);near(ox,540);near(oy,407.5);const screen=(q:readonly number[])=>[ox+scale*q[0],oy-scale*q[1]];
 // Audit every stroked path, including guide-gray and hidden-gray: black parser alone cannot do this.
 const stack:Array<{stroke?:string;fill?:string;edge?:string}>=[{}],strokeOwners:string[]=[];
 for(const tag of g.match(/<[^>]*>/g)??[]){if(tag.startsWith('</')){if(/^<\/g>/.test(tag))stack.pop();continue;}const kind=/^<(\w+)/.exec(tag)?.[1],a:Record<string,string>={};for(const m of tag.matchAll(/([\w:-]+)="([^"]*)"/g))a[m[1]]=m[2];const prev=stack.at(-1)!,state={stroke:a.stroke??prev.stroke,fill:a.fill??prev.fill,edge:a['data-edge']??prev.edge};if(kind==='g'){stack.push(state);continue;}if(kind==='path'&&state.stroke&&state.stroke!=='none'){assert.equal(state.stroke,'#1e2026','No gray guide/hidden path in TOP');assert.equal(state.fill,'none');assert.ok(state.edge&&proof.owners.includes(state.edge));strokeOwners.push(state.edge!);}}
 assert.equal(stack.length,1);assert.equal(strokeOwners.length,6);assert.deepEqual(new Set(strokeOwners),new Set(proof.owners));
 const arcs=parseBlackArcs('<svg>'+g+'</svg>'),lines=parsedLines.map(x=>({edge:x.edge,a:x.a.slice(),b:x.b.slice()}));assert.equal(arcs.length,2);assert.equal(lines.length,4);
 const rgb=pngRgb(png,1000,1000),pixels=(q:number[])=>{const a:Array<{x:number;y:number;rgb:number[]}>=[];for(let y=Math.floor(q[1])-2;y<=Math.floor(q[1])+2;y++)for(let x=Math.floor(q[0])-2;x<=Math.floor(q[0])+2;x++)if(Math.hypot(x+.5-q[0],y+.5-q[1])<=2)a.push({x,y,rgb:rgb(x,y)});assert.ok(a.length);return a;};
 const ink=(q:number[])=>{assert.ok(pixels(q).some(x=>x.rgb.every(v=>v<=128)),'Native-bound fixed two-pixel CPU ink');};
 const rim=[];for(let k=0;k<24;k++){const phase=(k+.5)*2*Math.PI/24,world=[10+4*Math.cos(phase),9+4*Math.sin(phase)],pixel=screen(world);assert.ok(arcs.some(a=>onArc(a,pixel,E*scale)));ink(pixel);rim.push({phase,world,pixel});}
 const stock=[];for(const l of proof.lines){const world=[(l.a[0]+l.b[0])/2,(l.a[1]+l.b[1])/2],pixel=screen(world);assert.ok(lines.some(a=>a.edge===l.owner&&segmentDistance(pixel,a.a,a.b)<=E*scale));ink(pixel);stock.push({owner:l.owner,world,pixel});}
 const fills=[...g.matchAll(/<path fill="(#[a-fA-F0-9]{6})" fill-rule="nonzero" stroke="none" d="([^"]*)"/g)].flatMap(m=>[...m[2].matchAll(/M\s+([^Z]+)Z/g)].map(r=>{const a=r[1].replaceAll('L',' ').trim().split(/\s+/).map(Number);return{color:m[1],poly:Array.from({length:a.length/2},(_,i)=>a.slice(i*2,i*2+2))};}));
 const negatives=[];for(const world of[[7,9],[8,9],[9,9],[11,9],[12,9],[13,9]]){const pixel=screen(world),rho=dist(world,[10,9]);assert.ok(rho>0&&rho<4);const nativeBoundaryClearance=Math.min(4-rho,world[0],32-world[0],world[1],24-world[1]);assert.ok(nativeBoundaryClearance*scale>4);
  let clearance=Infinity;for(const l of lines)clearance=Math.min(clearance,segmentDistance(pixel,l.a,l.b));for(const a of arcs){const n=dist(pixel,a.c),r=Math.hypot(a.u[0],a.u[1]),nearest=[a.c[0]+r*(pixel[0]-a.c[0])/n,a.c[1]+r*(pixel[1]-a.c[1])/n];if(onArc(a,nearest,E*scale))clearance=Math.min(clearance,Math.abs(n-r));else for(const t of[a.t,a.t+a.d])clearance=Math.min(clearance,dist(pixel,[a.c[0]+a.u[0]*Math.cos(t)+a.v[0]*Math.sin(t),a.c[1]+a.u[1]*Math.cos(t)+a.v[1]*Math.sin(t)]));}assert.ok(clearance>4);
  assert.ok(top.fills?.some(f=>f.color==='#dbeafe'&&f.polygons.some(poly=>inside(poly,world))));assert.ok(fills.some(f=>f.color==='#dbeafe'&&inside(f.poly,world)));const samples=pixels(pixel);for(const q of samples)assert.deepEqual(q.rgb,[219,234,254],'Deep cone material stays blue; no black/gray radial ink');negatives.push({world,pixel,nativeBoundaryClearance,actualSvgInkClearancePx:clearance,samples});
 }
 return{scope:'One requested option mode, four-layout TOP only; caller must require all four modes. Complete native/raw/independent SVG six-owner boundary; 24 circle and four stock CPU ink witnesses; six blue no-radial witnesses. Not an exposed-cone or general visibility proof.',coverage,allStrokedPathOwners:strokeOwners,rim,stock,negatives,rasterBudget:{radiusPx:2,maxRgb:128,strokeWidthPx:1.6,arcSagPx:4*scale*(1-Math.cos(Math.PI/64)),materialClearancePx:4}};
}
