// Fake-only source/owner/image controls. No actual CAD/private/stages module is imported.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createRequire} from 'node:module';
import {deflateSync} from 'node:zlib';
import {createSubd14Owner,subd14MeshPolicy,SUBD14_REPORTS} from './subd14-owner.mjs';
import {settleSubd14MemoryOwner,SUBD14_OWNER,assertSubd14Source,rewriteSubd14Owner} from './subd14-source.mjs';
import {SUBD14_PUBLIC} from './subd14-rewrite.mjs';
import {subd14SceneItems,assertSubd14PublicImages} from './subd14-images.mjs';
import {assertSubd14Graph} from './subd14-public-child.mjs';
export const registeredControlCount=27;
const repositoryRoot=resolve(process.cwd(),'../..'),ts=createRequire(join(repositoryRoot,'package.json'))('typescript');
const original=()=>readFileSync(join(repositoryRoot,'packages/barocss-cad/test/subd.test.mjs'),'utf8');
const finish=(owner,initialize,count=1,extra={})=>settleSubd14MemoryOwner({owner,initialize,expectedRegistrations:count,sourceGuard:()=>({pure:true}),cleanup:()=>{},...extra});
const brep=(kind='solid',closed=kind==='solid')=>({bodies:[{id:'pure',kind,shells:['shell']}],shells:[{id:'shell',body:'pure',closed}],faces:[{}]});
const proof=()=>({unit:'subd14',owner:SUBD14_OWNER.name,sha256:SUBD14_OWNER.sha256,registrations:14});
const queueImports=(owner,a,b,c)=>{for(let i=0;i<14;i++)owner.test('pure-'+i,i===11?a:i===12?b:i===13?c:()=>{});};
async function fakeCapture(){const owner=createSubd14Owner(),b=brep();const capture=await finish(owner,()=>owner.test('fake',()=>{owner.call('subdBrep',()=>b,[]);owner.call('evaluateCadPart',()=>({outputs:[]}),[]);}));capture.sourceProof=proof();return{capture,b};}
const frame={right:[1,0,0],up:[0,1,0],toward:[0,0,1],edges:[],min:[0,0],max:[1,1]};
function fakeScene(){const projections=[],renders=[],cache=new Map();const doc=(items,four)=>({views:(four?['front','top','right','iso']:['camera']).map(id=>({id,projection:frame})),diagnostics:[{code:'TRIANGLE_SHEETS',message:'Pure diagnostic retained.'}],complete:true,partial:false,coverage:items.map(item=>({id:item.id,kind:item.kind,status:item.kind==='empty'?'empty':'projected',...(item.kind==='empty'?{reason:item.reason}:{}),views:[],diagnostics:[]}))});return{projections,renders,projectGeometry(items,options){projections.push({items,options});return doc(items,false);},projectGeometryFourViews(items,options){projections.push({items,options});return doc(items,true);},renderSvg(document,options){renders.push({document,options,format:'svg'});return '<svg width="'+options.width+'" height="'+options.height+'" viewBox="0 0 '+options.width+' '+options.height+'">'+(document.coverage.every(r=>r.status==='empty')?'':'<path/>')+'</svg>';},async renderPng(document,options){renders.push({document,options,format:'png'});await Promise.resolve();const white=document.coverage.every(r=>r.status==='empty'),key=JSON.stringify([options.width,options.height,white]);if(!cache.has(key)){const w=options.width,h=options.height,raw=Buffer.alloc(h*(w*3+1),255);for(let y=0;y<h;y++)raw[y*(w*3+1)]=0;if(!white)raw[1]=0;const head=Buffer.alloc(13);head.writeUInt32BE(w,0);head.writeUInt32BE(h,4);head[8]=8;head[9]=2;const chunk=(name,data)=>{const row=Buffer.alloc(data.length+12);row.writeUInt32BE(data.length);row.write(name,4);data.copy(row,8);return row;};cache.set(key,Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]));}return cache.get(key);}};}

