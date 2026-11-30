// Root fake-only controls. No CAD, real projector, native helper or actual geometry is imported.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {deflateSync} from 'node:zlib';
import {createFaceThread8Owner,FACE_THREAD8_FUNCTIONS} from './face-thread8-owner.mjs';
import {FACE_THREAD8_OWNER,assertFaceThread8Source,rewriteFaceThread8Owner,settleFaceThread8MemoryOwner,runOriginalFaceThread8} from './face-thread8-source.mjs';
import {rewriteOwner} from './exact-rewrite.mjs';
import {faceThread8SceneItems,assertFaceThread8PublicImages} from './face-thread8-images.mjs';
export const registeredControlCount=28;
const repositoryRoot=resolve(process.cwd(),'../..'),ts=createRequire(join(repositoryRoot,'package.json'))('typescript');
const original=()=>readFileSync(join(repositoryRoot,'packages/barocss-cad/test',FACE_THREAD8_OWNER.name),'utf8');
const finish=(owner,initialize,count=1,extra={})=>settleFaceThread8MemoryOwner({owner,initialize,expectedRegistrations:count,sourceGuard:()=>({pure:true}),cleanup:()=>{},...extra});
class ActualError extends Error {constructor(code){super(code);this.code=code;}}
const proof=()=>({unit:'face-thread8',owner:FACE_THREAD8_OWNER.name,sha256:FACE_THREAD8_OWNER.sha256,wholeNonImportBodyUnchanged:true,directRegistrations:9,queuedRegistrations:9,imports:[],actualCadPartError:ActualError});
async function fakeCapture(){const owner=createFaceThread8Owner(),brep={faces:[{}]},output={id:'actual',brep},part={outputs:[output,output]};const capture=await finish(owner,()=>owner.test('fake',()=>{owner.call('evaluateCadPart',()=>part,[]);owner.call('reevaluate',()=>part,[part,{}]);owner.call('loadCadPart',()=>({outputs:[]}),['fake recipe']);}));capture.sourceProof=proof();return{owner,capture,part,brep,output};}
const frame={right:[1,0,0],up:[0,1,0],toward:[0,0,1],edges:[],min:[0,0],max:[1,1]};
function fakeScene(){
 const projections=[],renders=[],cache=new Map();
 const doc=(items,four)=>({views:(four?['front','top','right','iso']:['camera']).map(id=>({id,projection:frame})),diagnostics:[],complete:true,partial:false,coverage:items.map(item=>({id:item.id,kind:item.kind,status:item.kind==='empty'?'empty':'projected',...(item.kind==='empty'?{reason:item.reason}:{}),views:[],diagnostics:[]}))});
 return{projections,renders,projectGeometry(items,options){projections.push({items,options});return doc(items,false);},projectGeometryFourViews(items,options){projections.push({items,options});return doc(items,true);},renderSvg(document,options){renders.push({document,options,format:'svg'});return '<svg width="'+options.width+'" height="'+options.height+'" viewBox="0 0 '+options.width+' '+options.height+'">'+(document.coverage.every(r=>r.status==='empty')?'':'<path/>')+'</svg>';},async renderPng(document,options){
  renders.push({document,options,format:'png'});await Promise.resolve();const white=document.coverage.every(r=>r.status==='empty'),key=JSON.stringify([options.width,options.height,white]);
  if(!cache.has(key)){const w=options.width,h=options.height,raw=Buffer.alloc(h*(w*3+1),255);for(let y=0;y<h;y++)raw[y*(w*3+1)]=0;if(!white)raw[1]=0;const head=Buffer.alloc(13);head.writeUInt32BE(w,0);head.writeUInt32BE(h,4);head[8]=8;head[9]=2;const chunk=(name,data)=>{const row=Buffer.alloc(data.length+12);row.writeUInt32BE(data.length);row.write(name,4);data.copy(row,8);return row;};cache.set(key,Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]));}return cache.get(key);
 }};
}
test('whole original nine callbacks and four import spans reconstruct every original byte',()=>{
 const source=original(),result=rewriteFaceThread8Owner(source,ts);assert.equal(result.inverseWholeSource,source);assert.equal(result.registrations,9);assert.equal(result.changes.length,4);
 let inverse=result.body;for(const row of [...result.changes].reverse()){assert.equal(inverse.slice(row.transformedStart,row.transformedEnd),row.replacement);inverse=inverse.slice(0,row.transformedStart)+row.original+inverse.slice(row.transformedEnd);}assert.equal(inverse,source);
});
test('changed original ISO quadrature, clearance, signed rise, tolerance or whole-length criterion fails source pin',()=>{
 const source=original();for(const [from,to]of [['N = 100000','N = 100'],['clearance: 0','clearance: 0.01'],['r > 0.95 && r < 1.05','r > 0 && r < 2'],['1e-7 * Math.max','1e-3 * Math.max'],['A * 30','A * 20'],['reopened.document, snap.document','reopened.document, reopened.document']]){const changed=source.replace(from,to);assert.notEqual(changed,source);assert.throws(()=>assertFaceThread8Source(changed));assert.throws(()=>rewriteFaceThread8Owner(changed,ts));}
});
test('whole module initializes all nine names and late rise helper before any native work; class stays direct',async()=>{
 const owner=createFaceThread8Owner(),rewritten=rewriteFaceThread8Owner(original(),ts),module=await import('data:text/javascript,'+encodeURIComponent(rewritten.generated));let calls=0;
 const nativeAPI={...Object.fromEntries(FACE_THREAD8_FUNCTIONS.map(name=>[name,()=>{calls++;assert.fail('No native call during initialization.');}])),CadPartError:ActualError};
 const internalAPI={tessellateBrepWithEdgeParameters:()=>{calls++;assert.fail('No native call during initialization.');}};
 await module.initializeOriginal({owner,assertAPI:assert,nativeAPI,internalAPI});assert.equal(calls,0);assert.equal(owner.capture.registered.length,9);
 for(const [i,pattern]of [/ISO basic profile/,/flat free end/,/stepped shaft/,/tapped hole/,/narrow blind-hole/,/any axis/,/left hand/,/upstream edit/,/refused with/].entries())assert.match(owner.capture.registered[i].name,pattern);
 assert.match(rewritten.body,/function risePerTurn/);assert.match(rewritten.body,/const CadPartError=nativeAPI.CadPartError/);assert.doesNotMatch(rewritten.body,/owner.call\("CadPartError"/);
});
test('shared rewrite keeps generated registrations and late helpers initialized before callbacks',async()=>{
 const source="import test from 'node:test';import {evaluateCadPart} from '../dist/index.js';for(const n of [1,2])test('loop'+n,()=>{evaluateCadPart(n);return late(n);});test('last',()=>late(3));const late=n=>n*2;";
 const result=rewriteOwner(source,ts),module=await import('data:text/javascript,'+encodeURIComponent(result.generated)),owner=createFaceThread8Owner();const capture=await finish(owner,()=>module.initializeOriginal({owner,assertAPI:assert,nativeAPI:{evaluateCadPart:()=>({outputs:[]})},internalAPI:{}}),3);assert.equal(result.registrations,1);assert.equal(capture.nativePassed,true);assert.deepEqual(capture.callbacks.map(row=>row.resolution),[2,4,6]);
});
test('each actual argument/result forwards once with undefined receiver and original snapshot identity',async()=>{
 const owner=createFaceThread8Owner(),output={brep:{}},part={outputs:[output]},next={outputs:[output]},doc={},change={parameters:{top:20}};let calls=0;
 const capture=await finish(owner,()=>owner.test('refs',()=>{assert.equal(owner.call('evaluateCadPart',function(value){calls++;assert.equal(this,undefined);assert.equal(value,doc);return part;},[doc]),part);assert.equal(owner.call('reevaluate',function(value,edit){calls++;assert.equal(this,undefined);assert.equal(value,part);assert.equal(edit,change);return next;},[part,change]),next);}));assert.equal(capture.nativePassed,true);assert.equal(calls,2);assert.equal(capture.calls[1].args[0],part);assert.equal(capture.calls[1].args[1],change);
});
test('all ordered outputs and repeated references survive independent equal-result model groups',async()=>{
 const {capture,part,output}=await fakeCapture();assert.equal(capture.producerGroups.length,3);assert.equal(capture.outputs.length,4);for(const group of capture.producerGroups.slice(0,2)){assert.equal(group.result,part);assert.equal(group.outputs,part.outputs);assert.equal(group.occurrences[0].output,output);assert.equal(group.occurrences[1].output,output);assert.equal(faceThread8SceneItems(group).length,2);}
});
test('reports/selectors/text exchange keep explicit roles and a selector falsey throw is unchanged',async()=>{
 const owner=createFaceThread8Owner(),argument={},report={valid:true},mass={volume:7};const capture=await finish(owner,()=>owner.test('roles',()=>{
  assert.equal(owner.call('checkOutput',()=>report,[argument]),report);assert.equal(owner.call('massPropertiesOf',()=>mass,[argument]),mass);assert.equal(owner.call('saveCadPart',()=> 'actual text',[argument]),'actual text');assert.equal(owner.call('outputOf',()=>argument,[{},'id']),argument);try{owner.call('outputOf',()=>{throw 0;},[]);}catch(reason){assert.equal(reason,0);}
 }));assert.equal(capture.nativePassed,true);assert.equal(capture.reportRows.length,2);assert.equal(capture.reportRows[1].value,mass);assert.equal(capture.exchangeRows.length,1);assert.equal(capture.producerGroups.length,0);assert.equal(capture.calls.length,3);assert.equal(capture.selectorThrows[0].reason,0);assert.equal(capture.selectorValuesRetained,false);assert.equal(capture.counters.find(row=>row.api==='outputOf').invoked,2);
});
test('expected actual class refusal is not wrapped and later accepted model remains a real group',async()=>{
 const reason=new ActualError('CAPABILITY'),owner=createFaceThread8Owner();const capture=await finish(owner,()=>owner.test('refusal',()=>{assert.throws(()=>owner.call('evaluateCadPart',()=>{throw reason;},[]),error=>error===reason&&error instanceof ActualError);owner.call('evaluateCadPart',()=>({outputs:[]}),[]);}));assert.equal(capture.nativePassed,true);assert.equal(capture.producerAttempts.length,2);assert.equal(capture.producerGroups.length,1);assert.equal(capture.calls[0].reason,reason);assert.equal(capture.producerAttempts[0].group,undefined);
});
test('save text reaches synchronous real observer before original load/caller checks',async()=>{
 const owner=createFaceThread8Owner({onEvent(phase,row){if(phase==='native-returned'&&row.name==='saveCadPart')seen.push(row.value);}}),seen=[],part={outputs:[]},text='exact original recipe';
 const capture=await finish(owner,()=>owner.test('exchange',()=>{owner.call('saveCadPart',()=>text,[part]);owner.call('loadCadPart',value=>{assert.equal(value,text);assert.deepEqual(seen,[text]);return part;},[text]);}));assert.equal(capture.nativePassed,true);assert.equal(capture.exchangeRows[0].value,text);assert.equal(capture.calls[1].args[0],text);
});
test('missing/accessor/sparse outputs retain partial rows without getter or descriptor retry',async()=>{
 let reads=0,descriptors=0;const accessor=new Proxy(Object.defineProperty({},'outputs',{get(){reads++;return [];}}),{getOwnPropertyDescriptor(target,key){if(key==='outputs')descriptors++;return Reflect.getOwnPropertyDescriptor(target,key);}});
 for(const part of [{},accessor,{outputs:[,]}]){const owner=createFaceThread8Owner(),capture=await finish(owner,()=>{owner.test('bad',()=>owner.call('evaluateCadPart',()=>part,[]));owner.test('later',()=>7);},2);assert.equal(capture.nativePassed,false);assert.equal(capture.producerGroups[0].result,part);assert.equal(capture.producerGroups[0].complete,false);assert.equal(capture.callbacks[1].resolution,7);}assert.equal(reads,0);assert.equal(descriptors,1);
});
test('only a complete genuine zero-output snapshot has an explicit empty Scene',async()=>{
 const {capture}=await fakeCapture(),group=capture.producerGroups[2],items=faceThread8SceneItems(group);assert.equal(items.length,1);assert.equal(items[0].kind,'empty');assert.ok(items[0].reason.length>0);assert.throws(()=>faceThread8SceneItems({...group,complete:false}));assert.throws(()=>faceThread8SceneItems({...group,kind:'mesh'}));
});
test('all falsey native reasons stay primary despite equal secondary observer failure',async()=>{
 for(const reason of [undefined,null,false,0,'']){const owner=createFaceThread8Owner({onEvent:phase=>{if(phase==='native-threw')throw reason;}}),capture=await finish(owner,()=>{owner.test('native',()=>owner.call('checkOutput',()=>{throw reason;},[]));owner.test('later',()=>9);},2);assert.equal(capture.callbacks[0].reason,reason);assert.equal(capture.callbacks[0].originalFailed,true);assert.equal(capture.calls[0].reason,reason);assert.equal(capture.callbacks[1].resolution,9);assert.equal(capture.nativePassed,false);}
});
test('own preflight tags differ from native falsey reasons and native is not called for unknown API',async()=>{
 let invoked=0;const owner=createFaceThread8Owner(),capture=await finish(owner,()=>{owner.test('tag',()=>owner.call('not-original',()=>{invoked++;},[]));owner.test('native',()=>owner.call('checkOutput',()=>{throw 0;},[]));owner.test('later',()=>9);},3);assert.equal(invoked,0);assert.equal(capture.callbacks[0].originalFailed,false);assert.equal(capture.callbacks[0].reason,capture.observationErrors[0].tagged);assert.equal(capture.callbacks[1].originalFailed,true);assert.equal(capture.callbacks[1].reason,0);assert.equal(capture.calls.length,1);assert.equal(capture.callbacks[2].resolution,9);
 const collision=createFaceThread8Owner({onEvent(phase,row){if(phase==='native-returned'&&row.name==='massPropertiesOf')throw 0;}});
 const collided=await finish(collision,()=>collision.test('caught observer then same primitive native',()=>{try{collision.call('massPropertiesOf',()=>({volume:1}),[]);}catch{}collision.call('checkOutput',()=>{throw 0;},[]);}));
 assert.equal(collided.observationErrors[0].reason,0);assert.equal(collided.callbacks[0].reason,0);assert.equal(collided.callbacks[0].originalFailed,true);
});
test('caught unknown/outside/pre-invoked calls invalidate acceptance without native rows/counters',async()=>{
 for(const mode of ['unknown','outside','pre-invoked']){let owner,invoked=0;const attempt=()=>{try{owner.call(mode==='unknown'?'unknown':'checkOutput',()=>{invoked++;},[]);}catch{}};owner=createFaceThread8Owner({onEvent:phase=>{if(mode==='pre-invoked'&&phase==='callback-before')attempt();}});const capture=await finish(owner,()=>{if(mode==='outside')attempt();owner.test('caught',()=>{if(mode==='unknown')attempt();return 7;});});assert.equal(capture.nativePassed,false);assert.equal(invoked,0);assert.equal(capture.calls.length,0);assert.equal(capture.counters.length,0);assert.equal(capture.callbacks[0].resolution,7);}
});
test('healthy acceptance revokes on late native call with no added native or success row',async()=>{
 const owner=createFaceThread8Owner(),capture=await finish(owner,()=>owner.test('healthy',()=>7));assert.equal(capture.nativePassed,true);const before=[capture.calls.length,capture.counters.length,capture.registered.length];let invoked=0;assert.throws(()=>owner.call('checkOutput',()=>{invoked++;},[]));assert.equal(invoked,0);assert.equal(capture.nativePassed,false);assert.deepEqual([capture.calls.length,capture.counters.length,capture.registered.length],before);
});
test('independently healthy acceptance revokes on late registration without callback growth',async()=>{
 const owner=createFaceThread8Owner(),capture=await finish(owner,()=>owner.test('healthy',()=>7));assert.equal(capture.nativePassed,true);const before=capture.registered.length;assert.throws(()=>owner.test('late',()=>assert.fail()));assert.equal(capture.nativePassed,false);assert.equal(capture.registered.length,before);assert.equal(capture.callbacks.length,1);
});
test('healthy duplicate run refuses without callback replay and revokes accepted state',async()=>{
 let invoked=0;const owner=createFaceThread8Owner(),capture=await finish(owner,()=>owner.test('healthy',()=>++invoked));assert.equal(capture.nativePassed,true);await assert.rejects(owner.runCallbacks(1));assert.equal(invoked,1);assert.equal(capture.nativePassed,false);assert.equal(capture.callbacks.length,1);
});
test('caught invalid registration or function binding is a tagged failure not a native error',async()=>{
 const owner=createFaceThread8Owner(),capture=await finish(owner,()=>{try{owner.test(null,()=>7);}catch{}owner.test('caught',()=>{try{owner.call('checkOutput',null,[]);}catch{}});});assert.equal(capture.nativePassed,false);assert.equal(capture.calls.length,0);assert.equal(capture.counters.length,0);assert.deepEqual(capture.observationErrors.map(row=>row.phase),['invalid-registration','native-function-binding']);
});
test('rejected Promise results are retained and handled even before snapshot observation finishes',async()=>{
 const unhandled=[],listener=reason=>unhandled.push(reason);process.on('unhandledRejection',listener);
 try{for(const name of FACE_THREAD8_FUNCTIONS){const value=Promise.reject(0),owner=createFaceThread8Owner();let invoked=0;const capture=await finish(owner,()=>owner.test('promise',()=>{try{owner.call(name,()=>{invoked++;return value;},[]);}catch{}}));assert.equal(invoked,1);assert.equal(capture.nativePassed,false);if(name!=='outputOf')assert.equal(capture.calls[0].value,value);}await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(unhandled,[]);}finally{process.removeListener('unhandledRejection',listener);}
});
test('caught save sink or async observer failure stays distinct from successful original callback',async()=>{
 for(const hook of [()=>{throw false;},()=>Promise.reject(0)]){const owner=createFaceThread8Owner({onEvent:phase=>{if(phase==='native-returned')return hook();}}),capture=await finish(owner,()=>owner.test('caught',()=>{try{owner.call('saveCadPart',()=> 'actual',[]);}catch{}}));assert.equal(capture.callbacks[0].rejected,false);assert.equal(capture.calls[0].value,'actual');assert.equal(capture.nativePassed,false);assert.ok(capture.observationErrors.length>0);}await new Promise(resolve=>setImmediate(resolve));
});
test('source and cleanup failures preserve original falsey reason and settle later callbacks',async()=>{
 let guards=0;const owner=createFaceThread8Owner(),capture=await finish(owner,()=>{owner.test('native',()=>owner.call('checkOutput',()=>{throw 0;},[]));owner.test('later',()=>7);},2,{sourceGuard(){if(++guards===2)throw false;return {first:true};},cleanup(){throw null;}});assert.equal(capture.callbacks[0].reason,0);assert.equal(capture.callbacks[0].originalFailed,true);assert.equal(capture.callbacks[1].resolution,7);assert.equal(capture.cleanupReason,null);assert.equal(capture.sourceAfterExact,false);assert.equal(capture.nativePassed,false);
});
test('bad original source is retained as uninvoked and cannot enter any public projection',async()=>{
 const root=mkdtempSync(join(tmpdir(),'face-thread8-source-control-'));try{mkdirSync(join(root,'packages/barocss-cad/test'),{recursive:true});writeFileSync(join(root,'packages/barocss-cad/test/face-thread.test.mjs'),'changed original');let calls=0;const nativeAPI=Object.fromEntries([...FACE_THREAD8_FUNCTIONS,'CadPartError'].map(name=>[name,()=>{calls++;assert.fail();}]));const capture=await runOriginalFaceThread8({repositoryRoot:root,nativeAPI});assert.equal(capture.nativePassed,false);assert.equal(capture.notInvoked.length,9);assert.equal(calls,0);const api=fakeScene();await assert.rejects(assertFaceThread8PublicImages(capture,api));assert.equal(api.projections.length,0);}finally{rmSync(root,{recursive:true,force:true});}
});
test('returned raw docs and every SVG/PNG reach sinks before deliberate format failure',async()=>{
 const {capture}=await fakeCapture(),api=fakeScene(),raw=[],assets=[];api.renderSvg=()=>'<bad/>';const result=await assertFaceThread8PublicImages(capture,api,{document:(...args)=>raw.push(args),asset:(...args)=>assets.push(args)}),G=capture.producerGroups.length;assert.equal(raw.length,2*G);assert.equal(assets.length,6*G);assert.equal(result.cases.length,G);assert.ok(result.errors.length>0);assert.equal(result.cases[0].renders[0].value,'<bad/>');assert.equal(capture.nativePassed,true);
});
test('partial Scene docs and falsey sink failures remain available while later groups continue',async()=>{
 const {capture}=await fakeCapture(),api=fakeScene(),partial={complete:false,partial:true},seen=[];api.projectGeometry=()=>{throw Object.assign(Error('partial'),{document:partial});};const result=await assertFaceThread8PublicImages(capture,api,{document:(g,id,doc)=>{seen.push(doc);if(id==='single')throw 0;},asset:()=>{throw false;}});assert.equal(result.cases.length,capture.producerGroups.length);assert.equal(seen.filter(doc=>doc===partial).length,capture.producerGroups.length);assert.ok(result.errors.some(row=>row.reason===0));assert.ok(result.errors.some(row=>row.reason===false));assert.equal(result.cases[0].documents[0].document,partial);
});
test('healthy dynamic G uses all2Gdocs6Gassets with fixed camera/q12/blue/hiddenOFF and no quality promotion',async()=>{
 const {capture}=await fakeCapture(),api=fakeScene(),raw=[],assets=[],result=await assertFaceThread8PublicImages(capture,api,{document:(...args)=>raw.push(args),asset:(...args)=>assets.push(args)}),G=capture.producerGroups.length;assert.deepEqual(result.errors,[]);assert.equal(raw.length,2*G);assert.equal(assets.length,6*G);assert.equal(result.renderValidated,6*G);assert.equal(result.emptyGroups,1);for(const row of api.projections){assert.equal(row.options.strict,true);assert.equal(row.options.segmentsPerQuarter,12);if(row.options.camera)assert.deepEqual(row.options.camera,{position:[340,-420,300],target:[65,0,65],up:[0,0,1]});else assert.equal(Object.hasOwn(row.options,'camera'),false);}assert.ok(api.renders.every(row=>row.options.hiddenLines===false));assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.sparseCIImplemented,false);
});

