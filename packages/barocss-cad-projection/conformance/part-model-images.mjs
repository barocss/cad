// All actual model/mesh/empty batches use existing strict Scene APIs. No native query or mesh reconstruction.
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import {PART_MODEL_OWNER} from './part-model-source.mjs';
const own=(v,key)=>{const d=Object.getOwnPropertyDescriptor(v,key);assert.ok(d&&Object.hasOwn(d,'value'));return d.value;};
function png(bytes){
 assert.deepEqual([...bytes.subarray(0,8)],[137,80,78,71,13,10,26,10]);const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),width=data.getUint32(16),height=data.getUint32(20);assert.equal(bytes[24],8);assert.equal(bytes[25],2);const parts=[];
 for(let at=8;at<bytes.length;){const size=data.getUint32(at);assert.ok(at+size+12<=bytes.length);if(String.fromCharCode(...bytes.subarray(at+4,at+8))==='IDAT')parts.push(bytes.subarray(at+8,at+8+size));at+=size+12;}
 const rows=inflateSync(Buffer.concat(parts));assert.equal(rows.length,height*(width*3+1));let nonwhite=0;for(let y=0;y<height;y++){assert.equal(rows[y*(width*3+1)],0);for(let x=0;x<width;x++){const at=y*(width*3+1)+1+x*3;if(rows[at]!==255||rows[at+1]!==255||rows[at+2]!==255)nonwhite++;}}
 return{width,height,nonwhite,pixel(x,y){assert.ok(Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&x<width&&y>=0&&y<height);const at=y*(width*3+1)+1+x*3;return[...rows.subarray(at,at+3)];}};
}


