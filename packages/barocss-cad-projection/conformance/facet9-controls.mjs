// Pure fake protocol controls only. No actual CAD or projector import.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createRequire} from 'node:module';
import {deflateSync} from 'node:zlib';
import {createFacet9Owner,FACET9_REPORTS,FACET9_DIRECT,FACET9_MESHES} from './facet9-owner.mjs';
import {settleFacet9MemoryOwner,FACET9_OWNER,assertFacet9Source,rewriteFacet9Owner} from './facet9-source.mjs';
import {FACET9_BINDINGS,FACET9_CONSTANTS} from './facet9-rewrite.mjs';
import {facet9SceneItems,assertFacet9PublicImages} from './facet9-images.mjs';
export const registeredControlCount=26;
const repositoryRoot=resolve(process.cwd(),'../..');
const ts=createRequire(join(repositoryRoot,'package.json'))('typescript');
const original=()=>readFileSync(join(repositoryRoot,'packages/barocss-cad/test',FACET9_OWNER.name),'utf8');
const finish=(owner,initialize,count=1,extra={})=>settleFacet9MemoryOwner({owner,initialize,expectedRegistrations:count,sourceGuard:()=>({pure:true}),cleanup:()=>{},...extra});
const proof=()=>({unit:'facet9',owner:FACET9_OWNER.name,sha256:FACET9_OWNER.sha256,wholeNonImportBodyUnchanged:true,registrations:9,imports:[],constantNames:[...FACET9_CONSTANTS],actualCadPartError:class PureError extends Error{}});
async function fakeCapture(){const owner=createFacet9Owner(),brep={faces:[{}]},output={id:'pure',brep};const capture=await finish(owner,()=>owner.test('pure',()=>{owner.call('facetBrepFromTriangles',()=>brep,[]);owner.call('facetBrepsFromTriangles',()=>[brep,brep],[]);owner.call('evaluateCadPart',()=>({outputs:[]}),[]);}));capture.sourceProof=proof();return{capture,brep,output};}
const frame={right:[1,0,0],up:[0,1,0],toward:[0,0,1],edges:[],min:[0,0],max:[1,1]};
function fakeScene(){const projections=[],renders=[],cache=new Map();const doc=(items,four)=>({views:(four?['front','top','right','iso']:['camera']).map(id=>({id,projection:frame})),diagnostics:[{code:'TRIANGLE_SHEETS',message:'Pure diagnostic retained.'}],complete:true,partial:false,coverage:items.map(item=>({id:item.id,kind:item.kind,status:item.kind==='empty'?'empty':'projected',...(item.kind==='empty'?{reason:item.reason}:{}),views:[],diagnostics:[]}))});return{projections,renders,projectGeometry(items,options){projections.push({items,options});return doc(items,false);},projectGeometryFourViews(items,options){projections.push({items,options});return doc(items,true);},renderSvg(document,options){renders.push({document,options,format:'svg'});return '<svg width="'+options.width+'" height="'+options.height+'" viewBox="0 0 '+options.width+' '+options.height+'">'+(document.coverage.every(r=>r.status==='empty')?'':'<path/>')+'</svg>';},async renderPng(document,options){renders.push({document,options,format:'png'});await Promise.resolve();const white=document.coverage.every(r=>r.status==='empty'),key=JSON.stringify([options.width,options.height,white]);if(!cache.has(key)){const w=options.width,h=options.height,raw=Buffer.alloc(h*(w*3+1),255);for(let y=0;y<h;y++)raw[y*(w*3+1)]=0;if(!white)raw[1]=0;const head=Buffer.alloc(13);head.writeUInt32BE(w,0);head.writeUInt32BE(h,4);head[8]=8;head[9]=2;const chunk=(name,data)=>{const row=Buffer.alloc(data.length+12);row.writeUInt32BE(data.length);row.write(name,4);data.copy(row,8);return row;};cache.set(key,Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]));}return cache.get(key);}};}

