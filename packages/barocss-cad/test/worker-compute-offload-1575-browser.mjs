import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
assert.ok(process.env.PW_DIR&&process.env.CHROME);
const {chromium}=await import(pathToFileURL(resolve(process.env.PW_DIR,'node_modules/playwright/index.mjs')).href);
const script=readFileSync(process.argv[2]??new URL('../dist/core/worker-compute-offload.js',import.meta.url),'utf8');
const before=process.argv[3]==='before';
const worker=`
let pending;
onmessage=({data})=>{
 if(data.kind==='release') {
  const {jobId,payload}=pending;
  const coords = new Float64Array(payload.buffer); const area=(coords[2]-coords[0])*(coords[3]-coords[1]);
  postMessage({jobId,kind:'progress',fraction:.9});
  postMessage({jobId,ok:true,result:{area,isWorker:typeof document==='undefined'}});
 } else if(data.payload.hold) {
  pending=data;
  postMessage({jobId:data.jobId,kind:'started'});
 } else {
  const c=new Float64Array(data.payload.buffer);
  postMessage({jobId:data.jobId,ok:true,result:{area:(c[2]-c[0])*(c[3]-c[1]),isWorker:typeof document==='undefined'}});
 }
};`;
const server=createServer((req,res)=>{
 res.setHeader('Cross-Origin-Opener-Policy','same-origin');
 res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
 if(req.url==='/pool.js'||req.url==='/fixture-worker.js'){
  res.setHeader('Content-Type','text/javascript');res.end(req.url==='/pool.js'?script:worker);
 }else res.end('<!doctype html><title>Worker regression</title>');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.CHROME,headless:true});
 const page=await browser.newPage();await page.goto('http://127.0.0.1:'+server.address().port);
 const result=await page.evaluate(async()=>{
  const {WorkerComputePool}=await import('/pool.js');
  if(!crossOriginIsolated||typeof SharedArrayBuffer==='undefined')throw Error('SharedArrayBuffer unavailable');
  const shared=new SharedArrayBuffer(32);new Float64Array(shared).set([0,0,42,18]);
  const browserWorker=new Worker('/fixture-worker.js');
  let terminateCount=0, startedSignal, finishedSignal;
  const started=new Promise(r=>{startedSignal=r;}), finished=new Promise(r=>{finishedSignal=r;});
  const transport={workerIndex:0,execute(message,ctx){return new Promise((resolve,reject)=>{
   function onMessage({data}){
    if(data.jobId!==message.jobId)return;
    if(data.kind==='started'){startedSignal();return;}
    if(data.kind==='progress'){ctx.reportProgress(data.fraction);return;}
    browserWorker.removeEventListener('message',onMessage);
    resolve(data);if(message.payload.hold)finishedSignal();
   }
   browserWorker.addEventListener('message',onMessage);
   browserWorker.addEventListener('error',reject,{once:true});
   browserWorker.postMessage(message);
  });},terminate(){terminateCount++; /* Permit an in-flight reply to prove that the pool drops it. */}};
  const pool=new WorkerComputePool({transports:[transport]});
  try{
   const positive=await pool.submit('area',{buffer:shared}).promise;
   const progress=[];
   const job=pool.submit('area',{buffer:shared,hold:true},{onProgress:f=>progress.push(f)});
   const outcome=job.promise.then(v=>({resolved:true,value:v}),e=>({resolved:false,name:e.name}));
   await started;
   await Promise.all([pool.shutdown(),pool.shutdown()]);
   const atShutdown=job.getStatus();
   browserWorker.postMessage({kind:'release'});
   await finished;
   const late=await outcome;
   return {positive,atShutdown,late,progress,terminateCount,stats:pool.getStats()};
  }finally{browserWorker.terminate();}
 });
 console.log(JSON.stringify(result));
 assert.deepEqual(result.positive,{area:756,isWorker:true});
 if(before){
  assert.equal(result.atShutdown,'running');assert.equal(result.late.resolved,true);assert.deepEqual(result.progress,[.9]);
 }else{
  assert.equal(result.atShutdown,'cancelled');
  assert.deepEqual(result.late,{resolved:false,name:'ComputeJobCancelledError'});
  assert.deepEqual(result.progress,[]);assert.equal(result.stats.cancelledJobs,1);
  assert.equal(result.stats.completedJobs,1);assert.equal(result.stats.activeJobs,0);assert.equal(result.terminateCount,1);
 }
}finally{await browser?.close();server.close();}
