// All actual snapshots are projected; only pre-image source-fixed rows have bounded physical witnesses.
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import {exactWitnessPlan} from './exact-witnesses.mjs';
import {EXACT_OWNER_UNITS} from './exact-source.mjs';
export {exactWitnessPlan};
const own=(value,key)=>{const descriptor=Object.getOwnPropertyDescriptor(value,key);assert.ok(descriptor&&Object.hasOwn(descriptor,'value'));return descriptor.value;};
function inside(point,polygon){
 assert.ok(polygon.length>=3);let result=false;
 for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){
  const a=polygon[j],b=polygon[i],cross=(b[0]-a[0])*(point[1]-a[1])-(b[1]-a[1])*(point[0]-a[0]);
  if(cross===0&&point[0]>=Math.min(a[0],b[0])&&point[0]<=Math.max(a[0],b[0])&&point[1]>=Math.min(a[1],b[1])&&point[1]<=Math.max(a[1],b[1]))return true;
  if((a[1]>point[1])!==(b[1]>point[1])&&point[0]<(b[0]-a[0])*(point[1]-a[1])/(b[1]-a[1])+a[0])result=!result;
 }return result;
}
function png(bytes){
 assert.deepEqual([...bytes.subarray(0,8)],[137,80,78,71,13,10,26,10]);const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),width=data.getUint32(16),height=data.getUint32(20);assert.equal(bytes[24],8);assert.equal(bytes[25],2);const parts=[];
 for(let at=8;at<bytes.length;){const size=data.getUint32(at);assert.ok(at+size+12<=bytes.length);if(String.fromCharCode(...bytes.subarray(at+4,at+8))==='IDAT')parts.push(bytes.subarray(at+8,at+8+size));at+=size+12;}
 const rows=inflateSync(Buffer.concat(parts));assert.equal(rows.length,height*(width*3+1));let nonwhite=0;for(let y=0;y<height;y++){assert.equal(rows[y*(width*3+1)],0);for(let x=0;x<width;x++){const at=y*(width*3+1)+1+x*3;if(rows[at]!==255||rows[at+1]!==255||rows[at+2]!==255)nonwhite++;}}
 return{width,height,nonwhite,pixel(x,y){assert.ok(Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&x<width&&y>=0&&y<height);const at=y*(width*3+1)+1+x*3;return[...rows.subarray(at,at+3)];}};
}