test('whole original three-span inverse preserves all9 callbacks and every non-import byte',()=>{
 const source=original(),result=rewriteFacet9Owner(source,ts);assert.equal(result.inverseWholeSource,source);assert.equal(result.registrations,9);assert.equal(result.changes.length,3);
 let inverse=result.body;for(const row of [...result.changes].reverse()){assert.equal(inverse.slice(row.transformedStart,row.transformedEnd),row.replacement);inverse=inverse.slice(0,row.transformedStart)+row.original+inverse.slice(row.transformedEnd);}assert.equal(inverse,source);
 assert.match(source,/6240-triangle/);assert.match(source,/25280 triangles/);assert.match(source,/k < 2000/);
});
test('whole source pin refuses changed large guards, classifier loop, tolerance, constant uses and imports',()=>{
 const source=original();for(const [from,to]of [['k < 2000','k < 20'],['6240-triangle','62-triangle'],['25280 triangles','2528 triangles'],['< 1e-9','< 1e-3'],['FACET_EXPLODE_TRIANGLES','500000'],['readObj,','readObj as mesh,']]){const changed=source.replace(from,to);assert.notEqual(changed,source);assert.throws(()=>assertFacet9Source(changed));assert.throws(()=>rewriteFacet9Owner(changed,ts));}
});
test('constants read actual injected values once without native calls; actual class direct binding remains',async()=>{
 let calls=0,reads=0;class ActualClass extends Error{}
 const nativeAPI=Object.fromEntries(FACET9_BINDINGS.map(name=>[name,()=>{calls++;throw new Error('No original callback may execute during initialization.');}]));nativeAPI.CadPartError=ActualClass;
 for(const name of FACET9_CONSTANTS)Object.defineProperty(nativeAPI,name,{get(){reads++;return name==='FACET_PREVIEW_TRIANGLES'?713:19001;}});
 const owner=createFacet9Owner(),rewritten=rewriteFacet9Owner(original(),ts),module=await import('data:text/javascript,'+encodeURIComponent(rewritten.generated));
 await module.initializeOriginal({owner,assertAPI:assert,nativeAPI,internalAPI:{}});
 assert.equal(owner.capture.registered.length,9);assert.equal(calls,0);assert.equal(reads,2);
 assert.deepEqual(owner.capture.constantBindings,[{name:'FACET_PREVIEW_TRIANGLES',value:713},{name:'FACET_EXPLODE_TRIANGLES',value:19001}]);
 assert.ok(rewritten.changes[2].replacement.includes("assertAPI.equal(typeof nativeAPI.CadPartError,'function');const CadPartError=nativeAPI.CadPartError;"));
 assert.ok(!rewritten.changes[2].replacement.includes('owner.call("FACET_'));
});
test('constant adaptation rejects missing, callable and nonfinite injected values',async()=>{
 const rewritten=rewriteFacet9Owner(original(),ts),module=await import('data:text/javascript,'+encodeURIComponent(rewritten.generated));
 for(const value of [undefined,()=>5000,Infinity,NaN]){const nativeAPI=Object.fromEntries(FACET9_BINDINGS.map(name=>[name,()=>{}]));nativeAPI.FACET_PREVIEW_TRIANGLES=value;nativeAPI.FACET_EXPLODE_TRIANGLES=16000;await assert.rejects(module.initializeOriginal({owner:createFacet9Owner(),assertAPI:assert,nativeAPI,internalAPI:{}}));}
});
test('every direct producer retains actual result, arguments, receiver and native class reason',async()=>{
 class ActualError extends Error{}const error=new ActualError(),owner=createFacet9Owner(),brep={faces:[]},arg={};let calls=0;
 const capture=await finish(owner,()=>owner.test('direct',()=>{for(const name of FACET9_DIRECT){assert.equal(owner.call(name,function(value){assert.equal(this,undefined);assert.equal(value,arg);calls++;return brep;},[arg]),brep);}assert.throws(()=>owner.call('checkBrep',()=>{throw error;},[brep]),reason=>reason===error&&reason instanceof ActualError);}));
 assert.equal(capture.nativePassed,true);assert.equal(calls,4);assert.equal(capture.producerGroups.length,4);for(const group of capture.producerGroups){assert.equal(group.result,brep);assert.equal(group.breps[0],brep);}assert.equal(capture.reportRows[0].reason,error);
});
test('ordered native array retains every repeated actual BRep and indexed Scene item',async()=>{
 const owner=createFacet9Owner(),a={},b={},array=[a,b,a];const capture=await finish(owner,()=>owner.test('array',()=>assert.equal(owner.call('facetBrepsFromTriangles',()=>array,[]),array)));
 assert.equal(capture.nativePassed,true);const group=capture.producerGroups[0];assert.equal(group.result,array);assert.deepEqual(group.breps,[a,b,a]);const items=facet9SceneItems(group);assert.equal(items.length,3);assert.equal(items[0].brep,a);assert.equal(items[2].brep,a);assert.notEqual(items[0].id,items[2].id);
});
test('sparse/accessor/invalid native arrays retain raw and partial occurrences without getter calls',async()=>{
 let reads=0;for(const array of [[{},,{}],Object.defineProperty([{}],'0',{get(){reads++;return {};}}),[{},0,{}],{}]){const owner=createFacet9Owner(),capture=await finish(owner,()=>owner.test('bad',()=>owner.call('facetBrepsFromTriangles',()=>array,[])));assert.equal(capture.nativePassed,false);assert.equal(capture.producerGroups[0].result,array);assert.equal(capture.producerGroups[0].complete,false);assert.throws(()=>facet9SceneItems(capture.producerGroups[0]));}assert.equal(reads,0);
});
test('native array descriptor reflection failure is not retried in finally reconciliation',async()=>{
 let reads=0;const array=new Proxy([{}],{getOwnPropertyDescriptor(target,key){if(key==='0'){reads++;throw 0;}return Reflect.getOwnPropertyDescriptor(target,key);}}),owner=createFacet9Owner();const capture=await finish(owner,()=>owner.test('proxy',()=>owner.call('facetBrepsFromTriangles',()=>array,[])));
 assert.equal(reads,1);assert.equal(capture.nativePassed,false);assert.equal(capture.producerGroups[0].result,array);assert.equal(capture.producerGroups[0].occurrences.length,1);assert.equal(capture.observationErrors[0].reason,0);
});
test('only complete returned empty array or model becomes explicit empty Scene',async()=>{
 const owner=createFacet9Owner(),capture=await finish(owner,()=>owner.test('empty',()=>{owner.call('facetBrepsFromTriangles',()=>[],[]);owner.call('evaluateCadPart',()=>({outputs:[]}),[]);}));assert.equal(capture.nativePassed,true);for(const group of capture.producerGroups){const items=facet9SceneItems(group);assert.equal(items.length,1);assert.equal(items[0].kind,'empty');assert.ok(items[0].reason.length>0);}
});
test('model and reevaluate retain all outputs/reused refs and remain separate groups',async()=>{
 const owner=createFacet9Owner(),a={id:'m/0',brep:{}},b={id:'m/1',brep:{}},outputs=[a,b,a],snapshot={outputs};const capture=await finish(owner,()=>owner.test('models',()=>{owner.call('evaluateCadPart',()=>snapshot,[]);owner.call('reevaluate',()=>snapshot,[]);}));assert.equal(capture.nativePassed,true);assert.equal(capture.producerGroups.length,2);for(const group of capture.producerGroups){assert.equal(group.outputs,outputs);assert.equal(group.result,snapshot);assert.equal(group.occurrences[2].output,a);assert.equal(facet9SceneItems(group).length,3);}
});
test('original indexed OBJ and outward tessellation arrays/metadata stay actual refs',async()=>{
 const mesh={positions:new Float64Array([0,0,0]),indices:new Uint32Array([0,0,0]),normals:new Float32Array([0,0,1]),faces:[{}],edges:[{}]},owner=createFacet9Owner();const capture=await finish(owner,()=>owner.test('mesh',()=>{for(const name of FACET9_MESHES)owner.call(name,()=>mesh,[]);}));assert.equal(capture.nativePassed,true);for(const group of capture.producerGroups){for(const key of ['positions','indices','normals','faces','edges'])assert.equal(group[key],mesh[key]);const item=facet9SceneItems(group)[0];assert.equal(item.positions,mesh.positions);assert.equal(item.indices,mesh.indices);assert.equal(item.open,false);}
});
test('facetPieces is full retained report only; all report APIs preserve whole returned values',async()=>{
 const pieces=[{triangles:12,volume:1000},{triangles:24,volume:4}],owner=createFacet9Owner();const capture=await finish(owner,()=>owner.test('reports',()=>{for(const name of FACET9_REPORTS)assert.equal(owner.call(name,()=>pieces,[pieces]),pieces);}));assert.equal(capture.nativePassed,true);assert.equal(capture.producerGroups.length,0);assert.equal(capture.reportRows.length,FACET9_REPORTS.length);for(const row of capture.reportRows){assert.equal(row.value,pieces);assert.equal(row.args[0],pieces);}
});
test('every actual caller classifier iteration and original skip are retained in exact order',async()=>{
 const owner=createFacet9Owner(),points=[];const capture=await finish(owner,()=>owner.test('classifier',()=>{for(let k=0;k<9;k++){if(k===4)continue;const point=[k,0,0];points.push(point);owner.call('classifyPointInFacets',(_,p)=>p[0]%2?'inside':'outside',[{},point]);}}));assert.equal(capture.nativePassed,true);assert.equal(capture.reportRows.length,8);for(let i=0;i<points.length;i++)assert.equal(capture.reportRows[i].args[1],points[i]);
});
test('selector counters retain falsey throw refs but no successful query args/results/events',async()=>{
 const events=[],owner=createFacet9Owner({onEvent:(phase,row)=>events.push([phase,row])}),value={};const capture=await finish(owner,()=>owner.test('selector',()=>{assert.equal(owner.call('outputOf',()=>value,[value]),value);for(const reason of [undefined,null,false,0,'']){try{owner.call('outputOf',()=>{throw reason;},[value]);assert.fail();}catch(error){assert.equal(error,reason);}}}));assert.equal(capture.nativePassed,true);assert.equal(capture.calls.length,0);assert.equal(capture.selectorThrows.length,5);assert.ok(!events.some(([phase])=>phase==='native-before'));assert.equal(capture.counters[0].invoked,6);assert.equal(capture.counters[0].returned,1);assert.equal(capture.counters[0].threw,5);
});
test('exchange sink receives original text before caller assertion; failure remains tagged',async()=>{
 const texts=[],owner=createFacet9Owner({onEvent:(phase,row)=>{if(phase==='native-returned'&&row.name==='exportStep'){texts.push(row.value);throw false;}}});const capture=await finish(owner,()=>{owner.test('caller',()=>{try{owner.call('exportStep',()=>'exact-original-text',[]);}catch{}});owner.test('later',()=>7);},2);assert.deepEqual(texts,['exact-original-text']);assert.equal(capture.exchangeRows[0].value,texts[0]);assert.equal(capture.nativePassed,false);assert.equal(capture.observationErrors[0].reason,false);assert.equal(capture.callbacks[1].resolution,7);
});
test('all falsey native reasons survive later equal observer reasons and later callbacks',async()=>{
 for(const reason of [undefined,null,false,0,'']){const owner=createFacet9Owner({onEvent:phase=>{if(phase==='native-threw')throw reason;}}),capture=await finish(owner,()=>{owner.test('first',()=>owner.call('checkBrep',()=>{throw reason;},[]));owner.test('later',()=>11);},2);assert.equal(capture.nativePassed,false);assert.equal(capture.calls[0].reason,reason);assert.equal(capture.callbacks[0].reason,reason);assert.equal(capture.callbacks[0].originalFailed,true);assert.equal(capture.callbacks[1].resolution,11);}
});
test('caught observer failure remains rejected even after same falsey native reason is caught',async()=>{
 const owner=createFacet9Owner({onEvent:phase=>{if(phase==='native-returned')throw 0;}}),capture=await finish(owner,()=>owner.test('caught',()=>{try{owner.call('checkBrep',()=>({}),[]);}catch{}try{owner.call('checkBrep',()=>{throw 0;},[]);}catch{}}));assert.equal(capture.callbacks[0].rejected,false);assert.equal(capture.nativePassed,false);assert.equal(capture.observationErrors[0].reason,0);assert.equal(capture.calls[1].reason,0);
});
test('unexpected rejected native Promises are retained/handled without retries, including model descriptors',async()=>{
 const unhandled=[],listener=reason=>unhandled.push(reason);process.on('unhandledRejection',listener);try{for(const name of ['evaluateCadPart','facetBrepsFromTriangles','facetBrepFromTriangles','readObj','checkBrep','outputOf']){const owner=createFacet9Owner(),value=Promise.reject(0);let invoked=0;const capture=await finish(owner,()=>owner.test('promise',()=>{try{assert.equal(owner.call(name,()=>{invoked++;return value;},[]),value);}catch{}}));assert.equal(invoked,1);assert.equal(capture.nativePassed,false);if(name!=='outputOf')assert.equal(capture.calls[0].value,value);}await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(unhandled,[]);}finally{process.removeListener('unhandledRejection',listener);}
});
test('async events, preflight/cleanup failures and late native work remain scope failures',async()=>{
 const asyncOwner=createFacet9Owner({onEvent:phase=>phase==='native-returned'?Promise.resolve():undefined}),asyncCapture=await finish(asyncOwner,()=>asyncOwner.test('async',()=>{try{asyncOwner.call('checkBrep',()=>({}),[]);}catch{}}));assert.equal(asyncCapture.nativePassed,false);
 const before=createFacet9Owner(),pre=await finish(before,()=>before.test('never',()=>assert.fail()),1,{sourceGuard(){throw false;}});assert.equal(pre.nativePassed,false);assert.equal(pre.initialized,false);
 const owner=createFacet9Owner(),capture=await finish(owner,()=>owner.test('complete',()=>1),1,{cleanup(){throw 0;}});assert.equal(capture.nativePassed,false);assert.equal(capture.cleanupReason,0);assert.throws(()=>owner.call('checkBrep',()=>({}),[]));assert.throws(()=>owner.test('late',()=>1));
});
test('all raw docs and returned assets reach sinks before deliberately failing validation',async()=>{
 const {capture}=await fakeCapture(),api=fakeScene(),docs=[],assets=[];const normal=api.projectGeometry;api.projectGeometry=(...args)=>{const doc=normal(...args);doc.complete=false;return doc;};api.renderSvg=()=>'<invalid-svg/>';
 const result=await assertFacet9PublicImages(capture,api,{document:(g,id,doc)=>docs.push({g,id,doc}),asset:(g,name,value)=>assets.push({g,name,value})});assert.equal(docs.length,6);assert.ok(docs.some(row=>row.doc.complete===false));assert.ok(assets.some(row=>row.name==='four.svg'&&row.value==='<invalid-svg/>'));assert.ok(result.errors.length>0);assert.equal(capture.nativePassed,true);assert.equal(result.cases.length,3);
});
test('partial Scene and falsey document/asset sink errors survive while later groups run',async()=>{
 const {capture}=await fakeCapture(),api=fakeScene(),partial={complete:false,partial:true},seen=[];let calls=0;api.projectGeometry=()=>{calls++;throw Object.assign(new Error('partial'),{document:partial});};
 const result=await assertFacet9PublicImages(capture,api,{document:(g,id,doc)=>{seen.push(doc);if(id==='single')throw 0;},asset:()=>{throw false;}});assert.equal(calls,3);assert.equal(result.cases.length,3);assert.equal(seen.filter(doc=>doc===partial).length,3);assert.ok(result.errors.some(row=>row.reason===0));assert.ok(result.errors.some(row=>row.reason===false));
});
test('healthy measured G routes2G documents6G assets with unchanged camera/q12/layouts and no qualification',async()=>{
 const {capture}=await fakeCapture(),api=fakeScene(),documents=[],assets=[],result=await assertFacet9PublicImages(capture,api,{document:(...args)=>documents.push(args),asset:(...args)=>assets.push(args)});const G=capture.producerGroups.length;assert.deepEqual(result.errors,[]);assert.equal(documents.length,2*G);assert.equal(assets.length,6*G);assert.equal(result.projectionAttempts,2*G);assert.equal(result.renderValidated,6*G);for(const row of api.projections){assert.equal(row.options.segmentsPerQuarter,12);assert.equal(row.options.strict,true);if(row.options.camera)assert.deepEqual(row.options.camera,{position:[340,-420,300],target:[65,0,65],up:[0,0,1]});}for(const row of api.renders)assert.equal(row.options.hiddenLines,false);assert.equal(result.wholeImageQualified,false);assert.equal(result.sparseCIImplemented,false);
});