test('whole14 source has exactly5static3awaited1URL spans and complete inverse',()=>{
 const source=original(),r=rewriteSubd14Owner(source,ts);assert.equal(r.inverseWholeSource,source);assert.equal(r.registrations,14);assert.equal(r.changes.length,9);assert.equal(r.staticImportReplacements,5);assert.equal(r.dynamicImportExpressionReplacements,3);assert.equal(r.sourceURLExpressionReplacements,1);
 let inverse=r.body;for(const row of [...r.changes].reverse()){assert.equal(inverse.slice(row.transformedStart,row.transformedEnd),row.replacement);inverse=inverse.slice(0,row.transformedStart)+row.original+inverse.slice(row.transformedEnd);}assert.equal(inverse,source);assert.match(source,/warm < 0\.5 \* cold/);assert.match(source,/const extrapolated = \(cage, l = 5\)/);
});
test('changed timing/refinement/fixtures/import alias/arguments and URL are refused',()=>{
 const source=original();for(const [a,b]of [['warm < 0.5 * cold','warm < 2 * cold'],["../conformance/r8/subd-pipe-clamp.json","../other.json"],["import('../dist/features/subd.js')","import('../dist/features/subd.js',{})"],['{ buildSubd }','{ buildSubd: other }'],['performance.now()','0'],['import.meta.url','"file:///tmp/other"'],['extrapolated(cage, 3)','extrapolated(cage, 1)']]){const value=source.replace(a,b);assert.notEqual(value,source);assert.throws(()=>assertSubd14Source(value));assert.throws(()=>rewriteSubd14Owner(value,ts));}
});
test('complete module initialization preserves direct actual class and local constants without native calls',async()=>{
 const rewritten=rewriteSubd14Owner(original(),ts),owner=createSubd14Owner();let calls=0;class ActualSubdError extends Error{}
 const nativeAPI=Object.fromEntries(SUBD14_PUBLIC.map(name=>[name,()=>{calls++;throw Error('No callback during initialization.');}]));nativeAPI.SubdError=ActualSubdError;
 const module=await import('data:text/javascript,'+encodeURIComponent(rewritten.generated));await module.initializeOriginal({owner,assertAPI:assert,nativeAPI,internalAPI:{tessellateBrepWithParameters(){}},externalAPI:{openEdges(){}},originalModuleURL:'file:///pure/original/subd.test.mjs'});
 assert.equal(owner.capture.registered.length,14);assert.equal(calls,0);assert.ok(rewritten.changes[2].replacement.includes('const SubdError=nativeAPI.SubdError;'));assert.ok(!rewritten.changes[2].replacement.includes('owner.call("SubdError"'));assert.equal(Object.hasOwn(owner.capture,'constantBindings'),false);
});
test('same graph admission preserves actual class/functions and rejects another native graph',()=>{
 class ActualSubdError extends Error{}const cad=Object.fromEntries(SUBD14_PUBLIC.map(n=>[n,()=>{}]));cad.SubdError=ActualSubdError;const builder={buildSubd(){},subdBrep:cad.subdBrep,SubdError:ActualSubdError},report={subdReport:cad.subdReport},tess={tessellateBrep:cad.tessellateBrep,tessellateBrepWithParameters(){}};
 assertSubd14Graph(cad,builder,report,tess);for(const patch of [{SubdError:class Other extends Error{}},{subdBrep(){}}])assert.throws(()=>assertSubd14Graph(cad,{...builder,...patch},report,tess));
});
test('both build bindings await one stable function without invoking native during import',async()=>{
 let calls=0;const result={brep:brep(),caps:new Map()},owner=createSubd14Owner({internalAPI:{buildSubd(){calls++;return result;}}});let first;
 const capture=await finish(owner,()=>queueImports(owner,async()=>{first=await owner.importOriginal('../dist/features/subd.js');assert.equal(calls,0);assert.equal(first.buildSubd(),result);},async()=>{const again=await owner.importOriginal('../dist/features/subd.js');assert.equal(first,again);assert.equal(first.buildSubd,again.buildSubd);assert.equal(again.buildSubd(),result);},()=>{}),14);
 assert.equal(capture.nativePassed,true);assert.equal(calls,2);assert.equal(capture.importBindings.length,2);assert.ok(capture.importBindings.every(r=>!r.nativeInvoked&&!r.namespaceImported));
});
test('original fs binding retains actual URL/utf8/text before caller JSON parse',async()=>{
 const url=new URL('file:///pure/subd-pipe-clamp.json'),text='{"original":true}',seen=[],owner=createSubd14Owner({externalAPI:{readFileSync(...args){assert.equal(args[0],url);assert.equal(args[1],'utf8');return text;}},onEvent:(phase,row)=>{if(phase==='native-returned'&&row.name==='readFileSync')seen.push(row.value);}});
 const capture=await finish(owner,()=>queueImports(owner,()=>{},()=>{},async()=>{const fs=await owner.importOriginal('node:fs');const value=fs.readFileSync(url,'utf8');assert.deepEqual(seen,[text]);assert.deepEqual(JSON.parse(value),{original:true});}),14);assert.equal(capture.nativePassed,true);assert.equal(capture.fileInputRows[0].args[0],url);assert.equal(capture.fileInputRows[0].value,text);
});
test('wrong/late/duplicate awaited bindings and accessor injected function fail closed',async()=>{
 let getters=0;const api=Object.defineProperty({},'buildSubd',{get(){getters++;return ()=>({brep:brep()});}}),owner=createSubd14Owner({internalAPI:api});
 const capture=await finish(owner,()=>queueImports(owner,async()=>{try{await owner.importOriginal('../dist/features/subd.js');}catch{}},()=>{},()=>{}),14);assert.equal(capture.nativePassed,false);assert.equal(getters,0);await assert.rejects(owner.importOriginal('../dist/features/subd.js'));
 const wrong=createSubd14Owner(),failed=await finish(wrong,()=>wrong.test('wrong',async()=>{try{await wrong.importOriginal('node:fs');}catch{}}));assert.equal(failed.nativePassed,false);
});
test('whole build wrapper remains raw with Maps/PolyMesh while only actual brep creates group',async()=>{
 const b=brep(),caps=new Map([['f',{poles:[]}]]),poly={vertices:[]},result={brep:b,caps,mesh:poly,quads:{},sharpEdges:new Set(),runs:new Map(),cells:[]},owner=createSubd14Owner();const capture=await finish(owner,()=>owner.test('build',()=>assert.equal(owner.call('buildSubd',()=>result,[]),result)));
 assert.equal(capture.nativePassed,true);const group=capture.producerGroups[0];assert.equal(group.result,result);assert.equal(group.breps[0],b);assert.equal(group.kind,'brep');assert.equal(capture.calls[0].value.caps,caps);assert.equal(subd14SceneItems(group)[0].brep,b);assert.equal(capture.producerGroups.length,1);
});
test('actual internal mesh wrapper retains parameters/segments/raw arrays and sheet policy',async()=>{
 const b=brep('sheet'),mesh={positions:new Float64Array([0,0,0]),indices:new Uint32Array([0,0,0]),normals:new Float32Array(3),faces:[],edges:[]},parameters=new Map(),segments=new Map(),result={mesh,parameters,segments},owner=createSubd14Owner();const capture=await finish(owner,()=>owner.test('mesh',()=>owner.call('tessellateBrepWithParameters',()=>result,[b])));const group=capture.producerGroups[0];assert.equal(capture.nativePassed,true);assert.equal(group.result,result);assert.equal(group.mesh,mesh);assert.equal(group.parameters,parameters);assert.equal(group.segments,segments);assert.equal(group.meshSourceBrep,b);const item=subd14SceneItems(group)[0];assert.equal(item.positions,mesh.positions);assert.equal(item.indices,mesh.indices);assert.equal(item.open,true);
});
test('mesh policy derives solid/sheet own shells before Scene and refuses mixed/unknown metadata',()=>{
 assert.equal(subd14MeshPolicy(brep()).open,false);assert.equal(subd14MeshPolicy(brep('sheet')).open,true);
 for(const value of [{},brep('solid',false),{...brep(),bodies:[]},{...brep(),shells:[]},{...brep(),bodies:[{id:'pure',kind:'unknown',shells:['shell']}]},{bodies:[{id:'a',kind:'solid',shells:['a']},{id:'b',kind:'sheet',shells:['b']}],shells:[{id:'a',body:'a',closed:true},{id:'b',body:'b',closed:false}]}])assert.throws(()=>subd14MeshPolicy(value));
});
test('partial build/mesh descriptors are retained before failure and never retried',async()=>{
 let reads=0;const result=new Proxy({},{getOwnPropertyDescriptor(){reads++;throw 0;}}),owner=createSubd14Owner();const capture=await finish(owner,()=>{owner.test('bad',()=>owner.call('buildSubd',()=>result,[]));owner.test('later',()=>9);},2);assert.equal(reads,1);assert.equal(capture.nativePassed,false);assert.equal(capture.producerGroups[0].result,result);assert.equal(capture.producerGroups[0].complete,false);assert.equal(capture.callbacks[1].resolution,9);
});
test('all model split outputs/repeated refs stay ordered; genuine zero outputs alone becomes empty',async()=>{
 const owner=createSubd14Owner(),a={id:'s/0',brep:brep()},b={id:'s/1',brep:brep('sheet')},outputs=[a,b,a],snapshot={outputs};const capture=await finish(owner,()=>owner.test('models',()=>{owner.call('evaluateCadPart',()=>snapshot,[]);owner.call('evaluateCadPart',()=>({outputs:[]}),[]);}));assert.equal(capture.nativePassed,true);const group=capture.producerGroups[0];assert.equal(group.outputs,outputs);const items=subd14SceneItems(group);assert.equal(items.length,3);assert.equal(items[0].brep,a.brep);assert.equal(items[2].brep,a.brep);assert.equal(subd14SceneItems(capture.producerGroups[1])[0].kind,'empty');
});
test('all math/report/openEdges calls retain actual argument/result trace with no report producer',async()=>{
 const owner=createSubd14Owner(),argument={},value={};const capture=await finish(owner,()=>owner.test('reports',()=>{for(const name of SUBD14_REPORTS)assert.equal(owner.call(name,()=>value,[argument]),value);}));assert.equal(capture.nativePassed,true);assert.equal(capture.reportRows.length,SUBD14_REPORTS.length);assert.equal(capture.producerGroups.length,0);for(const row of capture.reportRows){assert.equal(row.args[0],argument);assert.equal(row.value,value);}
});
test('timed build path has fixed row/ref capture but no external native event, clock or sink',async()=>{
 const order=[],owner=createSubd14Owner({onEvent:(phase,row)=>{if(phase.startsWith('native-'))order.push('external-'+row.name);}});let tick=0;const clock=()=>{order.push('fake-clock');return ++tick;};const result={brep:brep(),caps:new Map()};const capture=await finish(owner,()=>owner.test('ordering-only',()=>{clock();owner.call('buildSubd',()=>{order.push('actual-build');return result;},[]);clock();owner.call('checkBrep',()=>({valid:true}),[]);}));assert.equal(capture.nativePassed,true);assert.deepEqual(order.slice(0,3),['fake-clock','actual-build','fake-clock']);assert.ok(!order.some(v=>v==='external-buildSubd'));assert.equal(capture.calls[0].value,result);assert.equal(capture.producerGroups[0].result,result);
});
test('all falsey original errors preserve identity despite secondary observer errors and later callbacks',async()=>{
 for(const reason of [undefined,null,false,0,'']){const owner=createSubd14Owner({onEvent:phase=>{if(phase==='native-threw')throw reason;}}),capture=await finish(owner,()=>{owner.test('first',()=>owner.call('checkBrep',()=>{throw reason;},[]));owner.test('later',()=>3);},2);assert.equal(capture.nativePassed,false);assert.equal(capture.callbacks[0].reason,reason);assert.equal(capture.callbacks[0].originalFailed,true);assert.equal(capture.callbacks[1].resolution,3);}
});
test('caught tagged observer failures and async hooks cannot pass native acceptance',async()=>{
 for(const callback of [()=>{throw false;},()=>Promise.resolve()]){const owner=createSubd14Owner({onEvent:phase=>{if(phase==='native-returned')return callback();}}),capture=await finish(owner,()=>owner.test('caught',()=>{try{owner.call('checkBrep',()=>({}),[]);}catch{}}));assert.equal(capture.callbacks[0].rejected,false);assert.equal(capture.nativePassed,false);assert.ok(capture.observationErrors.length>0);}
});
test('native rejected Promises get a handler even before model descriptor event',async()=>{
 const unhandled=[],listener=reason=>unhandled.push(reason);process.on('unhandledRejection',listener);try{for(const name of ['evaluateCadPart','buildSubd','tessellateBrep','subdBrep','checkBrep','outputOf']){const owner=createSubd14Owner(),value=Promise.reject(0);let calls=0;const capture=await finish(owner,()=>owner.test('promise',()=>{try{owner.call(name,()=>{calls++;return value;},[]);}catch{}}));assert.equal(capture.nativePassed,false);assert.equal(calls,1);if(name!=='outputOf')assert.equal(capture.calls[0].value,value);}await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(unhandled,[]);}finally{process.removeListener('unhandledRejection',listener);}
});
test('selector remains counter/throw-only and no successful selector result creates a group',async()=>{
 const owner=createSubd14Owner(),result={};const capture=await finish(owner,()=>owner.test('selector',()=>{assert.equal(owner.call('outputOf',()=>result,[result]),result);try{owner.call('outputOf',()=>{throw 0;},[]);}catch{}}));assert.equal(capture.nativePassed,true);assert.equal(capture.calls.length,0);assert.equal(capture.producerGroups.length,0);assert.equal(capture.selectorThrows[0].reason,0);assert.equal(capture.counters[0].invoked,2);
});
test('original exchange text reaches real hook before caller; source/cleanup failures stay separate',async()=>{
 const seen=[],owner=createSubd14Owner({onEvent:(phase,row)=>{if(phase==='native-returned'&&row.name==='exportStep')seen.push(row.value);}});const capture=await finish(owner,()=>owner.test('exchange',()=>{const text=owner.call('exportStep',()=>'original',[]);assert.deepEqual(seen,[text]);}),1,{cleanup(){throw false;}});assert.equal(capture.nativePassed,false);assert.equal(capture.cleanupReason,false);assert.equal(capture.exchangeRows[0].value,'original');
 const blocked=createSubd14Owner(),result=await finish(blocked,()=>assert.fail(),1,{sourceGuard(){throw 0;}});assert.equal(result.initialized,false);assert.equal(result.nativePassed,false);
});
test('raw docs and every returned asset reach sinks before bad format validation',async()=>{
 const {capture}=await fakeCapture(),api=fakeScene(),docs=[],assets=[];api.renderSvg=()=>'<bad/>';const result=await assertSubd14PublicImages(capture,api,{document:(...args)=>docs.push(args),asset:(...args)=>assets.push(args)});assert.equal(docs.length,4);assert.equal(assets.length,12);assert.ok(result.errors.length>0);assert.equal(result.cases.length,2);assert.equal(capture.nativePassed,true);
});
test('partial Scene and falsey sink failures remain errors while later groups still run',async()=>{
 const {capture}=await fakeCapture(),api=fakeScene(),partial={complete:false,partial:true},seen=[];api.projectGeometry=()=>{throw Object.assign(Error('partial'),{document:partial});};const result=await assertSubd14PublicImages(capture,api,{document:(g,id,doc)=>{seen.push(doc);if(id==='single')throw 0;},asset:()=>{throw false;}});assert.equal(result.cases.length,2);assert.equal(seen.filter(v=>v===partial).length,2);assert.ok(result.errors.some(r=>r.reason===false));assert.ok(result.errors.some(r=>r.reason===0));
});
test('all measured G produces2Gdocs6Gassets with fixed camera/q12/hiddenOFF and no qualification',async()=>{
 const {capture}=await fakeCapture(),api=fakeScene(),docs=[],assets=[],result=await assertSubd14PublicImages(capture,api,{document:(...args)=>docs.push(args),asset:(...args)=>assets.push(args)}),G=capture.producerGroups.length;assert.deepEqual(result.errors,[]);assert.equal(docs.length,2*G);assert.equal(assets.length,6*G);assert.equal(result.renderValidated,6*G);for(const row of api.projections){assert.equal(row.options.segmentsPerQuarter,12);if(row.options.camera)assert.deepEqual(row.options.camera,{position:[340,-420,300],target:[65,0,65],up:[0,0,1]});}assert.ok(api.renders.every(r=>r.options.hiddenLines===false));assert.equal(result.wholeImageQualified,false);assert.equal(result.sparseCIImplemented,false);
});
// V2 additive healthy-state refusal controls. The original22 control bodies above remain exact.
test('healthy acceptance is revoked by a caught late allowed native call before any row/counter/native work',async()=>{
 let invoked=0;const owner=createSubd14Owner(),capture=await finish(owner,()=>owner.test('healthy',()=>7));
 assert.equal(capture.nativePassed,true);const before={calls:capture.calls.length,counters:capture.counters.length,callbacks:capture.callbacks.length,registered:capture.registered.length,bindings:capture.importBindings.length};
 let reason;try{owner.call('checkBrep',()=>{invoked++;return {};},[]);assert.fail('Late call must be refused.');}catch(value){reason=value;}
 assert.equal(capture.nativePassed,false);assert.equal(invoked,0);assert.equal(capture.observationErrors.length,1);const row=capture.observationErrors[0];assert.equal(row.phase,'native-outside-callback');assert.equal(row.tagged,reason);assert.ok(row.tagged instanceof Error);assert.equal(row.tagged.cause,row.reason);
 assert.deepEqual({calls:capture.calls.length,counters:capture.counters.length,callbacks:capture.callbacks.length,registered:capture.registered.length,bindings:capture.importBindings.length},before);
});
test('healthy acceptance is revoked by a caught late registration with no callback or queue addition',async()=>{
 let callbackInvoked=0;const owner=createSubd14Owner(),capture=await finish(owner,()=>owner.test('healthy',()=>7));assert.equal(capture.nativePassed,true);
 const before={calls:capture.calls.length,counters:capture.counters.length,callbacks:capture.callbacks.length,registered:capture.registered.length,bindings:capture.importBindings.length};let reason;
 try{owner.test('late',()=>{callbackInvoked++;});assert.fail('Late registration must be refused.');}catch(value){reason=value;}
 assert.equal(capture.nativePassed,false);assert.equal(callbackInvoked,0);assert.equal(capture.observationErrors.length,1);const row=capture.observationErrors[0];assert.equal(row.phase,'late-registration');assert.equal(row.tagged,reason);assert.ok(row.tagged instanceof Error);assert.equal(row.tagged.cause,row.reason);
 assert.deepEqual({calls:capture.calls.length,counters:capture.counters.length,callbacks:capture.callbacks.length,registered:capture.registered.length,bindings:capture.importBindings.length},before);
});
test('healthy acceptance is revoked by a rejected late import with one refusal trace and zero private or IO calls',async()=>{
 let native=0,io=0;const owner=createSubd14Owner({internalAPI:{buildSubd(){native++;return {brep:brep()};}},externalAPI:{readFileSync(){io++;return 'original';}}}),capture=await finish(owner,()=>owner.test('healthy',()=>7));assert.equal(capture.nativePassed,true);
 const before={calls:capture.calls.length,counters:capture.counters.length,callbacks:capture.callbacks.length,registered:capture.registered.length};let reason;
 try{await owner.importOriginal('../dist/features/subd.js');assert.fail('Late binding must reject.');}catch(value){reason=value;}
 assert.equal(capture.nativePassed,false);assert.equal(native,0);assert.equal(io,0);assert.equal(capture.observationErrors.length,1);const row=capture.observationErrors[0];assert.equal(row.phase,'import-binding');assert.equal(row.tagged,reason);assert.ok(row.tagged instanceof Error);assert.equal(row.tagged.cause,row.reason);
 assert.deepEqual({calls:capture.calls.length,counters:capture.counters.length,callbacks:capture.callbacks.length,registered:capture.registered.length},before);
 assert.equal(capture.importBindings.length,1);const binding=capture.importBindings[0];assert.equal(binding.outcome,'failed');assert.equal(binding.reasonPresent,true);assert.equal(binding.reason,row.reason);assert.equal(binding.nativeInvoked,false);assert.equal(binding.namespaceImported,false);assert.equal(Object.hasOwn(binding,'facade'),false);
});
test('caught unknown, outside and not-yet-invoked calls cannot be accepted or create original native rows',async()=>{
 for(const mode of ['unknown','outside','not-invoked']){
  let invoked=0,reason;let owner;
  const refused=()=>{try{owner.call(mode==='unknown'?'unsupported-original-api':'checkBrep',()=>{invoked++;return {};},[]);assert.fail('Operation must be refused.');}catch(value){reason=value;}};
  owner=createSubd14Owner({onEvent:phase=>{if(mode==='not-invoked'&&phase==='callback-before')refused();}});
  const capture=await finish(owner,()=>{if(mode==='outside')refused();owner.test('original',()=>{if(mode==='unknown')refused();return 7;});});
  assert.equal(capture.nativePassed,false);assert.equal(invoked,0);assert.equal(capture.calls.length,0);assert.equal(capture.counters.length,0);assert.equal(capture.producerAttempts.length,0);assert.equal(capture.producerGroups.length,0);assert.equal(capture.callbacks.length,1);assert.equal(capture.callbacks[0].resolution,7);assert.equal(capture.registered.length,1);
  assert.equal(capture.observationErrors.length,1);const row=capture.observationErrors[0];assert.equal(row.phase,mode==='unknown'?'unmapped-original-api':'native-outside-callback');assert.equal(row.tagged,reason);assert.ok(row.tagged instanceof Error);assert.equal(row.tagged.cause,row.reason);
 }
});
test('own tagged falsey observer failure and identical falsey native reason stay distinct with later settlement',async()=>{
 for(const reason of [undefined,null,false,0,'']){
  let returns=0;const owner=createSubd14Owner({onEvent:phase=>{if(phase==='native-returned'&&++returns===1)throw reason;}});
  const capture=await finish(owner,()=>{owner.test('observer',()=>owner.call('checkBrep',()=>({valid:true}),[]));owner.test('native',()=>owner.call('checkBrep',()=>{throw reason;},[]));owner.test('later',()=>9);},3);
  assert.equal(capture.nativePassed,false);assert.equal(capture.observationErrors.length,1);const tagged=capture.observationErrors[0].tagged;assert.ok(tagged instanceof Error);assert.equal(tagged.cause,reason);assert.equal(capture.callbacks[0].reason,tagged);assert.equal(capture.callbacks[0].originalFailed,false);
  assert.equal(capture.calls[0].outcome,'returned');assert.equal(capture.calls[1].outcome,'threw');assert.equal(capture.calls[1].reason,reason);assert.equal(capture.callbacks[1].reason,reason);assert.equal(capture.callbacks[1].originalFailed,true);assert.equal(capture.callbacks[2].resolution,9);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled));
  // This independent owner exercises SubD's private loaderTags refinement, not only base event tags.
  let privateBuildCalls=0;
  const loaderOwner=createSubd14Owner({internalAPI:{buildSubd(){privateBuildCalls++;return {brep:brep()};}},onEvent:phase=>{if(phase==='import-before')throw reason;}});
  const loaderCapture=await finish(loaderOwner,()=>queueImports(loaderOwner,
    async()=>{await loaderOwner.importOriginal('../dist/features/subd.js');},
    ()=>loaderOwner.call('checkBrep',()=>{throw reason;},[]),()=>9),14);
  assert.equal(loaderCapture.nativePassed,false);assert.equal(privateBuildCalls,0);assert.equal(loaderCapture.observationErrors.length,1);
  const loaderObservation=loaderCapture.observationErrors[0],loaderTag=loaderObservation.tagged;
  assert.equal(loaderObservation.phase,'import-binding');assert.equal(loaderObservation.reason,reason);assert.ok(loaderTag instanceof Error);assert.equal(loaderTag.cause,reason);
  assert.equal(loaderCapture.callbacks[11].reason,loaderTag);assert.equal(loaderCapture.callbacks[11].originalFailed,false);assert.equal(loaderCapture.callbacks[11].rejected,true);
  assert.equal(loaderCapture.callbacks[12].reason,reason);assert.equal(loaderCapture.callbacks[12].originalFailed,true);assert.equal(loaderCapture.callbacks[12].rejected,true);
  assert.equal(loaderCapture.callbacks[13].resolution,9);assert.ok(loaderCapture.callbacks.every(row=>row.invoked&&row.settled));
  assert.equal(loaderCapture.calls.length,1);assert.equal(loaderCapture.calls[0].name,'checkBrep');assert.equal(loaderCapture.calls[0].reason,reason);assert.equal(loaderCapture.producerAttempts.length,0);
  assert.equal(loaderCapture.importBindings.length,1);assert.equal(loaderCapture.importBindings[0].outcome,'failed');assert.equal(loaderCapture.importBindings[0].reason,reason);assert.equal(loaderCapture.importBindings[0].nativeInvoked,false);assert.equal(loaderCapture.importBindings[0].namespaceImported,false);
 }
});
