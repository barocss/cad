// Bounded public-output conformance. Original native assertions run before this module's checks.
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
const camera={position:[340,-420,300],target:[65,0,65],up:[0,0,1]};
function image(bytes){
 assert.deepEqual([...bytes.subarray(0,8)],[137,80,78,71,13,10,26,10]);const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),width=view.getUint32(16),height=view.getUint32(20);assert.equal(bytes[24],8);assert.equal(bytes[25],2);
 const chunks=[];for(let at=8;at<bytes.length;){const size=view.getUint32(at),name=String.fromCharCode(...bytes.subarray(at+4,at+8));assert.ok(at+size+12<=bytes.length);if(name==='IDAT')chunks.push(bytes.subarray(at+8,at+8+size));at+=size+12;}
 const rows=inflateSync(Buffer.concat(chunks));assert.equal(rows.length,height*(1+width*3));for(let y=0;y<height;y++)assert.equal(rows[y*(1+width*3)],0);
 const pixel=(x,y)=>{assert.ok(x>=0&&x<width&&y>=0&&y<height);const at=y*(1+width*3)+1+3*x;return[...rows.subarray(at,at+3)];};let nonwhite=0,fill=0;
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){const at=y*(1+width*3)+1+3*x,r=rows[at],g=rows[at+1],b=rows[at+2];if(r!==255||g!==255||b!==255)nonwhite++;if(r===219&&g===234&&b===254)fill++;}
 return{width,height,pixel,nonwhite,fill};
}
function holeWitness(document,svg,png){
 const frame=document.views.find(view=>view.id==='top').projection;
 const match=svg.match(/<g data-view="top" transform="translate\(([^ ]+) ([^)]+)\) scale\(([^ ]+) ([^)]+)\)">/);assert.ok(match,'Top view must have its own serialized viewport transform.');
 const [ox,oy,sx,sy]=match.slice(1).map(Number);assert.ok([ox,oy,sx,sy].every(Number.isFinite));
 const pixel=world=>{const p=[frame.right,frame.up].map(axis=>axis.reduce((sum,n,k)=>sum+n*world[k],0));return png.pixel(Math.round(ox+sx*p[0]),Math.round(oy+sy*p[1]));};
 // These points come from literal holedBoxStep defaults40x30x10/r4, not an image-selected target.
 assert.deepEqual(pixel([20,15,10]),[255,255,255],'The original central through opening stays white.');
 assert.deepEqual(pixel([5,5,10]),[219,234,254],'Material away from the opening retains selected opaque fill.');
}
export async function assertStepPublicImages(capture,projection,{asset}={}){
 assert.equal(capture.nativePassed,true,'The whole original native callback and all deferred checks must pass before projection.');assert.equal(capture.batches.length,17);const before=capture.batches.map(batch=>[...batch.breps]);let projections=0,renders=0;const cases=[];
 for(const [index,batch]of capture.batches.entries()){
  const options={segmentsPerQuarter:12,fills:[{bodyIndex:0,color:'#dbeafe'}]};
  projections++;const one=projection.projectBreps(batch.breps,{camera,...options});assert.deepEqual(one.views.map(view=>view.id),['camera']);
  projections++;const four=projection.projectFourViews(batch.breps,options);assert.deepEqual(four.views.map(view=>view.id),['front','top','right','iso']);
  for(const document of [one,four])for(const view of document.views){assert.ok([...view.projection.min,...view.projection.max].every(Number.isFinite));assert.ok(view.projection.edges.some(edge=>edge.pieces.some(piece=>piece.visible&&piece.ink!==false)));}
  for(const layout of [{id:'main',width:900,height:700,padding:40},{id:'small',width:320,height:240,padding:16},{id:'four',width:1000,height:1000,padding:40}]){
   const document=layout.id==='four'?four:one,render={width:layout.width,height:layout.height,padding:layout.padding,hiddenLines:false};
   renders++;const svg=projection.renderSvg(document,render);assert.doesNotMatch(svg,/stroke-dasharray|<image|data:image|<text|<canvas|<foreignObject/);assert.match(svg,/fill="#dbeafe"/);
   renders++;const bytes=await projection.renderPng(document,render),png=image(bytes);assert.deepEqual([png.width,png.height],[layout.width,layout.height]);assert.ok(png.nonwhite>0);assert.ok(png.fill>10);
   if(layout.id==='four'&&['holed-box/direct','holed-box/roundtrip','holed-chain','rim-chain'].includes(batch.id))holeWitness(document,svg,png);
   if(asset){await asset(`${String(index).padStart(2,'0')}-${layout.id}.svg`,svg);await asset(`${String(index).padStart(2,'0')}-${layout.id}.png`,bytes);}
  }
  assert.equal(batch.breps.length,before[index].length);for(let i=0;i<batch.breps.length;i++)assert.equal(batch.breps[i],before[index][i],'Each input occurrence retains its original live reference.');cases.push({id:batch.id,nativeInputs:batch.breps.length,assets:6});
 }
 assert.equal(projections,34);assert.equal(renders,102);
 return{status:'PORTABLE_STEP_CONFORMANCE_RETURNED_UNQUALIFIED',nativeCalls:capture.calls.length,nativeSourceSegments:20,projectionCalls:projections,renderCalls:renders,cases,originalNativeAssertions:true,sparseThroughHoleImageWitnesses:true,wholeImageQualified:false,generalPhysicalQualified:false,analyticArcQualification:'UNQUALIFIED_NOT_CERTIFIED_BY_THIS_IMPORT_TEST'};
}
