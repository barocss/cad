import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {chromium}=await import(pathToFileURL(resolve(process.env.PW_DIR,'node_modules/playwright/index.mjs')).href);
const api=await import(process.argv[2] ? pathToFileURL(resolve(process.argv[2])).href : '../dist/engine/gpu-driven-rendering.js');
const before=process.argv[3]==='before';
assert.ok(process.env.PW_DIR && process.env.CHROME, 'PW_DIR and CHROME are required for the hardware browser test');
const cube=(id,b)=>({instanceId:id,batchIndex:0,bounds:b});
const templates=(n)=>[{batchId:'body',indexCount:36,firstIndex:0,baseVertex:0,maxInstances:n}];
const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
const stress=[cube('n1',[-.8,-.3,.2,-.6,.3,.4]),cube('n2',[-.4,-.3,.2,-.2,.3,.4]),cube('n3',[.1,-.3,.2,.3,.3,.4])];
const lip=[cube('sheet_lip',[-.61,-.49,.65,.61,.49,.75])];
const testCases=[
 {label:'odd standard',code:api.buildHiZDownsampleWgsl(),uniform:[5,3,2,1],storage:[Array.from({length:15},(_,i)=>i===14?1:.25),[0,0]],floats:true,writes:[1],expect:[.25,1],old:[.25,.25]},
 {label:'odd reverse',code:api.buildHiZDownsampleWgsl({reverseZ:true}),uniform:[5,3,2,1],storage:[Array.from({length:15},(_,i)=>i===14?0:.75),[0,0]],floats:true,writes:[1],expect:[.75,0],old:[.75,.75]},
];
function cull(label,inst,max,depth,expect,old){
 const reverseZ = label.includes('reverse');
 const bias=1e-4;
 const a=new ArrayBuffer(192), f=new Float32Array(a), u=new Uint32Array(a);
 f.set(identity); f.set([1,0,0,1,-1,0,0,1,0,1,0,1,0,-1,0,1,0,0,1,0,0,0,-1,1],16);
 f.set([256,256],40); u.set([inst.length,1],42); f.set([0,bias],44); u.set([depth?5:0,depth?3:0],46);
 const buffers=[Array.from(api.packGpuInstancesBuffer(inst).uint32),Array.from(api.packIndirectDrawTemplates(templates(max)).indirectArgs),Array(max).fill(0xffffffff),[max]];
 if(depth)buffers.push(Array.from(new Uint32Array(Float32Array.from(depth).buffer)));
 testCases.push({label,code:api.buildGpuDrivenCullWgsl({enableHiZ:!!depth,reverseZ}),uniform:Array.from(u),storage:buffers,floats:false,writes:[1,2],expect,old,pick:'instanceCount'});
}
cull('compact capacity',stress,1,null,[1],[3]);
cull('standard exposed lip',lip,1,Array.from({length:15},(_,i)=>i%5===4?1:.3),[1],[0]);
cull('reverse exposed lip',lip,1,Array.from({length:15},(_,i)=>i%5===4?0:.9),[1],[0]);
cull('control fully covered',lip,1,Array(15).fill(.3),[0],[0]);
cull('control fully covered reverse',lip,1,Array(15).fill(.9),[0],[0]);
const server=createServer((_,res)=>res.end('WebGPU verification'));
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.CHROME,headless:true,args:['--enable-unsafe-webgpu']});
 const page=await browser.newPage();await page.goto('http://127.0.0.1:'+server.address().port);
 await page.evaluate(async code => {
  const a=await navigator.gpu.requestAdapter();
  if(!a||a.info.isFallbackAdapter) throw Error('Hardware WebGPU adapter required');
  const d=await a.requestDevice(),module=d.createShaderModule({code});
  const info=await module.getCompilationInfo();
  if(info.messages.some(x=>x.type==='error')) throw Error(info.messages.map(x=>x.message).join('; '));
  await d.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}});
 },api.buildAdaptiveTessellationWgsl());
 for(const t of testCases){
  const res=await page.evaluate(async t=>{
   const a=await navigator.gpu.requestAdapter();if(!a||a.info.isFallbackAdapter) throw Error('Hardware WebGPU adapter required');
   const d=await a.requestDevice();
   const module=d.createShaderModule({code:t.code});
   const info=await module.getCompilationInfo();
   if(info.messages.some(x=>x.type==='error'))return {errors:info.messages.map(x=>x.message),vendor:a.info.vendor,architecture:a.info.architecture};
   const pipeline=await d.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}});
   const mk=(data,usage)=>{const b=d.createBuffer({size:data.byteLength,usage:usage|GPUBufferUsage.COPY_DST});d.queue.writeBuffer(b,0,data);return b;};
   const outType=t.floats?Float32Array:Uint32Array;
   const buffers=t.storage.map(v=>mk(outType.from(v),GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC));
   const params=mk(Uint32Array.from(t.uniform),GPUBufferUsage.UNIFORM);
   const group=d.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[params,...buffers].map((buffer,binding)=>({binding,resource:{buffer}}))});
   const enc=d.createCommandEncoder(),pass=enc.beginComputePass();pass.setPipeline(pipeline);pass.setBindGroup(0,group);pass.dispatchWorkgroups(1,1,1);pass.end();
   const reads=t.writes.map(i=>{const read=d.createBuffer({size:buffers[i].size,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});enc.copyBufferToBuffer(buffers[i],0,read,0,read.size);return read;});
   d.queue.submit([enc.finish()]);
   await Promise.all(reads.map(b=>b.mapAsync(GPUMapMode.READ)));
   return {vendor:a.info.vendor,architecture:a.info.architecture,values:reads.map(b=>Array.from(new outType(b.getMappedRange())))};
  },t);
  const actual=t.pick?[res.values?.[0]?.[1]]:res.values?.[0];
  console.log(JSON.stringify({label:t.label,actual,slots:t.pick?res.values?.[1]:undefined,vendor:res.vendor,arch:res.architecture,errors:res.errors}));
  assert.deepEqual(actual,before?t.old:t.expect,t.label);
  if(!before&&t.label==='compact capacity')assert.ok(res.values[1][0]<3);
 }
}finally{await browser?.close();server.close();}
