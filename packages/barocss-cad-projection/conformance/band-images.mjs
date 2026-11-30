// Public rendering of every actual Band producer group; no native query or reconstructed BRep.
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import {BAND_OWNER} from './band-source.mjs';
const own=(value,key)=>{const descriptor=Object.getOwnPropertyDescriptor(value,key);assert.ok(descriptor&&Object.hasOwn(descriptor,'value'));return descriptor.value;};
function png(bytes){
 assert.deepEqual([...bytes.subarray(0,8)],[137,80,78,71,13,10,26,10]);const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),width=data.getUint32(16),height=data.getUint32(20);assert.equal(bytes[24],8);assert.equal(bytes[25],2);const parts=[];
 for(let at=8;at<bytes.length;){const size=data.getUint32(at);assert.ok(at+size+12<=bytes.length);if(String.fromCharCode(...bytes.subarray(at+4,at+8))==='IDAT')parts.push(bytes.subarray(at+8,at+8+size));at+=size+12;}
 const rows=inflateSync(Buffer.concat(parts));assert.equal(rows.length,height*(width*3+1));let nonwhite=0;for(let y=0;y<height;y++){assert.equal(rows[y*(width*3+1)],0);for(let x=0;x<width;x++){const at=y*(width*3+1)+1+x*3;if(rows[at]!==255||rows[at+1]!==255||rows[at+2]!==255)nonwhite++;}}
 return{width,height,nonwhite,pixel(x,y){assert.ok(Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&x<width&&y>=0&&y<height);const at=y*(width*3+1)+1+x*3;return[...rows.subarray(at,at+3)];}};
}