test('caught unknown active preflight and outside/before-invoked calls remain observer failures with zero native rows',async()=>{
 let nativeCalls=0;
 const owner=createFacet9Owner();
 const capture=await finish(owner,()=>owner.test('caught',()=>{
  let reason;try{owner.call('unknownOriginalAPI',()=>{nativeCalls++;},[]);}catch(value){reason=value;}
  assert.equal(reason,owner.capture.observationErrors.at(-1).tagged);return 7;
 }));
 assert.equal(capture.callbacks[0].rejected,false);assert.equal(capture.callbacks[0].resolution,7);
 assert.equal(capture.nativePassed,false);assert.equal(capture.observationErrors[0].phase,'unmapped-original-api');
 assert.equal(capture.calls.length,0);assert.equal(capture.counters.length,0);assert.equal(nativeCalls,0);
 const outside=createFacet9Owner();assert.throws(()=>outside.call('checkBrep',()=>{nativeCalls++;},[]));
 const early=await finish(outside,()=>outside.test('healthy-callback',()=>9));
 assert.equal(early.callbacks[0].resolution,9);assert.equal(early.nativePassed,false);assert.equal(early.calls.length,0);assert.equal(early.counters.length,0);
 let beforeInvoked;
 const hookOwner=createFacet9Owner({onEvent:phase=>{if(phase==='callback-before')try{hookOwner.call('checkBrep',()=>{nativeCalls++;},[]);}catch(reason){beforeInvoked=reason;}}});
 const hook=await finish(hookOwner,()=>hookOwner.test('before-invoked',()=>11));
 assert.equal(beforeInvoked,hook.observationErrors.at(-1).tagged);assert.equal(hook.callbacks[0].resolution,11);assert.equal(hook.nativePassed,false);assert.equal(hook.calls.length,0);assert.equal(hook.counters.length,0);assert.equal(nativeCalls,0);
});
test('uncaught own preflight is observer-only while native falsey reasons and later callbacks retain identity',async()=>{
 for(const nativeReason of [undefined,null,false,0,'']){
  let nativeCalls=0;const owner=createFacet9Owner();
  const capture=await finish(owner,()=>{
   owner.test('unknown',()=>owner.call('unknownOriginalAPI',()=>{nativeCalls++;},[]));
   owner.test('original-native-failure',()=>owner.call('checkBrep',()=>{nativeCalls++;throw nativeReason;},[]));
   owner.test('later',()=>13);
  },3);
  assert.equal(capture.nativePassed,false);assert.equal(capture.callbacks[0].originalFailed,false);
  assert.equal(capture.callbacks[0].reason,capture.observationErrors[0].tagged);
  assert.equal(capture.callbacks[1].originalFailed,true);assert.equal(capture.callbacks[1].reasonPresent,true);assert.equal(capture.callbacks[1].reason,nativeReason);
  assert.equal(capture.callbacks[2].resolution,13);assert.equal(nativeCalls,1);assert.equal(capture.calls.length,1);assert.equal(capture.counters.length,1);
 }
});
test('healthy accepted capture becomes invalid after a caught late allowed call without native invocation or counter row',async()=>{
 const owner=createFacet9Owner();let nativeCalls=0;
 const capture=await finish(owner,()=>owner.test('healthy',()=>17));assert.equal(capture.nativePassed,true);
 const before={calls:capture.calls.length,counters:capture.counters.length,callbacks:capture.callbacks.length};
 let reason;try{owner.call('checkBrep',()=>{nativeCalls++;return{};},[]);}catch(value){reason=value;}
 assert.equal(reason,capture.observationErrors.at(-1).tagged);assert.equal(capture.nativePassed,false);
 assert.equal(capture.calls.length,before.calls);assert.equal(capture.counters.length,before.counters);assert.equal(capture.callbacks.length,before.callbacks);assert.equal(nativeCalls,0);
});
test('healthy accepted capture becomes invalid after caught late registration without adding or invoking a callback',async()=>{
 const owner=createFacet9Owner();let lateInvocations=0;
 const capture=await finish(owner,()=>owner.test('healthy',()=>19));assert.equal(capture.nativePassed,true);
 const before={registered:capture.registered.length,callbacks:capture.callbacks.length,calls:capture.calls.length,counters:capture.counters.length};
 let reason;try{owner.test('late',()=>{lateInvocations++;});}catch(value){reason=value;}
 assert.equal(reason,capture.observationErrors.at(-1).tagged);assert.equal(capture.nativePassed,false);assert.equal(lateInvocations,0);
 assert.equal(capture.registered.length,before.registered);assert.equal(capture.callbacks.length,before.callbacks);assert.equal(capture.calls.length,before.calls);assert.equal(capture.counters.length,before.counters);
});
