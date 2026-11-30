// Root fake-only controls. No CAD, real projector, native helper or actual geometry is imported.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {deflateSync} from 'node:zlib';
import {createDrive8Owner,DRIVE8_FUNCTIONS} from './drive8-owner.mjs';
import {DRIVE8_OWNER,assertDrive8Source,rewriteDrive8Owner,settleDrive8MemoryOwner,runOriginalDrive8} from './drive8-source.mjs';
import {rewriteOwner} from './exact-rewrite.mjs';
import {drive8SceneItems,assertDrive8PublicImages} from './drive8-images.mjs';
export const registeredControlCount=34;
const repositoryRoot=resolve(process.cwd(),'../..'),ts=createRequire(join(repositoryRoot,'package.json'))('typescript');
const original=()=>readFileSync(join(repositoryRoot,'packages/barocss-cad/test',DRIVE8_OWNER.name),'utf8');
const finish=(owner,initialize,count=1,extra={})=>settleDrive8MemoryOwner({owner,initialize,expectedRegistrations:count,sourceGuard:()=>({pure:true}),cleanup:()=>{},...extra});
class ActualError extends Error {constructor(code){super(code);this.code=code;}}
const proof=()=>({unit:'drive8',owner:DRIVE8_OWNER.name,sha256:DRIVE8_OWNER.sha256,wholeNonImportBodyUnchanged:true,directRegistrations:8,queuedRegistrations:8,imports:[],actualIsDriveError:()=>false});
async function fakeCapture(){const owner=createDrive8Owner(),brep={faces:[{}]},output={id:'actual',brep},part={outputs:[output,output]};const capture=await finish(owner,()=>owner.test('fake',()=>{owner.call('evaluateCadPart',()=>part,[]);owner.call('evaluateCadPart',()=>part,[{}]);owner.call('evaluateCadPart',()=>({outputs:[]}),[{}]);}));capture.sourceProof=proof();return{owner,capture,part,brep,output};}
const frame={right:[1,0,0],up:[0,1,0],toward:[0,0,1],edges:[],min:[0,0],max:[1,1]};
function fakeScene(){
 const projections=[],renders=[],cache=new Map();
 const doc=(items,four)=>({views:(four?['front','top','right','iso']:['camera']).map(id=>({id,projection:frame})),diagnostics:[],complete:true,partial:false,coverage:items.map(item=>({id:item.id,kind:item.kind,status:item.kind==='empty'?'empty':'projected',...(item.kind==='empty'?{reason:item.reason}:{}),views:[],diagnostics:[]}))});
 return{projections,renders,projectGeometry(items,options){projections.push({items,options});return doc(items,false);},projectGeometryFourViews(items,options){projections.push({items,options});return doc(items,true);},renderSvg(document,options){renders.push({document,options,format:'svg'});return '<svg width="'+options.width+'" height="'+options.height+'" viewBox="0 0 '+options.width+' '+options.height+'">'+(document.coverage.every(r=>r.status==='empty')?'':'<path/>')+'</svg>';},async renderPng(document,options){
  renders.push({document,options,format:'png'});await Promise.resolve();const white=document.coverage.every(r=>r.status==='empty'),key=JSON.stringify([options.width,options.height,white]);
  if(!cache.has(key)){const w=options.width,h=options.height,raw=Buffer.alloc(h*(w*3+1),255);for(let y=0;y<h;y++)raw[y*(w*3+1)]=0;if(!white)raw[1]=0;const head=Buffer.alloc(13);head.writeUInt32BE(w,0);head.writeUInt32BE(h,4);head[8]=8;head[9]=2;const chunk=(name,data)=>{const row=Buffer.alloc(data.length+12);row.writeUInt32BE(data.length);row.write(name,4);data.copy(row,8);return row;};cache.set(key,Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]));}return cache.get(key);
 }};
}
test('whole original eight callbacks and three import spans reconstruct every original byte',()=>{
 const source=original(),result=rewriteDrive8Owner(source,ts);assert.equal(result.inverseWholeSource,source);assert.equal(result.registrations,8);assert.equal(result.changes.length,3);
 let inverse=result.body;for(const row of [...result.changes].reverse()){assert.equal(inverse.slice(row.transformedStart,row.transformedEnd),row.replacement);inverse=inverse.slice(0,row.transformedStart)+row.original+inverse.slice(row.transformedEnd);}assert.equal(inverse,source);
});
test('shared rewrite keeps generated registrations and late helpers initialized before callbacks',async()=>{
 const source="import test from 'node:test';import {evaluateCadPart} from '../dist/index.js';for(const n of [1,2])test('loop'+n,()=>{evaluateCadPart(n);return late(n);});test('last',()=>late(3));const late=n=>n*2;";
 const result=rewriteOwner(source,ts),module=await import('data:text/javascript,'+encodeURIComponent(result.generated)),owner=createDrive8Owner();const capture=await finish(owner,()=>module.initializeOriginal({owner,assertAPI:assert,nativeAPI:{evaluateCadPart:()=>({outputs:[]})},internalAPI:{}}),3);assert.equal(result.registrations,1);assert.equal(capture.nativePassed,true);assert.deepEqual(capture.callbacks.map(row=>row.resolution),[2,4,6]);
});
test('all ordered outputs and repeated references survive independent equal-result model groups',async()=>{
 const {capture,part,output}=await fakeCapture();assert.equal(capture.producerGroups.length,3);assert.equal(capture.outputs.length,4);for(const group of capture.producerGroups.slice(0,2)){assert.equal(group.result,part);assert.equal(group.outputs,part.outputs);assert.equal(group.occurrences[0].output,output);assert.equal(group.occurrences[1].output,output);assert.equal(drive8SceneItems(group).length,2);}
});
test('missing/accessor/sparse outputs retain partial rows without getter or descriptor retry',async()=>{
 let reads=0,descriptors=0;const accessor=new Proxy(Object.defineProperty({},'outputs',{get(){reads++;return [];}}),{getOwnPropertyDescriptor(target,key){if(key==='outputs')descriptors++;return Reflect.getOwnPropertyDescriptor(target,key);}});
 for(const part of [{},accessor,{outputs:[,]}]){const owner=createDrive8Owner(),capture=await finish(owner,()=>{owner.test('bad',()=>owner.call('evaluateCadPart',()=>part,[]));owner.test('later',()=>7);},2);assert.equal(capture.nativePassed,false);assert.equal(capture.producerGroups[0].result,part);assert.equal(capture.producerGroups[0].complete,false);assert.equal(capture.callbacks[1].resolution,7);}assert.equal(reads,0);assert.equal(descriptors,1);
});
test('only a complete genuine zero-output snapshot has an explicit empty Scene',async()=>{
 const {capture}=await fakeCapture(),group=capture.producerGroups[2],items=drive8SceneItems(group);assert.equal(items.length,1);assert.equal(items[0].kind,'empty');assert.ok(items[0].reason.length>0);assert.throws(()=>drive8SceneItems({...group,complete:false}));assert.throws(()=>drive8SceneItems({...group,kind:'mesh'}));
});
test('all falsey native reasons stay primary despite equal secondary observer failure',async()=>{
 for(const reason of [undefined,null,false,0,'']){const owner=createDrive8Owner({onEvent:phase=>{if(phase==='native-threw')throw reason;}}),capture=await finish(owner,()=>{owner.test('native',()=>owner.call('checkBrep',()=>{throw reason;},[]));owner.test('later',()=>9);},2);assert.equal(capture.callbacks[0].reason,reason);assert.equal(capture.callbacks[0].originalFailed,true);assert.equal(capture.calls[0].reason,reason);assert.equal(capture.callbacks[1].resolution,9);assert.equal(capture.nativePassed,false);}
});
test('own preflight tags differ from native falsey reasons and native is not called for unknown API',async()=>{
 let invoked=0;const owner=createDrive8Owner(),capture=await finish(owner,()=>{owner.test('tag',()=>owner.call('not-original',()=>{invoked++;},[]));owner.test('native',()=>owner.call('checkBrep',()=>{throw 0;},[]));owner.test('later',()=>9);},3);assert.equal(invoked,0);assert.equal(capture.callbacks[0].originalFailed,false);assert.equal(capture.callbacks[0].reason,capture.observationErrors[0].tagged);assert.equal(capture.callbacks[1].originalFailed,true);assert.equal(capture.callbacks[1].reason,0);assert.equal(capture.calls.length,1);assert.equal(capture.callbacks[2].resolution,9);
 const collision=createDrive8Owner({onEvent(phase,row){if(phase==='native-returned'&&row.name==='brepMassProperties')throw 0;}});
 const collided=await finish(collision,()=>collision.test('caught observer then same primitive native',()=>{try{collision.call('brepMassProperties',()=>({volume:1}),[]);}catch{}collision.call('checkBrep',()=>{throw 0;},[]);}));
 assert.equal(collided.observationErrors[0].reason,0);assert.equal(collided.callbacks[0].reason,0);assert.equal(collided.callbacks[0].originalFailed,true);
});
test('caught unknown/outside/pre-invoked calls invalidate acceptance without native rows/counters',async()=>{
 for(const mode of ['unknown','outside','pre-invoked']){let owner,invoked=0;const attempt=()=>{try{owner.call(mode==='unknown'?'unknown':'checkBrep',()=>{invoked++;},[]);}catch{}};owner=createDrive8Owner({onEvent:phase=>{if(mode==='pre-invoked'&&phase==='callback-before')attempt();}});const capture=await finish(owner,()=>{if(mode==='outside')attempt();owner.test('caught',()=>{if(mode==='unknown')attempt();return 7;});});assert.equal(capture.nativePassed,false);assert.equal(invoked,0);assert.equal(capture.calls.length,0);assert.equal(capture.counters.length,0);assert.equal(capture.callbacks[0].resolution,7);}
});
test('healthy acceptance revokes on late native call with no added native or success row',async()=>{
 const owner=createDrive8Owner(),capture=await finish(owner,()=>owner.test('healthy',()=>7));assert.equal(capture.nativePassed,true);const before=[capture.calls.length,capture.counters.length,capture.registered.length];let invoked=0;assert.throws(()=>owner.call('checkBrep',()=>{invoked++;},[]));assert.equal(invoked,0);assert.equal(capture.nativePassed,false);assert.deepEqual([capture.calls.length,capture.counters.length,capture.registered.length],before);
});
test('independently healthy acceptance revokes on late registration without callback growth',async()=>{
 const owner=createDrive8Owner(),capture=await finish(owner,()=>owner.test('healthy',()=>7));assert.equal(capture.nativePassed,true);const before=capture.registered.length;assert.throws(()=>owner.test('late',()=>assert.fail()));assert.equal(capture.nativePassed,false);assert.equal(capture.registered.length,before);assert.equal(capture.callbacks.length,1);
});
test('healthy duplicate run refuses without callback replay and revokes accepted state',async()=>{
 let invoked=0;const owner=createDrive8Owner(),capture=await finish(owner,()=>owner.test('healthy',()=>++invoked));assert.equal(capture.nativePassed,true);await assert.rejects(owner.runCallbacks(1));assert.equal(invoked,1);assert.equal(capture.nativePassed,false);assert.equal(capture.callbacks.length,1);
});
test('caught invalid registration or function binding is a tagged failure not a native error',async()=>{
 const owner=createDrive8Owner(),capture=await finish(owner,()=>{try{owner.test(null,()=>7);}catch{}owner.test('caught',()=>{try{owner.call('checkBrep',null,[]);}catch{}});});assert.equal(capture.nativePassed,false);assert.equal(capture.calls.length,0);assert.equal(capture.counters.length,0);assert.deepEqual(capture.observationErrors.map(row=>row.phase),['invalid-registration','native-function-binding']);
});
test('rejected Promise results are retained and handled even before snapshot observation finishes',async()=>{
 const unhandled=[],listener=reason=>unhandled.push(reason);process.on('unhandledRejection',listener);
 try{for(const name of DRIVE8_FUNCTIONS){const value=Promise.reject(0),owner=createDrive8Owner();let invoked=0;const capture=await finish(owner,()=>owner.test('promise',()=>{try{owner.call(name,()=>{invoked++;return value;},[]);}catch{}}));assert.equal(invoked,1);assert.equal(capture.nativePassed,false);if(name!=='outputOf')assert.equal(capture.calls[0].value,value);}await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(unhandled,[]);}finally{process.removeListener('unhandledRejection',listener);}
});
test('source and cleanup failures preserve original falsey reason and settle later callbacks',async()=>{
 let guards=0;const owner=createDrive8Owner(),capture=await finish(owner,()=>{owner.test('native',()=>owner.call('checkBrep',()=>{throw 0;},[]));owner.test('later',()=>7);},2,{sourceGuard(){if(++guards===2)throw false;return {first:true};},cleanup(){throw null;}});assert.equal(capture.callbacks[0].reason,0);assert.equal(capture.callbacks[0].originalFailed,true);assert.equal(capture.callbacks[1].resolution,7);assert.equal(capture.cleanupReason,null);assert.equal(capture.sourceAfterExact,false);assert.equal(capture.nativePassed,false);
});
test('bad original source is retained as uninvoked and cannot enter any public projection',async()=>{
 const root=mkdtempSync(join(tmpdir(),'drive8-source-control-'));try{mkdirSync(join(root,'packages/barocss-cad/test'),{recursive:true});writeFileSync(join(root,'packages/barocss-cad/test/r12c-drive.test.mjs'),'changed original');let calls=0;const nativeAPI=Object.fromEntries(DRIVE8_FUNCTIONS.map(name=>[name,()=>{calls++;assert.fail();}]));const capture=await runOriginalDrive8({repositoryRoot:root,nativeAPI});assert.equal(capture.nativePassed,false);assert.equal(capture.notInvoked.length,8);assert.equal(calls,0);const api=fakeScene();await assert.rejects(assertDrive8PublicImages(capture,api));assert.equal(api.projections.length,0);}finally{rmSync(root,{recursive:true,force:true});}
});
test('returned raw docs and every SVG/PNG reach sinks before deliberate format failure',async()=>{
 const {capture}=await fakeCapture(),api=fakeScene(),raw=[],assets=[];api.renderSvg=()=>'<bad/>';const result=await assertDrive8PublicImages(capture,api,{document:(...args)=>raw.push(args),asset:(...args)=>assets.push(args)}),G=capture.producerGroups.length;assert.equal(raw.length,2*G);assert.equal(assets.length,6*G);assert.equal(result.cases.length,G);assert.ok(result.errors.length>0);assert.equal(result.cases[0].renders[0].value,'<bad/>');assert.equal(capture.nativePassed,true);
});
test('partial Scene docs and falsey sink failures remain available while later groups continue',async()=>{
 const {capture}=await fakeCapture(),api=fakeScene(),partial={complete:false,partial:true},seen=[];api.projectGeometry=()=>{throw Object.assign(Error('partial'),{document:partial});};const result=await assertDrive8PublicImages(capture,api,{document:(g,id,doc)=>{seen.push(doc);if(id==='single')throw 0;},asset:()=>{throw false;}});assert.equal(result.cases.length,capture.producerGroups.length);assert.equal(seen.filter(doc=>doc===partial).length,capture.producerGroups.length);assert.ok(result.errors.some(row=>row.reason===0));assert.ok(result.errors.some(row=>row.reason===false));assert.equal(result.cases[0].documents[0].document,partial);assert.equal(result.cases[0].documents[0].projectorInvoked,true);assert.equal(result.cases[0].documents[0].outcome,'threw');
});
test('healthy dynamic G uses all2Gdocs6Gassets with fixed camera/q12/blue/hiddenOFF and no quality promotion',async()=>{
 const {capture}=await fakeCapture(),api=fakeScene(),raw=[],assets=[],result=await assertDrive8PublicImages(capture,api,{document:(...args)=>raw.push(args),asset:(...args)=>assets.push(args)}),G=capture.producerGroups.length;assert.deepEqual(result.errors,[]);assert.equal(raw.length,2*G);assert.equal(assets.length,6*G);assert.equal(result.renderValidated,6*G);assert.equal(result.emptyGroups,1);for(const row of api.projections){assert.equal(row.options.strict,true);assert.equal(row.options.segmentsPerQuarter,12);if(row.options.camera)assert.deepEqual(row.options.camera,{position:[340,-420,300],target:[65,0,65],up:[0,0,1]});else assert.equal(Object.hasOwn(row.options,'camera'),false);}assert.ok(api.renders.every(row=>row.options.hiddenLines===false));assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.sparseCIImplemented,false);
});

