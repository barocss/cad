// Pure source/protocol controls. No native or renderer import.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
const repositoryRoot=resolve(process.cwd(),'../..'),base=join(repositoryRoot,'packages/barocss-cad-projection/conformance');
async function source(){return await import(pathToFileURL(join(base,'exact-source.mjs')).href) as typeof import('../conformance/exact-source.mjs');}
test('both complete exact owners invert import replacement and reject changed geometry or tolerance',async()=>{
 const {EXACT_OWNER_UNITS,assertExactSource,rewriteOwner}=await source(),ts=createRequire(join(repositoryRoot,'package.json'))('typescript') as typeof import('typescript');
 for(const unit of ['arc','straight'] as const){const spec=EXACT_OWNER_UNITS[unit],text=readFileSync(join(repositoryRoot,'packages/barocss-cad/test',spec.name),'utf8');assertExactSource(unit,text);const rewritten=rewriteOwner(text,ts);assert.equal(rewritten.inverseWholeSource,text);assert.equal(rewritten.registrations,spec.registrations);assert.equal(rewritten.changes.length,5);for(const change of rewritten.changes)assert.equal(text.slice(change.start,change.end),change.original);assert.doesNotMatch(rewritten.body,/owner\.call\("CadPartError"/);for(const changed of [text.replace('const tolerance = 1e-7;','const tolerance = 1e-3;'),text.replace('radius: r','radius: r + 1')]){assert.notEqual(changed,text);assert.throws(()=>assertExactSource(unit,changed));}}
});
test('whole initialization retains late helpers, expected falsey throws, class identity and repeated actual outputs',async()=>{
 const {createExactOwner,rewriteOwner,settleExactMemoryOwner}=await source(),ts=createRequire(join(repositoryRoot,'package.json'))('typescript') as typeof import('typescript'),owner=createExactOwner();
 const text=`import test from 'node:test';import assert from 'node:assert/strict';import {evaluateCadPart,CadPartError} from '../dist/index.js';test('first',()=>{assert.equal(evaluateCadPart().errorClass,CadPartError);return late();});const value=7;function late(){return value;}test('second',()=>{assert.throws(()=>evaluateCadPart(false),reason=>reason===0);return late();});`;
 class FakeError extends Error{}const brep={token:'pure'},output={id:'w',brep},array=new Proxy([output,output],{get(){throw Error('Direct get forbidden');},getOwnPropertyDescriptor:Reflect.getOwnPropertyDescriptor}),snapshot={outputs:array,errorClass:FakeError};
 const module=await import('data:text/javascript,'+encodeURIComponent(rewriteOwner(text,ts).generated));
 const capture=await settleExactMemoryOwner({owner,expectedRegistrations:2,sourceGuard:()=>({source:'pure'}),cleanup:()=>{},initialize:()=>module.initializeOriginal({owner,assertAPI:assert,nativeAPI:{CadPartError:FakeError,evaluateCadPart:(input?:boolean)=>{if(input===false)throw 0;return snapshot;}},internalAPI:{}})});
 assert.equal(capture.nativePassed,true);assert.deepEqual(capture.callbacks.map(row=>row.resolution),[7,7]);assert.equal(capture.snapshots[0].snapshot,snapshot);assert.equal(capture.snapshots[0].outputs,array);assert.equal(capture.outputs.length,2);assert.equal(capture.outputs[0].output,output);assert.equal(capture.outputs[1].output,output);assert.equal(capture.calls[1].reason,0);assert.equal(Object.hasOwn(capture,'finalNativeRecordDurable'),false);
});
test('falsey original failures, swallowed observer failures and cleanup remain separate; later callbacks run',async()=>{
 const {createExactOwner,settleExactMemoryOwner}=await source();
 for(const reason of [undefined,null,false,0]){const owner=createExactOwner({onEvent:phase=>{if(phase==='native-returned')throw reason;}});const capture=await settleExactMemoryOwner({owner,expectedRegistrations:2,sourceGuard:()=>({}),cleanup:()=>{throw false;},initialize:()=>{owner.test('first',()=>{try{owner.call('query',()=>1,[]);}catch{}owner.call('query',()=>{throw reason;},[]);});owner.test('later',()=>7);}});assert.equal(capture.callbacks[0].reasonPresent,true);assert.equal(capture.callbacks[0].reason,reason);assert.equal(capture.callbacks[0].originalFailed,true);assert.equal(capture.callbacks[1].resolution,7);assert.equal(capture.observationErrors[0].reason,reason);assert.equal(capture.cleanupReason,false);assert.equal(capture.nativePassed,false);}
});
test('partial accessor snapshot is retained without invoking its getter or admitting native success',async()=>{
 const {createExactOwner,settleExactMemoryOwner}=await source();let reads=0;const snapshot=Object.defineProperty({},'outputs',{get(){reads++;return[];}}),owner=createExactOwner();const capture=await settleExactMemoryOwner({owner,expectedRegistrations:2,sourceGuard:()=>({}),cleanup:()=>{},initialize:()=>{owner.test('partial',()=>owner.call('evaluateCadPart',()=>snapshot,[]));owner.test('later',()=>{});}});assert.equal(reads,0);assert.equal(capture.calls[0].value,snapshot);assert.equal(capture.snapshots[0].snapshot,snapshot);assert.equal(capture.snapshots[0].complete,false);assert.equal(capture.callbacks[0].originalFailed,false);assert.equal(capture.callbacks[1].invoked,true);assert.equal(capture.nativePassed,false);
});
test('source-fixed raw witnesses reject missing material and a filled void',async()=>{
 const {assertExactRawWitness,exactWitnessPlan}:typeof import('../conformance/exact-images.mjs')=await import(pathToFileURL(join(base,'exact-images.mjs')).href),spec=exactWitnessPlan.witnesses[0];assert.equal(spec.view,'top');assert.equal(exactWitnessPlan.witnesses.length,36);
 const [x,y]=spec.materialWorld,[vx,vy]=spec.voidWorld,document=(polygon:number[][])=>({views:[{id:spec.view,projection:{right:[1,0,0],up:[0,1,0]},fills:[{polygons:[polygon]}]}]}),material=[[x-0.5,y-0.5],[x+0.5,y-0.5],[x+0.5,y+0.5],[x-0.5,y+0.5]],filled=[[Math.min(x,vx)-1,Math.min(y,vy)-1],[Math.max(x,vx)+1,Math.min(y,vy)-1],[Math.max(x,vx)+1,Math.max(y,vy)+1],[Math.min(x,vx)-1,Math.max(y,vy)+1]];
 assert.equal(assertExactRawWitness(document(material),spec).length,2);assert.throws(()=>assertExactRawWitness(document([]),spec));assert.throws(()=>assertExactRawWitness(document(filled),spec));
});
test('setup primary and cleanup secondary falsey failures remain separately reachable',async()=>{
 const {createExactOwner,settleExactMemoryOwner}=await source(),owner=createExactOwner();const capture=await settleExactMemoryOwner({owner,expectedRegistrations:2,sourceGuard:()=>({}),initialize:()=>{throw 0;},cleanup:()=>{throw false;}});assert.equal(capture.lifecycleErrors[0].stage,'initialization');assert.equal(capture.lifecycleErrors[0].reason,0);assert.equal(capture.cleanupReason,false);assert.equal(capture.notInvoked?.length,2);assert.equal(capture.sourceAfterExact,true);assert.equal(capture.nativePassed,false);
});

test('wrong whole-owner binding blocks projection; document sink failure retains live docs and later cases',async()=>{
 const {createExactOwner,settleExactMemoryOwner,EXACT_OWNER_UNITS}=await source(),{assertExactPublicImages}:typeof import('../conformance/exact-images.mjs')=await import(pathToFileURL(join(base,'exact-images.mjs')).href),owner=createExactOwner();
 const brep={token:'pure'},output={id:'w',brep},snapshot={outputs:[output]};const capture=await settleExactMemoryOwner({owner,expectedRegistrations:2,sourceGuard:()=>({}),cleanup:()=>{},initialize:()=>{owner.test('first',()=>owner.call('evaluateCadPart',()=>snapshot,[]));owner.test('later',()=>owner.call('evaluateCadPart',()=>snapshot,[]));}});
 capture.sourceProof={unit:'arc',owner:EXACT_OWNER_UNITS.arc.name,sha256:EXACT_OWNER_UNITS.arc.sha256,wholeNonImportBodyUnchanged:true,imports:[]};
 let projects=0,renders=0;const docs:import('../src/index.js').ProjectionDocument[]=[];
 const api={projectBreps(){projects++;const document={views:[],diagnostics:[]};docs.push(document);return document;},projectFourViews(){projects++;return{views:[],diagnostics:[]};},renderSvg(){renders++;return'';},async renderPng(){renders++;return new Uint8Array();}};
 await assert.rejects(assertExactPublicImages(capture,api,{unit:'straight'}),/Source unit must match/);assert.equal(projects,0);assert.equal(renders,0);
 const reason={sinkFailure:true},result=await assertExactPublicImages(capture,api,{unit:'arc',document(){throw reason;}});assert.equal(result.cases.length,2);assert.equal(projects,2);assert.equal(renders,0);assert.equal(result.errors.length,2);assert.ok(result.errors.every(row=>row.reason===reason));assert.equal(result.cases[0].documents[0].document,docs[0]);assert.equal(result.cases[1].documents[0].document,docs[1]);assert.equal(result.cases[0].outputs,snapshot.outputs);assert.equal(result.cases[1].outputs,snapshot.outputs);assert.equal(capture.nativePassed,true);assert.deepEqual(capture.lifecycleErrors,[]);assert.deepEqual(capture.observationErrors,[]);
});
