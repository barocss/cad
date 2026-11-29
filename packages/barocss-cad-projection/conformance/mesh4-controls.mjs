// Fake-only source/protocol/image controls. Root executes; no actual CAD/projector/renderer import.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createRequire} from 'node:module';
import {deflateSync} from 'node:zlib';
import {createMesh4Owner} from './mesh4-owner.mjs';
import {settleMesh4MemoryOwner,MESH4_OWNER,assertMesh4Source,rewriteMesh4Owner} from './mesh4-source.mjs';
import {adaptMesh4Import} from './mesh4-rewrite.mjs';
import {rewriteOwner} from './exact-rewrite.mjs';
import {mesh4SceneItems,assertMesh4PublicImages} from './mesh4-images.mjs';
export const registeredControlCount=18;
const repositoryRoot=resolve(process.cwd(),'../..');
const ts=createRequire(join(repositoryRoot,'package.json'))('typescript');
const original=()=>readFileSync(join(repositoryRoot,'packages/barocss-cad/test',MESH4_OWNER.name),'utf8');
const finish=(owner,initialize,count=1,extra={})=>settleMesh4MemoryOwner({owner,initialize,
 expectedRegistrations:count,sourceGuard:()=>({pure:true}),cleanup:()=>{},...extra});
const proof=()=>({unit:'mesh4',owner:MESH4_OWNER.name,sha256:MESH4_OWNER.sha256,
 wholeOriginalSourceInverseExact:true,staticImportReplacements:3,dynamicImportExpressionReplacements:1,
 registrations:4,changes:[]});
async function fakeCapture(kinds=['indexed','soup','brep','model','empty']){
 const brep={faces:[{id:'pure-face'}]},output={id:'body',brep};
 const positions=new Float64Array([0,0,0,1,0,0,0,1,0]),indices=new Uint32Array([0,1,2]),indexed={positions,indices};
 const owner=createMesh4Owner(),capture=await finish(owner,()=>owner.test('pure',()=>{
  for(const kind of kinds){
   const api=kind==='indexed'?'readObj':kind==='soup'?'readStl':kind==='brep'?'brepFromTriangles':'evaluateCadPart';
   owner.call(api,()=>kind==='indexed'?indexed:kind==='soup'?positions:kind==='brep'?brep:{outputs:kind==='empty'?[]:[output,output]},[]);
  }
 }));capture.sourceProof=proof();return{capture,brep,output,positions,indices,indexed};
}
const frame={right:[1,0,0],up:[0,1,0],toward:[0,0,1],edges:[],min:[0,0],max:[1,1]};
function fakeScene(){const projections=[],renders=[],cache=new Map();const doc=(items,four)=>({views:(four?['front','top','right','iso']:['camera']).map(id=>({id,projection:frame})),diagnostics:[{code:'TRIANGLE_SHEETS',message:'Pure diagnostic retained.'}],complete:true,partial:false,coverage:items.map(item=>({id:item.id,kind:item.kind,status:item.kind==='empty'?'empty':'projected',...(item.kind==='empty'?{reason:item.reason}:{}),views:[],diagnostics:[]}))});return{projections,renders,projectGeometry(items,options){projections.push({items,options});return doc(items,false);},projectGeometryFourViews(items,options){projections.push({items,options});return doc(items,true);},renderSvg(document,options){renders.push({document,options,format:'svg'});return '<svg width="'+options.width+'" height="'+options.height+'" viewBox="0 0 '+options.width+' '+options.height+'">'+(document.coverage.every(r=>r.status==='empty')?'':'<path/>')+'</svg>';},async renderPng(document,options){renders.push({document,options,format:'png'});await Promise.resolve();const white=document.coverage.every(r=>r.status==='empty'),key=JSON.stringify([options.width,options.height,white]);if(!cache.has(key)){const w=options.width,h=options.height,raw=Buffer.alloc(h*(w*3+1),255);for(let y=0;y<h;y++)raw[y*(w*3+1)]=0;if(!white)raw[1]=0;const head=Buffer.alloc(13);head.writeUInt32BE(w,0);head.writeUInt32BE(h,4);head[8]=8;head[9]=2;const chunk=(name,data)=>{const row=Buffer.alloc(data.length+12);row.writeUInt32BE(data.length);row.write(name,4);data.copy(row,8);return row;};cache.set(key,Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]));}return cache.get(key);}};}