test('evaluateSurface original point reports preserve every actual surface/u/v/result reference without Scene production',async()=>{
 const owner=createFaceThread8Owner(),surface={},point=[1,2,3],seen=[];let calls=0;
 const evaluate=function(value,u,v){calls++;assert.equal(this,undefined);assert.equal(value,surface);seen.push([u,v]);return point;};
 const capture=await finish(owner,()=>owner.test('original two samples',()=>{assert.equal(owner.call('evaluateSurface',evaluate,[surface,0.4,0.5]),point);assert.equal(owner.call('evaluateSurface',evaluate,[surface,0.45,0.5]),point);}));
 assert.equal(capture.nativePassed,true);assert.equal(calls,2);assert.deepEqual(seen,[[0.4,0.5],[0.45,0.5]]);assert.equal(capture.producerGroups.length,0);assert.equal(capture.snapshots.length,0);assert.equal(capture.reportRows.length,2);
 for(const row of capture.reportRows){assert.equal(row.args[0],surface);assert.equal(row.value,point);assert.equal(row,capture.calls[row.ordinal]);}
});
test('caught point-report observer failure blocks acceptance without changing returned Point identity or skipping later callbacks',async()=>{
 const point=[0,1,2],owner=createFaceThread8Owner({onEvent(phase,row){if(phase==='native-returned'&&row.name==='evaluateSurface')throw false;}});
 const capture=await finish(owner,()=>{owner.test('caught original point observer',()=>{try{owner.call('evaluateSurface',()=>point,[{},0.4,0.5]);}catch{}});owner.test('later original callback',()=>9);},2);
 assert.equal(capture.callbacks[0].rejected,false);assert.equal(capture.callbacks[1].resolution,9);assert.equal(capture.reportRows[0].value,point);assert.equal(capture.observationErrors[0].reason,false);assert.equal(capture.nativePassed,false);assert.equal(capture.producerGroups.length,0);
});
test('wrong unit or original owner SHA blocks projection before any Scene call',async()=>{
 for(const patch of [{unit:'full-round5'},{sha256:'wrong-owner'}]){const {capture}=await fakeCapture();capture.sourceProof={...capture.sourceProof,...patch};const api=fakeScene();await assert.rejects(assertFaceThread8PublicImages(capture,api));assert.equal(api.projections.length,0);assert.equal(capture.nativePassed,true);}
});
