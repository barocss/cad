// Bounded source-fixed witnesses. These checks do not certify a torus or a whole image.
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
function inside(point,polygon){
 assert.ok(polygon.length>=3);let result=false;
 for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){
  const a=polygon[j],b=polygon[i],cross=(b[0]-a[0])*(point[1]-a[1])-(b[1]-a[1])*(point[0]-a[0]);
  if(cross===0&&point[0]>=Math.min(a[0],b[0])&&point[0]<=Math.max(a[0],b[0])&&point[1]>=Math.min(a[1],b[1])&&point[1]<=Math.max(a[1],b[1]))return true;
  if((a[1]>point[1])!==(b[1]>point[1])&&point[0]<(b[0]-a[0])*(point[1]-a[1])/(b[1]-a[1])+a[0])result=!result;
 }return result;
}
export function assertRawSweepFront(document){
 const front=document.views.find(view=>view.id==='front');assert.ok(front);const frame=front.projection;
 const witnesses=[{label:'material',world:[14,0,14],material:true,rgb:[219,234,254]},{label:'empty',world:[5,0,5],material:false,rgb:[255,255,255]}];
 for(const witness of witnesses){witness.point=[frame.right,frame.up].map(axis=>axis.reduce((sum,n,k)=>sum+n*witness.world[k],0));const covered=(front.fills??[]).some(fill=>fill.polygons.some(polygon=>inside(witness.point,polygon)));assert.equal(covered,witness.material,witness.label+' source-fixed raw FRONT fill');}
 return witnesses;
}
function png(bytes){
 assert.deepEqual([...bytes.subarray(0,8)],[137,80,78,71,13,10,26,10]);const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),width=data.getUint32(16),height=data.getUint32(20);assert.equal(bytes[24],8);assert.equal(bytes[25],2);const parts=[];
 for(let at=8;at<bytes.length;){const size=data.getUint32(at);assert.ok(at+size+12<=bytes.length);if(String.fromCharCode(...bytes.subarray(at+4,at+8))==='IDAT')parts.push(bytes.subarray(at+8,at+8+size));at+=size+12;}
 const rows=inflateSync(Buffer.concat(parts));assert.equal(rows.length,height*(width*3+1));let nonwhite=0;for(let y=0;y<height;y++){assert.equal(rows[y*(width*3+1)],0);for(let x=0;x<width;x++){const at=y*(width*3+1)+1+x*3;if(rows[at]!==255||rows[at+1]!==255||rows[at+2]!==255)nonwhite++;}}
 return{width,height,nonwhite,pixel(x,y){assert.ok(Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&x<width&&y>=0&&y<height);const at=y*(width*3+1)+1+x*3;return[...rows.subarray(at,at+3)];}};
}
export async function assertSweepPublicImages(capture,api,{asset}={}){
 assert.equal(capture.nativePassed,true,'Whole original native assertions and deferred checks must pass.');assert.equal(capture.callbackSettled,true);assert.equal(capture.snapshots.length,1);assert.equal(capture.snapshots[0].complete,true);const outputs=capture.snapshots[0].outputs;assert.equal(outputs.length,capture.outputs.length);assert.equal(outputs.length,capture.breps.length);for(let i=0;i<outputs.length;i++){assert.equal(outputs[i],capture.outputs[i]);assert.equal(outputs[i].brep,capture.breps[i]);}
 const options={segmentsPerQuarter:12,fills:[{bodyIndex:0,color:'#dbeafe'}]},single=api.projectBreps(capture.breps,{...options,camera:{position:[340,-420,300],target:[65,0,65],up:[0,0,1]}}),four=api.projectFourViews(capture.breps,options);assert.deepEqual(single.views.map(row=>row.id),['camera']);assert.deepEqual(four.views.map(row=>row.id),['front','top','right','iso']);const witnesses=assertRawSweepFront(four);
 for(const layout of [{id:'single',document:single,width:900,height:700,padding:40},{id:'small',document:single,width:320,height:240,padding:16},{id:'four',document:four,width:1000,height:1000,padding:40}]){
  const render={width:layout.width,height:layout.height,padding:layout.padding,hiddenLines:false},svg=api.renderSvg(layout.document,render),bytes=await api.renderPng(layout.document,render),image=png(bytes);assert.deepEqual([image.width,image.height],[layout.width,layout.height]);assert.ok(image.nonwhite>0);assert.match(svg,/fill="#dbeafe"/);assert.doesNotMatch(svg,/stroke-dasharray|<image|data:image|<text|<canvas|<foreignObject/);
  if(layout.id==='four'){const match=svg.match(/<g data-view="front" transform="translate\(([^ ]+) ([^)]+)\) scale\(([^ ]+) ([^)]+)\)">/);assert.ok(match);const [ox,oy,sx,sy]=match.slice(1).map(Number);assert.ok([ox,oy,sx,sy].every(Number.isFinite));for(const witness of witnesses)assert.deepEqual(image.pixel(Math.round(ox+sx*witness.point[0]),Math.round(oy+sy*witness.point[1])),witness.rgb,witness.label+' source-fixed FRONT pixel');}
  if(asset){await asset(layout.id+'.svg',svg);await asset(layout.id+'.png',bytes);}
 }
 return{nativeCalls:capture.calls.length,projectionCalls:2,renderCalls:6,sourceRepresentation:'faceted-native-BRep-original-default-mode',sparseFrontWitnesses:true,wholeImageQualified:false,generalPhysicalQualified:false,exactTorusClaim:false};
}