test('whole original four-span inverse preserves four registrations and final awaited body',()=>{
 const source=original();assertMesh4Source(source);const result=rewriteMesh4Owner(source,ts);
 assert.equal(result.inverseWholeSource,source);assert.equal(result.registrations,4);assert.equal(result.changes.length,4);
 assert.equal(result.staticImportReplacements,3);assert.equal(result.dynamicImportExpressionReplacements,1);
 const dynamic=result.changes.find(row=>row.original==="import('../dist/index.js')");assert.ok(dynamic);
 assert.equal(dynamic.replacement,"owner.importPublic('../dist/index.js')");
 assert.ok(result.body.includes("await owner.importPublic('../dist/index.js')"));
 assert.equal(Object.hasOwn(proof(),'wholeNonImportBodyUnchanged'),false);
 for(const variant of [source.replace('radius: 2','radius: 3'),source.replace(' < 1e-9',' < 1e-3')]){
  assert.notEqual(variant,source);assert.throws(()=>rewriteMesh4Owner(variant,ts));
 }
});
test('dynamic import admission rejects computed/template/specifier/options/alias/context/await changes',()=>{
 const source=original(),expression="import('../dist/index.js')";
 const variants=[source.replace(expression,"import('../dist/'+'index.js')"),source.replace(expression,'import(`../dist/index.js`)'),
  source.replace(expression,"import('../dist/other.js')"),source.replace(expression,"import('../dist/index.js',{})"),
  source.replace('const { evaluateCadPart } = await','const { evaluateCadPart: renamed } = await'),
  source.replace('const { evaluateCadPart } = await','const { evaluateCadPart, importStep } = await'),
  source.replace('const { evaluateCadPart } = await','const namespace = await'),
  source.replace('await '+expression,expression),source.replace("async () => {\n  const { evaluateCadPart }","() => {\n  const { evaluateCadPart }"),source.replace("  const { evaluateCadPart } = await", "  const preceding=1; const { evaluateCadPart } = await"),
  source.replace(expression,"(import('../dist/index.js'), import('../dist/index.js'))"),source+'('];
 for(const variant of variants){assert.notEqual(variant,source);assert.throws(()=>adaptMesh4Import(variant,ts));}
});
test('admitted async facade binds without native work then observes accepted and refused evaluations once',async()=>{
 const args={original:true},snapshot={outputs:[]},reason={native:true};let invocations=0;
 const evaluate=value=>{invocations++;assert.equal(value,args);if(invocations===2)throw reason;return snapshot;};
 const owner=createMesh4Owner({nativeAPI:{evaluateCadPart:evaluate}});
 const capture=await finish(owner,()=>owner.test('awaited',async()=>{
  const promise=owner.importPublic('../dist/index.js');assert.ok(promise instanceof Promise);assert.equal(invocations,0);
  const facade=await promise;assert.deepEqual(Object.keys(facade),['evaluateCadPart']);
  assert.equal(facade.evaluateCadPart(args),snapshot);assert.throws(()=>facade.evaluateCadPart(args),value=>value===reason);
 }));
 assert.equal(capture.nativePassed,true);assert.equal(invocations,2);assert.equal(capture.calls[0].args[0],args);
 assert.equal(capture.calls[0].value,snapshot);assert.equal(capture.calls[1].reason,reason);assert.equal(capture.importBindings[0].nativeInvoked,false);
});
test('expected loader Promise settles async callback before later callbacks and lifecycle acceptance',async()=>{
 const order=[],owner=createMesh4Owner({nativeAPI:{evaluateCadPart:()=>({outputs:[]})}});
 const capture=await finish(owner,()=>{owner.test('first',async()=>{order.push('before');const a=await owner.importPublic('../dist/index.js'),b=await owner.importPublic('../dist/index.js');assert.equal(a,b);await Promise.resolve();order.push('after');a.evaluateCadPart();});owner.test('later',()=>order.push('later'));},2);
 assert.equal(capture.nativePassed,true);assert.deepEqual(order,['before','after','later']);assert.equal(capture.importBindings.length,2);assert.equal(capture.calls.length,1);
 // A separate fake module proves full initialization/late helper resolution and the generated awaited facade path.
 const fake=`import test from 'node:test';import assert from 'node:assert/strict';import {checkBrep} from '../dist/index.js';
 test('one',()=>late('one'));test('two',()=>late('two'));test('three',()=>late('three'));
 test('four',async()=>{const { evaluateCadPart } = await import('../dist/index.js');late('before-native');evaluateCadPart(seen);late('after-native');});
 const seen=[];const late=value=>seen.push(value);`;
 const adapted=adaptMesh4Import(fake,ts),rewritten=rewriteOwner(adapted.body,ts),snapshot={outputs:[]};
 const api={checkBrep:()=>({}),evaluateCadPart:()=>snapshot},queued=createMesh4Owner({nativeAPI:api});
 const module=await import('data:text/javascript,'+encodeURIComponent(rewritten.generated));
 const completed=await finish(queued,()=>module.initializeOriginal({owner:queued,assertAPI:assert,nativeAPI:api,internalAPI:{}}),4);
 assert.equal(completed.nativePassed,true);assert.deepEqual(completed.callbacks.map(row=>row.name),['one','two','three','four']);
 assert.deepEqual(completed.calls[0].args[0],['one','two','three','before-native','after-native']);
 assert.equal(completed.calls[0].value,snapshot);assert.equal(completed.importBindings.length,1);

});
test('loader failures are tagged observers even when caught; primitive native reasons remain original',async()=>{
 for(const reason of [undefined,null,false,0,'']){
  const owner=createMesh4Owner({nativeAPI:{evaluateCadPart:()=>({outputs:[]})},onEvent:phase=>{if(phase==='import-returned')throw reason;}});
  const capture=await finish(owner,()=>{owner.test('loader',async()=>{await owner.importPublic('../dist/index.js');});owner.test('native',()=>owner.call('checkBrep',()=>{throw reason;},[]));owner.test('later',()=>7);},3);
  assert.equal(capture.nativePassed,false);assert.equal(capture.callbacks[0].originalFailed,false);assert.equal(capture.callbacks[0].reason.cause,reason);
  assert.equal(capture.callbacks[1].originalFailed,true);assert.equal(capture.callbacks[1].reason,reason);assert.equal(capture.callbacks[2].resolution,7);
  const caught=createMesh4Owner(),bad=await finish(caught,()=>caught.test('caught',async()=>{try{await caught.importPublic('wrong');}catch{}}));
  assert.equal(bad.callbacks[0].rejected,false);assert.equal(bad.nativePassed,false);
 }
});
test('late binding/registration/native work disqualifies without invoking a native function',async()=>{
 const owner=createMesh4Owner({nativeAPI:{evaluateCadPart:()=>{throw Error('must not invoke');}}});
 const capture=await finish(owner,()=>owner.test('pure',()=>7));assert.equal(capture.nativePassed,true);
 assert.throws(()=>owner.test('late',()=>{}));assert.equal(capture.nativePassed,false);
 await assert.rejects(owner.importPublic('../dist/index.js'));let calls=0;
 assert.throws(()=>owner.call('checkBrep',()=>{calls++;},[]));assert.equal(calls,0);
});
test('canonical error predicate receives actual native reason; expected throws keep native success',async()=>{
 const reason={native:true},owner=createMesh4Owner();let predicates=0;
 const capture=await finish(owner,()=>owner.test('refused',()=>{
  assert.throws(()=>owner.call('brepFromTriangles',()=>{throw reason;},[]),value=>owner.call('isMeshBrepError',actual=>{predicates++;assert.equal(actual,reason);return true;},[value]));
 }));assert.equal(capture.nativePassed,true);assert.equal(predicates,1);assert.equal(capture.reportRows[0].args[0],reason);assert.equal(capture.producerGroups.length,0);
});
test('OBJ and STL soup retain exact arrays and null indices with no conversion/reparse',async()=>{
 const {capture,positions,indices,indexed}=await fakeCapture(['indexed','soup']);assert.equal(capture.nativePassed,true);
 const [obj,soup]=capture.producerGroups;assert.equal(obj.result,indexed);assert.equal(obj.positions,positions);assert.equal(obj.indices,indices);
 assert.equal(soup.result,positions);assert.equal(soup.positions,positions);assert.equal(soup.indices,null);
 assert.equal(mesh4SceneItems(obj)[0].positions,positions);assert.equal(mesh4SceneItems(obj)[0].indices,indices);
 assert.equal(mesh4SceneItems(soup)[0].positions,positions);assert.equal(mesh4SceneItems(soup)[0].indices,null);assert.equal(mesh4SceneItems(soup)[0].open,false);
});
test('failed OBJ descriptor is never invoked or retried and raw partial result remains retained',async()=>{
 let reads=0,getters=0;const positions=new Float64Array(9),result=new Proxy({positions},{getOwnPropertyDescriptor(target,key){if(key==='indices'){reads++;throw 0;}return Reflect.getOwnPropertyDescriptor(target,key);}});
 const owner=createMesh4Owner(),capture=await finish(owner,()=>owner.test('bad',()=>owner.call('readObj',()=>result,[])));
 assert.equal(reads,1);assert.equal(capture.producerGroups[0].result,result);assert.equal(capture.producerGroups[0].positions,positions);assert.equal(capture.producerGroups[0].complete,false);assert.equal(capture.nativePassed,false);
 const accessor=Object.defineProperty({positions},'indices',{get(){getters++;return new Uint32Array([0,1,2]);}}),other=createMesh4Owner();
 const blocked=await finish(other,()=>other.test('bad',()=>other.call('readObj',()=>accessor,[])));assert.equal(getters,0);assert.equal(blocked.nativePassed,false);
});
test('all repeated model outputs are retained; missing/accessor/sparse are not genuine empty',async()=>{
 const {capture,output}=await fakeCapture(['model','empty']);assert.equal(capture.nativePassed,true);assert.equal(capture.outputs.length,2);assert.equal(capture.producerGroups[0].occurrences[0].output,output);assert.equal(capture.producerGroups[0].occurrences[1].output,output);assert.equal(mesh4SceneItems(capture.producerGroups[1])[0].kind,'empty');
 for(const value of [{},Object.defineProperty({},'outputs',{get(){throw Error('must not run');}}),{outputs:Array(1)}]){
  const owner=createMesh4Owner(),partial=await finish(owner,()=>owner.test('bad',()=>owner.call('evaluateCadPart',()=>value,[])));
  assert.equal(partial.nativePassed,false);assert.equal(partial.producerGroups[0].result,value);assert.equal(partial.producerGroups[0].complete,false);
 }
});
test('binary selected view/text are visible before a failing caller assertion and selector adds no geometry',async()=>{
 const backing=new Uint8Array(20).fill(99),bytes=new Uint8Array(backing.buffer,5,7);bytes.fill(3);const saved=[];
 const owner=createMesh4Owner({onEvent(phase,row){if(phase==='native-returned'&&['encodeBinaryStl','exportStep'].includes(row.name))saved.push({api:row.name,value:row.value,selected:row.name==='encodeBinaryStl'?[...row.value]:undefined,view:row.binaryView});}});
 const capture=await finish(owner,()=>{owner.test('caller',()=>{assert.equal(owner.call('encodeBinaryStl',()=>bytes,[]),bytes);owner.call('exportStep',()=>'original',[]);assert.fail('deliberate caller failure');});owner.test('selector',()=>{const selected={};assert.equal(owner.call('outputOf',()=>selected,[]),selected);assert.throws(()=>owner.call('outputOf',()=>{throw 0;},[]),reason=>reason===0);});},2);
 assert.equal(capture.nativePassed,false);assert.equal(saved[0].value,bytes);assert.deepEqual(saved[0].view,{byteOffset:5,byteLength:7});assert.deepEqual(saved[0].selected,Array(7).fill(3));assert.equal(saved[1].value,'original');assert.equal(capture.producerGroups.length,0);assert.equal(capture.selectorValuesRetained,false);assert.equal(capture.selectorThrows[0].reason,0);
});
test('rejected native Promises are unsupported/handled once; loader Promise remains supported',async()=>{
 const unexpected=[],listener=reason=>unexpected.push(reason);process.on('unhandledRejection',listener);
 try{
  for(const name of ['evaluateCadPart','readObj','readStl','brepFromTriangles','checkBrep','encodeBinaryStl','outputOf']){
   const promise=Promise.reject({name}),owner=createMesh4Owner();let calls=0;
   const capture=await finish(owner,()=>owner.test('bad',()=>{try{owner.call(name,()=>{calls++;return promise;},[]);}catch{}}));
   assert.equal(calls,1);assert.equal(capture.nativePassed,false);assert.ok(capture.observationErrors.length>0);if(name!=='outputOf')assert.equal(capture.calls[0].value,promise);
  }
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(unexpected,[]);
 }finally{process.removeListener('unhandledRejection',listener);}
});
test('swallowed/async event IO and source/cleanup failures do not mask native falsey reasons',async()=>{
 for(const hook of [()=>{throw 0;},()=>Promise.reject(false)]){
  const owner=createMesh4Owner({onEvent:phase=>{if(phase==='native-returned')return hook();}});
  const capture=await finish(owner,()=>{owner.test('caught',()=>{try{owner.call('checkBrep',()=>({}),[]);}catch{}owner.call('checkBrep',()=>{throw 0;},[]);});owner.test('later',()=>7);},2);
  assert.equal(capture.nativePassed,false);assert.equal(capture.callbacks[0].reason,0);assert.equal(capture.callbacks[0].originalFailed,true);assert.equal(capture.callbacks[1].resolution,7);
 }
 const owner=createMesh4Owner();let guards=0;
 const capture=await finish(owner,()=>owner.test('original',()=>{throw undefined;}),1,{sourceGuard(){if(++guards===2)throw null;return{};},cleanup(){throw false;}});
 assert.equal(capture.callbacks[0].reasonPresent,true);assert.equal(capture.callbacks[0].reason,undefined);assert.equal(capture.cleanupReason,false);assert.ok(capture.lifecycleErrors.some(row=>row.reason===null));assert.equal(capture.nativePassed,false);
 const never=createMesh4Owner(),blocked=await finish(never,()=>{throw Error('must not initialize');},1,{sourceGuard(){throw undefined;}});assert.equal(blocked.notInvoked[0].reasonPresent,true);assert.equal(blocked.nativePassed,false);
});
test('wrong source/import proof or unaccepted native capture invokes no projection',async()=>{
 const {capture}=await fakeCapture(),api=fakeScene();
 for(const sourceProof of [{...proof(),unit:'wrong'},{...proof(),sha256:'wrong'},{...proof(),dynamicImportExpressionReplacements:0}])await assert.rejects(assertMesh4PublicImages({...capture,sourceProof},api));
 await assert.rejects(assertMesh4PublicImages({...capture,nativePassed:false},api));assert.equal(api.projections.length,0);
});
test('all actual route groups use strict unchanged Scene camera/q12 and hiddenOFF',async()=>{
 const {capture,positions,brep}=await fakeCapture(),api=fakeScene(),result=await assertMesh4PublicImages(capture,api);
 assert.deepEqual(result.errors,[]);assert.equal(result.cases.length,5);assert.equal(result.projectionReturns,10);assert.equal(result.renderReturns,30);assert.equal(result.meshGroups,2);assert.equal(result.directBrepGroups,1);assert.equal(result.emptyGroups,1);
 assert.equal(api.projections[0].items[0].positions,positions);assert.equal(api.projections[2].items[0].indices,null);assert.equal(api.projections[4].items[0].brep,brep);assert.equal(api.projections[6].items[0].brep,brep);assert.equal(api.projections[6].items[1].brep,brep);assert.equal(api.projections[8].items[0].kind,'empty');
 assert.ok(api.projections.every(row=>row.options.strict&&row.options.segmentsPerQuarter===12));assert.deepEqual(api.projections[0].options.camera,{position:[340,-420,300],target:[65,0,65],up:[0,0,1]});assert.ok(api.renders.every(row=>row.options.hiddenLines===false));
});
test('Scene refusal retains partial document and original mesh rather than recasting empty; later groups run',async()=>{
 const {capture}=await fakeCapture(['soup','model']),api=fakeScene(),partial={diagnostics:[{code:'BUDGET'}]},reason=Object.assign(Error('Scene refused'),{document:partial});const project=api.projectGeometry;let first=true;
 api.projectGeometry=(items,options)=>{if(first){first=false;throw reason;}return project(items,options);};
 const result=await assertMesh4PublicImages(capture,api);assert.equal(result.cases[0].documents[0].document,partial);assert.equal(result.cases[0].documents[0].reason,reason);assert.equal(result.cases[0].items[0].kind,'mesh');assert.equal(result.cases[0].items[0].indices,null);assert.equal(result.cases[1].renders.length,6);assert.ok(result.errors.some(row=>row.reason===reason));
});
test('raw sink failure retains actual docs before checks and continues later groups',async()=>{
 const {capture}=await fakeCapture(['indexed','brep']),api=fakeScene(),reason={sink:true};const result=await assertMesh4PublicImages(capture,api,{document(){throw reason;}});
 assert.equal(result.cases.length,2);assert.ok(result.cases.every(row=>row.documents.every(doc=>doc.document)));assert.equal(result.renderAttempts,0);assert.ok(result.errors.every(row=>row.reason===reason));assert.equal(capture.nativePassed,true);
});
test('actual SVG/PNG sinks precede validation; failed sinks and formats retain every return and later groups',async()=>{
 const {capture}=await fakeCapture(['soup','model']),api=fakeScene(),bytes=new Uint8Array([1]);let saved=0;api.renderSvg=()=>'<bad>';api.renderPng=async()=>bytes;
 const result=await assertMesh4PublicImages(capture,api,{asset(){saved++;throw 0;}});assert.equal(saved,12);assert.equal(result.renderReturns,12);assert.equal(result.cases[0].renders[1].value,bytes);assert.ok(result.errors.some(row=>row.stage==='asset-sink'&&row.reason===0));assert.ok(result.cases[1].renders.every(row=>row.outcome==='returned'&&!row.validated));assert.equal(capture.nativePassed,true);
});
