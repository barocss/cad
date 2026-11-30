// Fake-only protocol/source/image controls. Root executes; no actual CAD or projector import.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createRequire} from 'node:module';
import {deflateSync} from 'node:zlib';
import {createSewShellOwner} from './sew-shell-owner.mjs';
import {settleSewShellMemoryOwner,assertSewShellSource,SEW_SHELL_UNITS} from './sew-shell-source.mjs';
import {rewriteOwner} from './exact-rewrite.mjs';
import {sewShellSceneItems,assertSewShellPublicImages} from './sew-shell-images.mjs';
export const registeredControlCount=15;
const repositoryRoot=resolve(process.cwd(),'../..');
const ts=createRequire(join(repositoryRoot,'package.json'))('typescript');
const finish=(owner,initialize,count=1,extra={})=>settleSewShellMemoryOwner({owner,initialize,
 expectedRegistrations:count,sourceGuard:()=>({pure:true}),cleanup:()=>{},...extra});
const proof=(unit='sew')=>({unit,owner:SEW_SHELL_UNITS[unit].name,sha256:SEW_SHELL_UNITS[unit].sha256,
 wholeNonImportBodyUnchanged:true,registrations:SEW_SHELL_UNITS[unit].registrations,imports:[]});
async function fakeCapture(kinds=['model','brep','empty']) {
 const owner=createSewShellOwner(),brep={faces:[{id:'pure-face'}]},output={id:'body',brep};
 const capture=await finish(owner,()=>owner.test('pure',()=>{
  for(const kind of kinds) owner.call(kind==='brep'?'importStep':'evaluateCadPart',
   ()=>kind==='brep'?brep:{outputs:kind==='empty'?[]:[output,output]},[]);
 }));
 capture.sourceProof=proof();return {capture,brep,output};
}
const frame={right:[1,0,0],up:[0,1,0],toward:[0,0,1],edges:[],min:[0,0],max:[1,1]};
function fakeScene(){const projections=[],renders=[],cache=new Map();const doc=(items,four)=>({views:(four?['front','top','right','iso']:['camera']).map(id=>({id,projection:frame})),diagnostics:[{code:'TRIANGLE_SHEETS',message:'Pure diagnostic retained.'}],complete:true,partial:false,coverage:items.map(item=>({id:item.id,kind:item.kind,status:item.kind==='empty'?'empty':'projected',...(item.kind==='empty'?{reason:item.reason}:{}),views:[],diagnostics:[]}))});return{projections,renders,projectGeometry(items,options){projections.push({items,options});return doc(items,false);},projectGeometryFourViews(items,options){projections.push({items,options});return doc(items,true);},renderSvg(document,options){renders.push({document,options,format:'svg'});return '<svg width="'+options.width+'" height="'+options.height+'" viewBox="0 0 '+options.width+' '+options.height+'">'+(document.coverage.every(r=>r.status==='empty')?'':'<path/>')+'</svg>';},async renderPng(document,options){renders.push({document,options,format:'png'});await Promise.resolve();const white=document.coverage.every(r=>r.status==='empty'),key=JSON.stringify([options.width,options.height,white]);if(!cache.has(key)){const w=options.width,h=options.height,raw=Buffer.alloc(h*(w*3+1),255);for(let y=0;y<h;y++)raw[y*(w*3+1)]=0;if(!white)raw[1]=0;const head=Buffer.alloc(13);head.writeUInt32BE(w,0);head.writeUInt32BE(h,4);head[8]=8;head[9]=2;const chunk=(name,data)=>{const row=Buffer.alloc(data.length+12);row.writeUInt32BE(data.length);row.write(name,4);data.copy(row,8);return row;};cache.set(key,Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]));}return cache.get(key);}};}