export function assertExactRawWitness(document,spec){
 const view=document.views.find(row=>row.id===spec.view);assert.ok(view);const frame=view.projection,rows=[];
 for(const [role,world,material,rgb]of [['material',spec.materialWorld,true,[219,234,254]],['void',spec.voidWorld,false,[255,255,255]]]){
  const point=[frame.right,frame.up].map(axis=>axis.reduce((sum,n,i)=>sum+n*world[i],0)),covered=(view.fills??[]).some(fill=>fill.polygons.some(polygon=>inside(point,polygon)));assert.equal(covered,material,role+' source-fixed '+spec.view+' fill');rows.push({role,point,rgb});
 }
 return rows;
}
function bindWitnessBody(snapshot,document){
 assert.equal(own(snapshot.outputs,'length'),1,'Source-fixed witnesses need the original single w body.');assert.equal(snapshot.breps.length,1);const output=own(snapshot.outputs,'0'),brep=own(output,'brep');assert.equal(brep,snapshot.breps[0]);assert.deepEqual(brep.source,{family:'sweep-curve',id:'w'});assert.equal(output.representation,'curved');assert.deepEqual(document.fillSelections,[{bodyIndex:0,faces:brep.faces.map(face=>face.id),color:'#dbeafe'}]);
}
export async function assertExactPublicImages(capture,api,{unit,asset,document:recordDocument}={}){
 assert.equal(capture.nativePassed,true);assert.equal(capture.acceptanceMode,'in-memory-original-assertions');assert.ok(unit==='arc'||unit==='straight');assert.equal(capture.sourceProof?.unit,unit,'Source unit must match before projection.');assert.equal(capture.sourceProof?.sha256,EXACT_OWNER_UNITS[unit].sha256,'Whole original owner must match before projection.');assert.equal(capture.sourceProof?.owner,EXACT_OWNER_UNITS[unit].name);
 const state={cases:[],errors:[],snapshotsObserved:capture.snapshots.length,projectionCalls:0,renderCalls:0,witnessPairs:0,wholeImageQualified:false,generalPhysicalQualified:false,exactTorusClaim:false},within=new Map(),seenSpecs=new Set(),specs=exactWitnessPlan.witnesses.filter(row=>row.owner==='exact-'+unit+'-sweep');
 for(const snapshot of capture.snapshots){
  const ordinal=within.get(snapshot.callback)??0;within.set(snapshot.callback,ordinal+1);const spec=specs.find(row=>row.callbackIndex===snapshot.callback&&row.snapshotWithinCallback===ordinal),row={snapshot:snapshot.ordinal,callback:snapshot.callback,withinCallback:ordinal,outputs:snapshot.outputs,breps:snapshot.breps,documents:[]};state.cases.push(row);
  try{
   assert.equal(snapshot.complete,true);const length=own(snapshot.outputs,'length');assert.equal(length,snapshot.occurrences.length);assert.equal(length,snapshot.breps.length);for(let i=0;i<length;i++){assert.equal(own(snapshot.outputs,String(i)),snapshot.occurrences[i].output);assert.equal(snapshot.breps[i],snapshot.occurrences[i].brep);}
   const options={segmentsPerQuarter:12,fills:[{bodyIndex:0,color:'#dbeafe'}]},single=api.projectBreps(snapshot.breps,{...options,camera:{position:[340,-420,300],target:[65,0,65],up:[0,0,1]}});state.projectionCalls++;row.documents.push({id:'single',document:single});if(recordDocument)await recordDocument(snapshot.ordinal,'single',single);
   const four=api.projectFourViews(snapshot.breps,options);state.projectionCalls++;row.documents.push({id:'four',document:four});if(recordDocument)await recordDocument(snapshot.ordinal,'four',four);assert.deepEqual(single.views.map(view=>view.id),['camera']);assert.deepEqual(four.views.map(view=>view.id),['front','top','right','iso']);
   let witnesses=[];if(spec){bindWitnessBody(snapshot,four);witnesses=assertExactRawWitness(four,spec);}
   for(const layout of [{id:'single',document:single,width:900,height:700,padding:40},{id:'small',document:single,width:320,height:240,padding:16},{id:'four',document:four,width:1000,height:1000,padding:40}]){
    const options={width:layout.width,height:layout.height,padding:layout.padding,hiddenLines:false},svg=api.renderSvg(layout.document,options);state.renderCalls++;const bytes=await api.renderPng(layout.document,options);state.renderCalls++;const image=png(bytes);assert.deepEqual([image.width,image.height],[layout.width,layout.height]);assert.ok(image.nonwhite>0);assert.ok(svg.includes('width="'+layout.width+'" height="'+layout.height+'" viewBox="0 0 '+layout.width+' '+layout.height+'"'));assert.match(svg,/<svg/);assert.doesNotMatch(svg,/stroke-dasharray|<image|data:image|<text|<canvas|<foreignObject/);assert.match(svg,/fill="#dbeafe"/);
    if(layout.id==='four'&&spec){const match=svg.match(new RegExp('<g data-view="'+spec.view+'" transform="translate\\(([^ ]+) ([^)]+)\\) scale\\(([^ ]+) ([^)]+)\\)">'));assert.ok(match);const [ox,oy,sx,sy]=match.slice(1).map(Number);assert.ok([ox,oy,sx,sy].every(Number.isFinite));for(const witness of witnesses)assert.deepEqual(image.pixel(Math.floor(ox+sx*witness.point[0]),Math.floor(oy+sy*witness.point[1])),witness.rgb,witness.role+' source-fixed '+spec.view+' pixel');state.witnessPairs++;seenSpecs.add(spec);}
    if(asset){await asset(snapshot.ordinal,layout.id+'.svg',svg);await asset(snapshot.ordinal,layout.id+'.png',bytes);}
   }
  }catch(reason){state.errors.push({snapshot:snapshot.ordinal,reason});}
 }
 state.missingWitnessPairs=specs.filter(spec=>!seenSpecs.has(spec));return state;
}