function inside(point,polygon){
 assert.ok(polygon.length>=3);let result=false;
 for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){
  const a=polygon[j],b=polygon[i],cross=(b[0]-a[0])*(point[1]-a[1])-(b[1]-a[1])*(point[0]-a[0]);
  if(cross===0&&point[0]>=Math.min(a[0],b[0])&&point[0]<=Math.max(a[0],b[0])&&point[1]>=Math.min(a[1],b[1])&&point[1]<=Math.max(a[1],b[1]))return true;
  if((a[1]>point[1])!==(b[1]>point[1])&&point[0]<(b[0]-a[0])*(point[1]-a[1])/(b[1]-a[1])+a[0])result=!result;
 }return result;
}
// DISTINCT Number/raw-fill/aggregate-RGB CI only. Strong historical geometry/4px/default-report oracle remains HELD.
export const BAND_CI_TOP_TARGETS=[
 {id:'sheet-0',world:[14*Math.cos(Math.PI/4),14*Math.sin(Math.PI/4),18],material:true},
 {id:'sheet-1',world:[14*Math.cos(5*Math.PI/4),14*Math.sin(5*Math.PI/4),18],material:true},
 {id:'e2-top-center',world:[0,0,30],material:true},
 {id:'e1-foreground-1',world:[58/3,0,5],material:true},
 {id:'e1-foreground--1',world:[-58/3,0,5],material:true},
 {id:'complete-scene-void',world:[20.5,0,15],material:false},
];
export function assertBandCITopRaw(group,document){
 assert.equal(group.ordinal,0);assert.equal(group.callback,0);assert.equal(group.api,'evaluateCadPart');assert.equal(group.kind,'part');assertBandGroupReferences(group);assert.deepEqual(group.occurrences.map(row=>row.output.id),['e1','e2','band']);assert.deepEqual(group.breps.map(brep=>brep.source),[{family:'prismatic-solid',id:'band'},{family:'prismatic-solid',id:'band'},{family:'band-surface',id:'band'}]);assert.deepEqual(document.fillSelections,group.breps.map((brep,bodyIndex)=>({bodyIndex,faces:brep.faces.map(face=>face.id),color:'#dbeafe'})));
 const top=document.views.find(view=>view.id==='top');assert.ok(top);assert.deepEqual(top.projection.right,[1,0,0]);assert.deepEqual(top.projection.up,[0,1,0]);assert.deepEqual(top.projection.toward,[0,0,1]);
 return BAND_CI_TOP_TARGETS.map(target=>{const point=[top.projection.right,top.projection.up].map(axis=>axis.reduce((sum,n,i)=>sum+n*target.world[i],0));assert.ok(point.every(Number.isFinite));const covered=(top.fills??[]).some(fill=>fill.polygons.some(polygon=>inside(point,polygon)));assert.equal(covered,target.material,target.id+' bounded CI TOP fill');return{...target,point,rgb:target.material?[219,234,254]:[255,255,255]};});
}
function assertCIPixels(targets,svg,image){const match=svg.match(/<g data-view="top" transform="translate\(([^ ]+) ([^)]+)\) scale\(([^ ]+) ([^)]+)\)">/);assert.ok(match);const [ox,oy,sx,sy]=match.slice(1).map(Number);assert.ok([ox,oy,sx,sy].every(Number.isFinite));assert.ok(sx>0&&sy<0);for(const target of targets)assert.deepEqual(image.pixel(Math.floor(ox+sx*target.point[0]),Math.floor(oy+sy*target.point[1])),target.rgb,target.id+' bounded CI TOP aggregate pixel');}
export function assertBandGroupReferences(group){
 assert.equal(group.complete,true);assert.ok(group.breps.length>0);
 if(group.kind==='part'){
  assert.equal(group.result,group.snapshot.snapshot);assert.equal(group.outputs,own(group.result,'outputs'));assert.equal(group.outputs,group.snapshot.outputs);assert.equal(group.occurrences,group.snapshot.occurrences);assert.equal(group.breps,group.snapshot.breps);const length=own(group.outputs,'length');assert.equal(length,group.occurrences.length);assert.equal(length,group.breps.length);
  for(let i=0;i<length;i++){assert.equal(own(group.outputs,String(i)),group.occurrences[i].output);assert.equal(own(group.occurrences[i].output,'brep'),group.occurrences[i].brep);assert.equal(group.breps[i],group.occurrences[i].brep);}
 }else{assert.equal(group.kind,'directBandResult');assert.equal(group.breps.length,1);assert.equal(group.brep,own(group.result,'brep'));assert.equal(group.breps[0],group.brep);}
}
export async function assertBandPublicImages(capture,api,{asset,document:recordDocument}={}){
 assert.equal(capture.nativePassed,true);assert.equal(capture.acceptanceMode,'in-memory-original-assertions');assert.equal(capture.sourceProof?.unit,'band');assert.equal(capture.sourceProof?.owner,BAND_OWNER.name);assert.equal(capture.sourceProof?.sha256,BAND_OWNER.sha256);
 const state={cases:[],errors:[],groupsObserved:capture.producerGroups.length,projectionAttempts:0,projectionCalls:0,projectionValidated:0,renderAttempts:0,renderCalls:0,renderValidated:0,assetAttempts:0,assetCalls:0,boundedCIPoints:0,strongHistoricalPhysicalOracle:'HELD_MISSING_ORIGINAL_DEFAULT_REPORTS',wholeImageQualified:false,generalPhysicalQualified:false},note=(stage,reason,extra={})=>state.errors.push({stage,reason,...extra});
 for(const group of capture.producerGroups){
  const row={group:group.ordinal,callback:group.callback,kind:group.kind,result:group.result,breps:group.breps,documents:[],renders:[]};state.cases.push(row);try{assertBandGroupReferences(group);}catch(reason){note('live-reference-validation',reason,{group:group.ordinal});continue;}
  const options={segmentsPerQuarter:12,fills:group.breps.map((_,bodyIndex)=>({bodyIndex,color:'#dbeafe'}))},documents=new Map();
  for(const [id,project]of [['single',()=>api.projectBreps(group.breps,{...options,camera:{position:[340,-420,300],target:[65,0,65],up:[0,0,1]}})],['four',()=>api.projectFourViews(group.breps,options)]]){
   let document;state.projectionAttempts++;try{document=project();state.projectionCalls++;row.documents.push({id,document});if(recordDocument)await recordDocument(group.ordinal,id,document);assert.deepEqual(document.views.map(view=>view.id),id==='single'?['camera']:['front','top','right','iso']);assert.deepEqual(document.fillSelections,group.breps.map((brep,bodyIndex)=>({bodyIndex,faces:brep.faces.map(face=>face.id),color:'#dbeafe'})));documents.set(id,document);state.projectionValidated++;}catch(reason){note('projection-or-document-sink',reason,{group:group.ordinal,id});}
  }
  let ciTargets;const rendered=new Map();if(group.ordinal===0&&documents.has('four'))try{ciTargets=assertBandCITopRaw(group,documents.get('four'));}catch(reason){note('bounded-ci-raw',reason,{group:group.ordinal});}
  for(const layout of [{id:'single',document:'single',width:900,height:700,padding:40},{id:'small',document:'single',width:320,height:240,padding:16},{id:'four',document:'four',width:1000,height:1000,padding:40}]){
   if(!documents.has(layout.document))continue;const document=documents.get(layout.document),options={width:layout.width,height:layout.height,padding:layout.padding,hiddenLines:false};
   for(const format of ['svg','png']){
    let value;const render={layout:layout.id,format,outcome:'pending',validated:false};row.renders.push(render);state.renderAttempts++;try{value=format==='svg'?api.renderSvg(document,options):await api.renderPng(document,options);state.renderCalls++;render.outcome='returned';render.value=value;if(format==='svg'){assert.ok(typeof value==='string');assert.ok(value.includes('width="'+layout.width+'" height="'+layout.height+'" viewBox="0 0 '+layout.width+' '+layout.height+'"'));assert.match(value,/<svg/);assert.doesNotMatch(value,/stroke-dasharray|<image|data:image|<text|<canvas|<foreignObject/);assert.match(value,/fill="#dbeafe"/);}else{assert.ok(value instanceof Uint8Array);const image=png(value);assert.deepEqual([image.width,image.height],[layout.width,layout.height]);assert.ok(image.nonwhite>0);if(layout.id==='four'&&ciTargets){assertCIPixels(ciTargets,rendered.get('four.svg'),image);state.boundedCIPoints=ciTargets.length;}}rendered.set(layout.id+'.'+format,value);state.renderValidated++;render.validated=true;}catch(reason){if(render.outcome==='pending')render.outcome='threw';render.reasonPresent=true;render.reason=reason;note('render-or-format',reason,{group:group.ordinal,layout:layout.id,format});continue;}
    if(asset)try{state.assetAttempts++;await asset(group.ordinal,layout.id+'.'+format,value);state.assetCalls++;}catch(reason){note('asset-sink',reason,{group:group.ordinal,layout:layout.id,format});}
   }
  }
 }
 return state;
}