export function partModelSceneItems(group){
 assert.equal(group.complete,true);const prefix='original-'+group.ordinal;
 if(group.kind==='mesh'){assert.equal(group.positions,own(group.result,'positions'));assert.equal(group.indices,own(group.result,'indices'));return[{kind:'mesh',id:prefix+'-mesh',positions:group.positions,indices:group.indices,open:false}];}
 assert.equal(group.kind,'model');assert.equal(group.result,group.snapshot.snapshot);assert.equal(group.outputs,own(group.result,'outputs'));assert.equal(group.outputs,group.snapshot.outputs);assert.equal(group.occurrences,group.snapshot.occurrences);assert.equal(group.breps,group.snapshot.breps);const length=own(group.outputs,'length');assert.equal(length,group.occurrences.length);assert.equal(length,group.breps.length);
 if(length===0)return[{kind:'empty',id:prefix+'-empty',reason:'Original '+group.api+' call '+group.call+' returned a complete snapshot with outputs.length=0.'}];
 const items=[];for(let index=0;index<length;index++){assert.equal(own(group.outputs,String(index)),group.occurrences[index].output);assert.equal(own(group.occurrences[index].output,'brep'),group.occurrences[index].brep);assert.equal(group.breps[index],group.occurrences[index].brep);items.push({kind:'brep',id:prefix+'-output-'+index,brep:group.breps[index]});}return items;
}
function partialDocument(reason){try{const d=Object.getOwnPropertyDescriptor(reason,'document');return d&&Object.hasOwn(d,'value')?d.value:undefined;}catch{return undefined;}}
export async function assertPartModelPublicImages(capture,api,{document:documentSink,asset}={}){
 assert.equal(capture.nativePassed,true);assert.equal(capture.acceptanceMode,'in-memory-original-assertions');assert.equal(capture.sourceProof?.unit,'part-model');assert.equal(capture.sourceProof?.owner,PART_MODEL_OWNER.name);assert.equal(capture.sourceProof?.sha256,PART_MODEL_OWNER.sha256);
 const state={cases:[],errors:[],groupsObserved:capture.producerGroups.length,projectionAttempts:0,projectionReturns:0,projectionValidated:0,renderAttempts:0,renderReturns:0,renderValidated:0,assetAttempts:0,assetReturns:0,emptyGroups:0,meshGroups:0,wholeImageQualified:false,generalPhysicalQualified:false,sparseCIImplemented:false},note=(stage,reason,extra={})=>state.errors.push({stage,reasonPresent:true,reason,...extra});
 for(const group of capture.producerGroups){
  const row={group:group.ordinal,kind:group.kind,result:group.result,documents:[],renders:[]};state.cases.push(row);let items;
  try{items=partModelSceneItems(group);row.items=items;}catch(reason){note('actual-reference-admission',reason,{group:group.ordinal});continue;}
  const empty=items.every(item=>item.kind==='empty');if(empty)state.emptyGroups++;if(group.kind==='mesh')state.meshGroups++;
  const options={strict:true,segmentsPerQuarter:12,...(!empty?{fills:items.filter(item=>item.kind==='mesh'||(item.kind==='brep'&&item.brep.faces.length>0)).map(item=>({item:item.id,color:'#dbeafe'}))}:{})},documents=new Map();
  for(const [id,project]of [['single',()=>api.projectGeometry(items,{...options,camera:{position:[340,-420,300],target:[65,0,65],up:[0,0,1]}})],['four',()=>api.projectGeometryFourViews(items,options)]]){
   const attempt={id,outcome:'pending'};row.documents.push(attempt);state.projectionAttempts++;
   try{attempt.document=project();attempt.outcome='returned';state.projectionReturns++;if(documentSink)await documentSink(group.ordinal,id,attempt.document);const doc=attempt.document;assert.equal(doc.complete,true);assert.equal(doc.partial,false);assert.deepEqual(doc.views.map(view=>view.id),id==='single'?['camera']:['front','top','right','iso']);assert.deepEqual(doc.coverage.map(receipt=>receipt.id),items.map(item=>item.id));assert.ok(doc.coverage.every(receipt=>receipt.status!=='failed'&&receipt.skipped!==true));
    if(empty){assert.ok(doc.coverage.every(receipt=>receipt.status==='empty'&&typeof receipt.reason==='string'&&receipt.reason.length>0));assert.ok(doc.views.every(view=>view.projection.edges.length===0));}documents.set(id,doc);state.projectionValidated++;
   }catch(reason){attempt.reasonPresent=true;attempt.reason=reason;if(attempt.outcome==='pending'){attempt.outcome='threw';attempt.document=partialDocument(reason);if(attempt.document&&documentSink)try{await documentSink(group.ordinal,id,attempt.document);}catch(sinkReason){note('partial-document-sink',sinkReason,{group:group.ordinal,id});}}note('scene-or-document-validation',reason,{group:group.ordinal,id});}
  }
  for(const layout of [{id:'single',document:'single',width:900,height:700,padding:40},{id:'small',document:'single',width:320,height:240,padding:16},{id:'four',document:'four',width:1000,height:1000,padding:40}]){
   if(!documents.has(layout.document))continue;const document=documents.get(layout.document),renderEmpty=document.coverage.every(receipt=>receipt.status==='empty'&&receipt.skipped!==true),options={width:layout.width,height:layout.height,padding:layout.padding,hiddenLines:false};
   for(const format of ['svg','png']){
    const render={layout:layout.id,format,outcome:'pending',validated:false};row.renders.push(render);state.renderAttempts++;
    try{render.value=format==='svg'?api.renderSvg(document,options):await api.renderPng(document,options);render.outcome='returned';state.renderReturns++;
     // Real optional sinks see actual return BEFORE format/dimension/image assertions. No no-op durability flag.
     if(asset){state.assetAttempts++;try{await asset(group.ordinal,layout.id+'.'+format,render.value);state.assetReturns++;render.sinkReturned=true;}catch(reason){render.sinkReasonPresent=true;render.sinkReason=reason;note('asset-sink',reason,{group:group.ordinal,layout:layout.id,format});}}
     if(format==='svg'){assert.equal(typeof render.value,'string');assert.ok(render.value.includes('width="'+layout.width+'" height="'+layout.height+'" viewBox="0 0 '+layout.width+' '+layout.height+'"'));assert.doesNotMatch(render.value,/stroke-dasharray|<image|data:image|<text|<canvas|<foreignObject/);if(renderEmpty)assert.doesNotMatch(render.value,/<path\b/);else assert.match(render.value,/<path\b/);}
     else{assert.ok(render.value instanceof Uint8Array);const image=png(render.value);assert.deepEqual([image.width,image.height],[layout.width,layout.height]);assert.ok(renderEmpty?image.nonwhite===0:image.nonwhite>0);}
     render.validated=true;state.renderValidated++;
    }catch(reason){if(render.outcome==='pending')render.outcome='threw';render.reasonPresent=true;render.reason=reason;note('render-or-format',reason,{group:group.ordinal,layout:layout.id,format});}
   }
  }
 }
 return state;
}