test('wrong unit or original owner SHA blocks projection before any Scene call',async()=>{
 for(const patch of [{unit:'full-round5'},{sha256:'wrong-owner'}]){const {capture}=await fakeCapture();capture.sourceProof={...capture.sourceProof,...patch};const api=fakeScene();await assert.rejects(assertDrive8PublicImages(capture,api));assert.equal(api.projections.length,0);assert.equal(capture.nativePassed,true);}
});

test('complete source criteria and original import aliases cannot change without a reviewed pin',()=>{
 const source=original();for(const [a,b]of [['3000','300'],['600','60'],['quadratureSegments: 16','quadratureSegments: 8'],["from '../dist/index.js'","from '../dist/other.js'"]]){const changed=source.replace(a,b);assert.notEqual(changed,source);assert.throws(()=>assertDrive8Source(changed));assert.throws(()=>rewriteDrive8Owner(changed,ts));}
});
test('whole module queues every original callback before native work and preserves original predicate binding',async()=>{
 const rewritten=rewriteDrive8Owner(original(),ts),owner=createDrive8Owner();let calls=0;const nativeAPI=Object.fromEntries(DRIVE8_FUNCTIONS.map(name=>[name,()=>{calls++;assert.fail();}]));const module=await import('data:text/javascript,'+encodeURIComponent(rewritten.generated));await module.initializeOriginal({owner,assertAPI:assert,nativeAPI,internalAPI:{}});assert.equal(calls,0);assert.equal(owner.capture.registered.length,8);assert.doesNotMatch(rewritten.body,/owner.call\("CadPartError"/);assert.match(rewritten.body,/owner.call\("isDriveError"/);
});
test('all sixteen functions forward identical args receiver and results exactly once with explicit roles',async()=>{
 const owner=createDrive8Owner(),arg={},brep={faces:[{}]},report={},wrapper={brep,report},part={outputs:[{brep}]},seen=[];
 const capture=await finish(owner,()=>owner.test('roles',()=>{for(const name of DRIVE8_FUNCTIONS){const result=['sprocket','pulley','beltBand','couplingEnvelope'].includes(name)?wrapper:name==='evaluateCadPart'?part:name==='isDriveError'?true:name==='outputOf'?part:null;const fn=function(value){assert.equal(this,undefined);assert.equal(value,arg);seen.push(name);return result;};assert.equal(owner.call(name,fn,[arg]),result);}}));assert.equal(capture.nativePassed,true);assert.deepEqual(seen,DRIVE8_FUNCTIONS);assert.equal(capture.calls.length,15);assert.equal(capture.reportRows.length,9);assert.equal(capture.predicateRows.length,1);assert.equal(capture.producerGroups.length,5);assert.equal(Object.hasOwn(capture,'exchangeRows'),false);
});
test('report-only caller use retains both wrapper and actual BRep for every direct builder',async()=>{
 const owner=createDrive8Owner(),brep={faces:[{}]},report={ok:true},wrapper={brep,report};const capture=await finish(owner,()=>owner.test('report consumer',()=>{for(const name of ['sprocket','pulley','beltBand','couplingEnvelope'])assert.equal(owner.call(name,()=>wrapper,[]).report,report);}));assert.equal(capture.nativePassed,true);assert.equal(capture.producerGroups.length,4);for(const g of capture.producerGroups){assert.equal(g.result,wrapper);assert.equal(g.brep,brep);assert.equal(g.report,report);assert.equal(drive8SceneItems(g)[0].brep,brep);}
});
test('direct missing inherited accessor or throwing descriptor never retries or calls getters',async()=>{
 let gets=0,reads=0,reportReads=0;const invalid=[{},Object.create({brep:{},report:{}}),Object.defineProperty({report:{}},'brep',{get(){gets++;return {};}}),new Proxy({},{getOwnPropertyDescriptor(){reads++;throw 0;}}),{brep:{}},Object.assign(Object.create({report:{}}),{brep:{}}),Object.defineProperty({brep:{}},'report',{get(){gets++;return {};}}),new Proxy({brep:{}},{getOwnPropertyDescriptor(target,key){if(key==='report'){reportReads++;throw false;}return Reflect.getOwnPropertyDescriptor(target,key);}})];for(const value of invalid){const owner=createDrive8Owner(),capture=await finish(owner,()=>{owner.test('partial',()=>{try{owner.call('pulley',()=>value,[]);}catch{}});owner.test('later',()=>7);},2);assert.equal(capture.nativePassed,false);assert.equal(capture.producerGroups[0].result,value);assert.equal(capture.producerGroups[0].complete,false);assert.equal(capture.callbacks[1].resolution,7);assert.throws(()=>drive8SceneItems(capture.producerGroups[0]));}assert.equal(gets,0);assert.equal(reads,1);assert.equal(reportReads,1);
});
test('same-shape cloned wrapper or BRep cannot replace actual native identity while repeats remain',async()=>{
 const owner=createDrive8Owner(),brep={faces:[{}]},wrapper={brep,report:{}};const capture=await finish(owner,()=>owner.test('repeat',()=>{owner.call('pulley',()=>wrapper,[]);owner.call('pulley',()=>wrapper,[]);}));const a=capture.producerGroups[0],b=capture.producerGroups[1];assert.equal(a.result,b.result);assert.equal(drive8SceneItems(a)[0].brep,brep);assert.throws(()=>drive8SceneItems({...a,result:{...wrapper}}));assert.throws(()=>drive8SceneItems({...a,brep:{...brep}}));
});
test('bad-row strings null scalar domain and Point reports remain successful original values not geometry',async()=>{
 const owner=createDrive8Owner(),values=[null,1,'diagnostic',[],{min:0,max:1}],capture=await finish(owner,()=>owner.test('values',()=>{for(let i=0;i<11;i++)assert.equal(owner.call('driveRowProblem',()=>values[i%values.length],[]),values[i%values.length]);}));assert.equal(capture.nativePassed,true);assert.equal(capture.reportRows.length,11);assert.ok(capture.reportRows.every(r=>r.outcome==='returned'));assert.equal(capture.producerGroups.length,0);
});
test('variable face domains retain all inclusive original point samples without observer sampling',async()=>{
 for(const F of [0,1,3]){const owner=createDrive8Owner(),surfaces=Array.from({length:F},()=>({})),point=[1,2,3];let domain=0,samples=0;const capture=await finish(owner,()=>owner.test('source loop shape',()=>{for(const surface of surfaces){owner.call('surfaceDomain',value=>{domain++;assert.equal(value,surface);return[0,1];},[surface]);for(let i=0;i<=96;i++)assert.equal(owner.call('evaluateSurface',value=>{samples++;assert.equal(value,surface);return point;},[surface,i/96,0]),point);}}));assert.equal(capture.nativePassed,true);assert.equal(domain,F);assert.equal(samples,97*F);assert.equal(capture.reportRows.length,98*F);assert.equal(capture.producerGroups.length,0);}
});
test('before-hook failure retains not-invoked evidence and does not invoke native',async()=>{
 let calls=0;const owner=createDrive8Owner({onEvent(phase){if(phase==='native-before')throw false;}}),capture=await finish(owner,()=>owner.test('before',()=>{try{owner.call('pulley',()=>{calls++;return{brep:{},report:{}};},[]);}catch{}}));assert.equal(calls,0);assert.equal(capture.nativePassed,false);assert.equal(capture.calls[0].invoked,false);assert.equal(capture.counters[0].notInvoked,1);assert.equal(capture.producerGroups.length,0);
});
test('returned observer failure preserves direct group and native throw remains primary',async()=>{
 const value={brep:{faces:[{}]},report:{}},owner=createDrive8Owner({onEvent(phase){if(phase==='native-returned'||phase==='native-threw')throw 0;}}),capture=await finish(owner,()=>{owner.test('returned',()=>{try{owner.call('pulley',()=>value,[]);}catch{}});owner.test('native',()=>owner.call('openBeltLength',()=>{throw false;},[]));owner.test('later',()=>9);},3);assert.equal(capture.producerGroups[0].result,value);assert.equal(capture.calls[0].outcome,'returned');assert.equal(capture.callbacks[1].reason,false);assert.equal(capture.callbacks[1].originalFailed,true);assert.equal(capture.callbacks[2].resolution,9);assert.equal(capture.nativePassed,false);
});
test('selector falsey throws and expected builder refusals are unchanged and predicate is never called for classification',async()=>{
 let predicates=0;const reason={code:'SOURCE'},owner=createDrive8Owner(),capture=await finish(owner,()=>owner.test('expected',()=>{assert.throws(()=>owner.call('sprocket',()=>{throw reason;},[]),error=>error===reason);assert.equal(owner.call('isDriveError',value=>{predicates++;assert.equal(value,reason);return true;},[reason]),true);try{owner.call('outputOf',()=>{throw 0;},[]);}catch(error){assert.equal(error,0);}}));assert.equal(capture.nativePassed,true);assert.equal(predicates,1);assert.equal(capture.calls[0].reason,reason);assert.equal(capture.selectorThrows[0].reason,0);assert.equal(capture.calls.length,2);assert.equal(capture.producerGroups.length,0);
});
test('unsupported async observer remains a separate failure even when original callback catches it',async()=>{
 const owner=createDrive8Owner({onEvent(phase){if(phase==='native-returned')return Promise.reject(false);}}),value={brep:{faces:[{}]},report:{}},capture=await finish(owner,()=>owner.test('caught',()=>{try{owner.call('pulley',()=>value,[]);}catch{}}));await new Promise(resolve=>setImmediate(resolve));assert.equal(capture.nativePassed,false);assert.equal(capture.callbacks[0].rejected,false);assert.equal(capture.calls[0].value,value);assert.equal(capture.producerGroups[0].result,value);assert.ok(capture.observationErrors.length>0);
});
test('request failure blocks only dependent projection and keeps other requests and later groups',async()=>{
 const {capture}=await fakeCapture(),api=fakeScene(),requests=[],result=await assertDrive8PublicImages(capture,api,{request(group,id,items,options){requests.push({group,id,items,options});if(group===0&&id==='single')throw 0;}}),G=capture.producerGroups.length;assert.equal(requests.length,2*G);assert.equal(api.projections.length,2*G-1);assert.equal(result.cases.length,G);assert.ok(result.errors.some(row=>row.reason===0));assert.equal(capture.nativePassed,true);assert.equal(result.cases[0].documents[0].request.items,requests[0].items);assert.equal(result.cases[0].documents[0].request.options,requests[0].options);assert.equal(result.cases[0].documents[0].projectorInvoked,false);assert.equal(result.cases[0].documents[0].outcome,'not-invoked');assert.equal(result.cases[0].documents[0].document,undefined);assert.ok(result.errors.some(row=>row.stage==='request-sink'&&row.projectorInvoked===false&&row.reason===0));assert.equal(result.cases[0].documents[1].projectorInvoked,true);
});
test('selected PNG byte view reaches sink before dimensions reject it and falsey render preserves later cases',async()=>{
 const {capture}=await fakeCapture(),api=fakeScene(),buffer=new Uint8Array(40),view=new Uint8Array(buffer.buffer,7,12),seen=[];api.renderPng=async()=>view;const result=await assertDrive8PublicImages(capture,api,{asset(group,name,value){if(name.endsWith('.png'))seen.push(value);}});assert.ok(seen.length>0);assert.ok(seen.every(value=>value===view&&value.byteOffset===7&&value.byteLength===12));assert.ok(result.errors.length>0);assert.equal(result.cases[0].renders.find(row=>row.format==='png').value,view);
 const other=fakeScene();other.renderSvg=()=>{throw false;};const failed=await assertDrive8PublicImages(capture,other);assert.equal(failed.cases.length,capture.producerGroups.length);assert.ok(failed.errors.some(row=>row.reason===false));assert.equal(capture.nativePassed,true);
});

test('malformed own faces admission cannot invoke getters or abort later healthy groups',async()=>{
 let getters=0;const malformed=Object.defineProperty({},'faces',{get(){getters++;throw false;}}),healthy={faces:[{}]},owner=createDrive8Owner();
 const capture=await finish(owner,()=>owner.test('original actual returns',()=>{owner.call('pulley',()=>({brep:malformed,report:{}}),[]);owner.call('evaluateCadPart',()=>({outputs:[{brep:healthy}]}),[]);}));capture.sourceProof=proof();assert.equal(capture.nativePassed,true);
 const api=fakeScene(),result=await assertDrive8PublicImages(capture,api);assert.equal(getters,0);assert.equal(result.cases.length,2);assert.equal(result.cases[0].result,capture.producerGroups[0].result);assert.equal(result.cases[0].documents.length,0);assert.ok(result.errors.some(row=>row.stage==='actual-reference-options-admission'&&row.group===0));assert.equal(result.cases[1].documents.length,2);assert.equal(api.projections.length,2);assert.equal(result.renderValidated,6);assert.equal(capture.nativePassed,true);
});
