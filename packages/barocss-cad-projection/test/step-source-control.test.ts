// Generic protocol controls only. No native CAD, fixture generator or renderer is invoked.
import test from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const source=pathToFileURL(join(resolve(process.cwd(),'../..'),'packages/barocss-cad-projection/conformance/step-owner.mjs')).href;

test('portable source owner exposes actual partial values before deferred count failure',async()=>{
 const {createStepOwner}:typeof import('../conformance/step-owner.mjs')=await import(source),owner=createStepOwner(),brep={fake:true};owner.test('pure partial',async()=>{owner.call('importStep',(_text:string)=>brep,['pure text']);});
 const capture=await owner.run();assert.equal(capture,owner.inspect());assert.equal(capture.imports[0],brep);assert.equal(capture.calls[0].value,brep);assert.equal(capture.callbackSettled,true);assert.equal(capture.originalFailed,false);assert.equal(capture.deferredReasonPresent,true);assert.equal(capture.nativePassed,false);
});
test('portable source owner preserves falsey original asynchronous rejection and partial producer data',async()=>{
 const {createStepOwner}:typeof import('../conformance/step-owner.mjs')=await import(source);for(const reason of [undefined,null,false,0]){const owner=createStepOwner();owner.test('pure falsey',async()=>{owner.produce('pure',()=> 'source bytes',[]);await Promise.resolve();throw reason;});const capture=await owner.run();assert.equal(capture.callbackInvoked,true);assert.equal(capture.callbackSettled,true);assert.equal(capture.originalFailed,true);assert.equal(capture.callbackReasonPresent,true);assert.equal(capture.callbackReason,reason);assert.equal(capture.producers[0].text,'source bytes');assert.equal(capture.nativePassed,false);}
});
test('post-return observer failure retains the actual snapshot and stays distinct from original failure',async()=>{
 const {createStepOwner}:typeof import('../conformance/step-owner.mjs')=await import(source),owner=createStepOwner();let reads=0;const snapshot=Object.defineProperty({},'outputs',{get(){reads++;return[];}});owner.test('pure observer failure',async()=>{owner.call('evaluateCadPart',(_document:{features:unknown[]})=>snapshot,[{features:[]}]);});const capture=await owner.run();assert.equal(reads,0);assert.equal(capture.calls[0].outcome,'returned');assert.equal(capture.calls[0].value,snapshot);assert.equal(capture.snapshots[0].snapshot,snapshot);assert.ok(capture.observerErrors.length);assert.equal(capture.originalFailed,false);assert.equal(capture.nativePassed,false);
});

test('cleanup preserves falsey primary and secondary failure without native work',async()=>{
 const {finishStepCleanup}:typeof import('../conformance/step-cleanup.mjs')=await import(pathToFileURL(join(resolve(process.cwd(),'../..'),'packages/barocss-cad-projection/conformance/step-cleanup.mjs')).href);
 for(const primary of [undefined,null,false,0]){const secondary=new Error('pure cleanup');assert.throws(()=>finishStepCleanup({primaryPresent:true,primary},()=>{throw secondary;}),(error:unknown)=>{assert.ok(error instanceof AggregateError);assert.equal(error.cause,primary);assert.equal(error.errors[0],primary);assert.equal(error.errors[1],secondary);return true;});}
 const value={nativePassed:true};const state:{primaryPresent:boolean;value:{nativePassed:boolean;cleanupReasonPresent?:boolean;cleanupReason?:unknown}}={primaryPresent:false,value};finishStepCleanup(state,()=>{throw 0;});assert.equal(state.value.cleanupReasonPresent,true);assert.equal(state.value.cleanupReason,0);assert.equal(value.nativePassed,false);
});
test('a caught primitive observation reason cannot relabel a later original primitive rejection',async()=>{
 const {createStepOwner}:typeof import('../conformance/step-owner.mjs')=await import(source),owner=createStepOwner();let nativeInvoked=false;
 owner.test('pure reason collision',async()=>{const document=new Proxy({},{getOwnPropertyDescriptor(){throw 0;}});try{owner.call('evaluateCadPart',(_document:object)=>{nativeInvoked=true;return{};},[document]);}catch{}owner.call('importStep',(_text:string)=>{throw 0;},['pure']);});
 const capture=await owner.run();assert.equal(nativeInvoked,false);assert.equal(capture.observerErrors[0],0);assert.equal(capture.callbackReason,0);assert.equal(capture.originalFailed,true);assert.equal(capture.calls[1].reason,0);assert.equal(capture.nativePassed,false);
});