test('both complete original imports-only inverses preserve5/3 registrations and reject changed tolerance/input',()=>{
  for(const unit of ['sew','shell-walls']){
    const source=readFileSync(join(repositoryRoot,'packages/barocss-cad/test',SEW_SHELL_UNITS[unit].name),'utf8');
    assertSewShellSource(unit,source);const result=rewriteOwner(source,ts);
    assert.equal(result.inverseWholeSource,source);assert.equal(result.registrations,SEW_SHELL_UNITS[unit].registrations);assert.equal(result.changes.length,3);
    assert.ok(result.changes.every(row=>source.slice(row.start,row.end)===row.original));
    const changed=unit==='sew'?source.replace('tolerance: 0.021','tolerance: 0.02'):source.replace(' < 1e-8',' < 1e-3');
    const changedInput=unit==='sew'?source.replace('w = Math.SQRT1_2, r = 5','w = Math.SQRT1_2, r = 6'):source.replace("'box.side1': 5","'box.side1': 6");
    for(const variant of [changed,changedInput]){assert.notEqual(variant,source);assert.throws(()=>assertSewShellSource(unit,variant));}
  }
});
test('whole initialization retains late helper and the actual error class in an expected refusal',async()=>{
  const source=`import test from 'node:test';import assert from 'node:assert/strict';import {evaluateCadPart,CadPartError} from '../dist/index.js';test('first',()=>{assert.equal(late(),7);assert.throws(()=>evaluateCadPart(),e=>e instanceof CadPartError);});test('second',()=>late());const late=()=>7;`;
  class OriginalError extends Error{}
  const owner=createSewShellOwner(),module=await import('data:text/javascript,'+encodeURIComponent(rewriteOwner(source,ts).generated));
  const capture=await finish(owner,()=>module.initializeOriginal({owner,assertAPI:assert,nativeAPI:{CadPartError:OriginalError,evaluateCadPart(){throw new OriginalError();}},internalAPI:{}}),2);
  assert.equal(capture.nativePassed,true);assert.equal(capture.calls[0].outcome,'threw');assert.equal(capture.callbacks[1].resolution,7);
});
test('all three snapshot roles keep repeated actual outputs in full order without replay',async()=>{
  const owner=createSewShellOwner(),a={id:'a',brep:{}},b={id:'b',brep:{}},outputs=[a,b,a],snapshot={outputs},args=[{}];let calls=0;
  const capture=await finish(owner,()=>owner.test('models',()=>{for(const name of ['evaluateCadPart','loadCadPart','reevaluate'])assert.equal(owner.call(name,arg=>{calls++;assert.equal(arg,args[0]);return snapshot;},args),snapshot);}));
  assert.equal(capture.nativePassed,true);assert.equal(calls,3);assert.equal(capture.outputs.length,9);
  for(const group of capture.producerGroups){assert.equal(group.result,snapshot);assert.equal(group.outputs,outputs);assert.equal(group.occurrences[0].output,a);assert.equal(group.occurrences[2].output,a);}
});
test('direct import result is actual BRep; reports and STEP exchanges never become producers',async()=>{
  const owner=createSewShellOwner(),brep={},report={kind:'plane',o:[0,0,0]},args=[brep];let calls=0;
  const capture=await finish(owner,()=>owner.test('roles',()=>{
    assert.equal(owner.call('importStep',arg=>{calls++;assert.equal(arg,brep);return brep;},args),brep);
    for(const name of ['checkBrep','faceGeometry','massPropertiesOf','brepMassProperties'])owner.call(name,()=>report,args);
    for(const name of ['exportStep','saveCadPart'])owner.call(name,()=>'original-step-text',args);
  }));
  assert.equal(capture.nativePassed,true);assert.equal(calls,1);assert.equal(capture.producerGroups.length,1);
  assert.equal(capture.producerGroups[0].result,brep);assert.equal(capture.producerGroups[0].breps[0],brep);
  assert.equal(capture.reportRows.length,4);assert.equal(capture.reportRows[1].value,report);assert.equal(capture.exchangeRows.length,2);
});
test('missing/accessor/sparse outputs remain partial failures; genuine outputs0 alone is empty',async()=>{
  const good=await fakeCapture(['empty']);assert.equal(sewShellSceneItems(good.capture.producerGroups[0])[0].kind,'empty');
  let getterCalls=0;
  for(const snapshot of [{},Object.defineProperty({},'outputs',{get(){getterCalls++;throw 0;}}),{outputs:Array(1)}]){
    const owner=createSewShellOwner(),capture=await finish(owner,()=>owner.test('bad',()=>owner.call('evaluateCadPart',()=>snapshot,[])));
    assert.equal(capture.nativePassed,false);assert.equal(capture.producerGroups[0].result,snapshot);assert.equal(capture.producerGroups[0].complete,false);
  }
  assert.equal(getterCalls,0);
});
test('invalid direct result is retained before observation fails and later callbacks still run',async()=>{
  const owner=createSewShellOwner(),capture=await finish(owner,()=>{owner.test('bad',()=>owner.call('importStep',()=>0,[]));owner.test('later',()=>9);},2);
  assert.equal(capture.nativePassed,false);assert.equal(capture.producerGroups[0].result,0);assert.equal(capture.producerGroups[0].complete,false);assert.equal(capture.callbacks[1].resolution,9);
});
test('falsey original errors keep identity after caught equal observer reasons',async()=>{
  for(const reason of [undefined,null,false,0]){
    const owner=createSewShellOwner({onEvent:phase=>{if(phase==='native-returned')throw reason;}});
    const capture=await finish(owner,()=>{owner.test('first',()=>{try{owner.call('checkBrep',()=>({}),[]);}catch{}owner.call('checkBrep',()=>{throw reason;},[]);});owner.test('later',()=>7);},2);
    assert.equal(capture.nativePassed,false);assert.equal(capture.callbacks[0].reason,reason);assert.equal(capture.callbacks[0].originalFailed,true);assert.equal(capture.observationErrors[0].reason,reason);assert.equal(capture.callbacks[1].resolution,7);
  }
});
test('caught observer IO failures and async hooks cannot become accepted native callbacks',async()=>{
  for(const hook of [()=>{throw 0;},()=>Promise.resolve()]){
    const owner=createSewShellOwner({onEvent:phase=>{if(phase==='native-returned')return hook();}});
    const capture=await finish(owner,()=>owner.test('caught',()=>{try{owner.call('exportStep',()=>'text',[]);}catch{}}));
    assert.equal(capture.nativePassed,false);assert.ok(capture.observationErrors.length>0);assert.equal(capture.exchangeRows[0].value,'text');
  }
});
test('rejected contrary native Promises are retained and handled without double invocation',async()=>{
  const unexpected=[],listener=reason=>unexpected.push(reason);process.on('unhandledRejection',listener);
  try{
    for(const name of ['evaluateCadPart','reevaluate','loadCadPart','importStep','checkBrep','exportStep']){
      const promise=Promise.reject({name}),owner=createSewShellOwner();let calls=0;
      const capture=await finish(owner,()=>owner.test('promise',()=>{try{owner.call(name,()=>{calls++;return promise;},[]);}catch{}}));
      assert.equal(calls,1);assert.equal(capture.calls[0].value,promise);assert.equal(capture.nativePassed,false);assert.ok(capture.observationErrors.length>0);
    }
    await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(unexpected,[]);
  }finally{process.removeListener('unhandledRejection',listener);}
});
test('source-before/source-after/cleanup preserve native falsey failure and all later callback results',async()=>{
  const owner=createSewShellOwner();let guards=0;
  const capture=await finish(owner,()=>{owner.test('failed',()=>{throw 0;});owner.test('later',()=>7);},2,{sourceGuard(){if(++guards===2)throw null;return{};},cleanup(){throw false;}});
  assert.equal(capture.callbacks[0].reason,0);assert.equal(capture.callbacks[1].resolution,7);assert.equal(capture.cleanupReason,false);assert.ok(capture.lifecycleErrors.some(row=>row.reason===null));assert.equal(capture.nativePassed,false);
  const never=createSewShellOwner(),blocked=await finish(never,()=>{throw Error('must not initialize');},1,{sourceGuard(){throw undefined;}});
  assert.equal(blocked.notInvoked[0].reasonPresent,true);assert.equal(blocked.nativePassed,false);
});
test('unit/source mismatch and native failure refuse before any projection',async()=>{
  const {capture}=await fakeCapture(),api=fakeScene();
  for(const sourceProof of [{...proof(),unit:'shell-walls'},{...proof(),owner:'bad'},{...proof(),sha256:'bad'}])await assert.rejects(assertSewShellPublicImages({...capture,sourceProof},api,{unit:'sew'}));
  await assert.rejects(assertSewShellPublicImages({...capture,nativePassed:false},api,{unit:'sew'}));assert.equal(api.projections.length,0);
});
test('all ordered model/direct/empty refs use strict Scene and unchanged camera/q12/layout policy',async()=>{
  const {capture,brep}=await fakeCapture(),api=fakeScene(),result=await assertSewShellPublicImages(capture,api,{unit:'sew'});
  assert.deepEqual(result.errors,[]);assert.equal(result.projectionReturns,6);assert.equal(result.renderReturns,18);assert.equal(result.directBrepGroups,1);assert.equal(result.emptyGroups,1);
  assert.equal(api.projections[0].items[0].brep,brep);assert.equal(api.projections[0].items[1].brep,brep);assert.notEqual(api.projections[0].items[0].id,api.projections[0].items[1].id);
  assert.equal(api.projections[2].items[0].brep,brep);assert.equal(api.projections[4].items[0].kind,'empty');assert.equal(api.projections[4].options.fills,undefined);
  assert.ok(api.projections.every(row=>row.options.strict&&row.options.segmentsPerQuarter===12));assert.deepEqual(api.projections[0].options.camera,{position:[340,-420,300],target:[65,0,65],up:[0,0,1]});assert.ok(api.renders.every(row=>row.options.hiddenLines===false));
});
test('partial Scene error retains raw document and original geometry without repair; later groups continue',async()=>{
  const {capture}=await fakeCapture(['brep','model']),api=fakeScene(),partial={diagnostics:[{code:'ORIGINAL_GAP'}]},reason=Object.assign(Error('actual Scene refusal'),{document:partial});
  const original=api.projectGeometry;let first=true;
  api.projectGeometry=(items,options)=>{if(first){first=false;throw reason;}return original(items,options);};
  const result=await assertSewShellPublicImages(capture,api,{unit:'sew'});
  assert.equal(result.cases[0].documents[0].document,partial);assert.equal(result.cases[0].documents[0].reason,reason);assert.equal(result.cases[0].items[0].kind,'brep');assert.equal(result.cases[1].renders.length,6);assert.ok(result.errors.some(row=>row.reason===reason));assert.equal(capture.nativePassed,true);
});
test('raw document sink failures retain actual docs and deny dependent rendering without native replay',async()=>{
  const {capture}=await fakeCapture(['model','brep']),api=fakeScene(),reason={disk:true};
  const result=await assertSewShellPublicImages(capture,api,{unit:'sew',document(){throw reason;}});
  assert.equal(result.cases.length,2);assert.ok(result.cases.every(row=>row.documents.length===2&&row.documents.every(doc=>doc.document)));assert.equal(result.renderAttempts,0);assert.ok(result.errors.every(row=>row.reason===reason));assert.equal(capture.nativePassed,true);
});
test('returned SVG/PNG reach sinks before checks; sink/image failures retain values and continue all groups',async()=>{
  const {capture}=await fakeCapture(['model','brep']),api=fakeScene(),bytes=new Uint8Array([1]);let saved=0;
  api.renderSvg=()=>'<bad>';api.renderPng=async()=>bytes;
  const result=await assertSewShellPublicImages(capture,api,{unit:'sew',asset(){saved++;throw 0;}});
  assert.equal(result.renderAttempts,12);assert.equal(result.renderReturns,12);assert.equal(saved,12);assert.equal(result.cases[0].renders[1].value,bytes);assert.ok(result.errors.some(row=>row.stage==='asset-sink'&&row.reason===0));assert.ok(result.cases[1].renders.every(row=>row.outcome==='returned'&&!row.validated));assert.equal(capture.nativePassed,true);
});
