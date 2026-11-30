// Pure protocol fakes only. These controls make no CAD/native/geometry claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createBandOwner,BAND_QUERY_NAMES} from './band-owner.mjs';
import {settleExactMemoryOwner} from './exact-source.mjs';
const run=async(callback,onEvent)=>{const owner=createBandOwner({onEvent});owner.test('original',()=>callback(owner));await owner.runCallbacks(1);return owner.capture;};
test('mixed producer order retains all actual outputs and direct result without synthetic carriers',async()=>{
 const a={id:'a'},b={id:'b'},o={id:'same',brep:a},part={outputs:[o,o,{brep:b}]},direct={brep:b,report:{valid:true}},args=[{source:'actual'}];
 const capture=await run(owner=>{assert.equal(owner.call('evaluateCadPart',value=>{assert.equal(value,args[0]);return part;},args,'public'),part);assert.equal(owner.call('bandSurface',()=>direct,[],'public'),direct);});
 assert.equal(capture.calls[0].args,args);assert.equal(capture.calls[0].value,part);assert.equal(capture.calls[1].value,direct);assert.deepEqual(capture.producerGroups.map(row=>row.kind),['part','directBandResult']);
 const [p,d]=capture.producerGroups;assert.equal(p.result,part);assert.equal(p.outputs,part.outputs);assert.equal(p.occurrences[0].output,o);assert.equal(p.occurrences[1].output,o);assert.deepEqual(p.breps,[a,a,b]);assert.equal(d.result,direct);assert.deepEqual(d.breps,[b]);assert.equal(Object.hasOwn(d,'outputs'),false);assert.equal(p.complete,true);assert.equal(d.complete,true);
});
test('all query APIs retain receiver/arguments/return identity but only counters',async()=>{
 const value={},arg={},events=[];let calls=0;const capture=await run(owner=>{for(const name of BAND_QUERY_NAMES)for(let i=0;i<3;i++)assert.equal(owner.call(name,function(received){assert.equal(this,undefined);assert.equal(received,arg);calls++;return value;},[arg],'queries'),value);},phase=>events.push(phase));
 assert.equal(calls,12);assert.equal(capture.calls.length,0);assert.equal(capture.producerAttempts.length,0);assert.equal(capture.producerGroups.length,0);assert.equal(capture.counters.length,4);for(const row of capture.counters){assert.equal(row.invoked,3);assert.equal(row.returned,3);assert.equal(row.threw,0);assert.equal(Object.hasOwn(row,'args'),false);assert.equal(Object.hasOwn(row,'value'),false);}assert.ok(events.every(phase=>!phase.startsWith('native-')));assert.equal(capture.counterOnlyQueriesHaveArgumentOrResultRecords,false);
});
test('query falsey throws preserve strict original reason, continue later callbacks, and do not retain query inputs',async()=>{
 for(const reason of [undefined,null,false,0,'']){const owner=createBandOwner();owner.test('throw',()=>owner.call('evaluateCurve',()=>{throw reason;},[{privateInput:true}],'query'));owner.test('later',()=>7);const c=await owner.runCallbacks(2);assert.equal(c.callbacks[0].reasonPresent,true);assert.equal(c.callbacks[0].reason,reason);assert.equal(c.callbacks[0].originalFailed,true);assert.equal(c.callbacks[1].resolution,7);assert.equal(c.queryThrows[0].reason,reason);assert.equal(c.queryThrows[0].reasonPresent,true);assert.equal(Object.hasOwn(c.queryThrows[0],'args'),false);assert.equal(c.calls.length,0);assert.equal(c.counters[0].threw,1);}
});
test('producer falsey throws retain actual rows and never fabricate returned groups',async()=>{
 for(const reason of [undefined,null,false,0,'']){const c=await run(owner=>owner.call('bandSurface',()=>{throw reason;},[]));assert.equal(c.calls[0].reason,reason);assert.equal(c.callbacks[0].reason,reason);assert.equal(c.callbacks[0].originalFailed,true);assert.equal(c.producerAttempts.length,1);assert.equal(c.producerGroups.length,0);assert.equal(c.counters[0].invoked,1);assert.equal(c.counters[0].threw,1);}
});
test('direct output getters are not read; exact partial result remains reachable',async()=>{
 let reads=0;const result=Object.defineProperty({},'brep',{get(){reads++;return{};}});const c=await run(owner=>owner.call('bandSurface',()=>result,[]));assert.equal(reads,0);assert.equal(c.calls[0].value,result);assert.equal(c.producerGroups[0].result,result);assert.equal(c.producerGroups[0].complete,false);assert.equal(c.callbacks[0].originalFailed,false);assert.equal(c.observationErrors.length,1);assert.equal(c.counters[0].returned,1);
});
test('direct descriptor failure occurs once; finally does not retry or replace the tagged primary',async()=>{
 const reason={},target={};let reads=0;const result=new Proxy(target,{getOwnPropertyDescriptor(){reads++;throw reason;},get(){throw Error('Do not read properties');}});const c=await run(owner=>owner.call('bandSurface',()=>result,[]));assert.equal(reads,1);assert.equal(c.producerGroups[0].result,result);assert.equal(c.observationErrors[0].reason,reason);assert.equal(c.callbacks[0].reason,c.observationErrors[0].tagged);assert.equal(c.producerGroups[0].complete,false);
});
test('partial part snapshot before native-returned still creates a partial returned group',async()=>{
 let reads=0;const result=Object.defineProperty({},'outputs',{get(){reads++;return[];}});const c=await run(owner=>owner.call('evaluateCadPart',()=>result,[]));assert.equal(reads,0);assert.equal(c.producerGroups.length,1);assert.equal(c.producerGroups[0].result,result);assert.equal(c.producerGroups[0].snapshot,c.snapshots[0]);assert.equal(c.producerGroups[0].complete,false);assert.equal(c.producerAttempts[0].returnedEvent,false);assert.equal(c.counters[0].returned,1);
});
test('part output array descriptors retain repeated references without proxy get traps',async()=>{
 const brep={},output={brep},outputs=new Proxy([output,output],{get(){throw Error('No direct get');},getOwnPropertyDescriptor:Reflect.getOwnPropertyDescriptor});const c=await run(owner=>owner.call('evaluateCadPart',()=>({outputs}),[]));assert.equal(c.producerGroups[0].outputs,outputs);assert.deepEqual(c.producerGroups[0].breps,[brep,brep]);assert.equal(c.producerGroups[0].complete,true);
});
test('native throw identity survives observer falsey errors',async()=>{
 for(const observerReason of [undefined,null,false,0,'']){const nativeReason={},c=await run(owner=>owner.call('bandSurface',()=>{throw nativeReason;},[]),phase=>{if(phase==='native-threw')throw observerReason;});assert.equal(c.calls[0].reason,nativeReason);assert.equal(c.callbacks[0].reason,nativeReason);assert.equal(c.observationErrors[0].reason,observerReason);assert.equal(c.callbacks[0].originalFailed,true);
  const combined=createBandOwner({onEvent:phase=>{if(phase==='native-returned')throw observerReason;}});
  const outcome=await settleExactMemoryOwner({owner:combined,expectedRegistrations:1,sourceGuard:()=>({pure:true}),cleanup:()=>{},initialize:()=>combined.test('same-falsey',()=>{try{combined.call('bandSurface',()=>({brep:{}}),[]);}catch{}combined.call('evaluateCurve',()=>{throw observerReason;},[]);})});
  assert.equal(outcome.callbacks[0].reason,observerReason);assert.equal(outcome.callbacks[0].originalFailed,true);assert.equal(outcome.observationErrors[0].reason,observerReason);assert.equal(outcome.nativePassed,false);
  const swallowed=createBandOwner({onEvent:phase=>{if(phase==='native-returned')throw observerReason;}});
  const swallowedOutcome=await settleExactMemoryOwner({owner:swallowed,expectedRegistrations:1,sourceGuard:()=>({pure:true}),cleanup:()=>{},initialize:()=>swallowed.test('caught-observer',()=>{try{swallowed.call('bandSurface',()=>({brep:{}}),[]);}catch{}})});
  assert.equal(swallowedOutcome.callbacks[0].rejected,false);assert.equal(swallowedOutcome.observationErrors[0].reason,observerReason);assert.equal(swallowedOutcome.nativePassed,false);
 }
});
test('native-before observer failure records not-invoked and later callback continues',async()=>{
 let calls=0;const owner=createBandOwner({onEvent:phase=>{if(phase==='native-before')throw 0;}});owner.test('before',()=>owner.call('bandSurface',()=>{calls++;return{brep:{}};},[]));owner.test('later',()=>3);const c=await owner.runCallbacks(2);assert.equal(calls,0);assert.equal(c.producerAttempts.length,1);assert.equal(c.producerGroups.length,0);assert.equal(c.counters[0].notInvoked,1);assert.equal(c.counters[0].invoked,0);assert.equal(c.callbacks[0].originalFailed,false);assert.equal(c.callbacks[1].resolution,3);
});
test('synchronous events are enforced and an async hook cannot certify observation',async()=>{
 const c=await run(owner=>owner.call('bandSurface',()=>({brep:{}}),[]),phase=>phase==='native-returned'?Promise.resolve():undefined);assert.equal(c.producerGroups[0].complete,true);assert.equal(c.callbacks[0].originalFailed,false);assert.equal(c.observationErrors.length,1);
});
test('partial output failure retains earlier output occurrences and later successful group',async()=>{
 const a={},o={brep:a},bad=Object.defineProperty({},'brep',{get(){throw Error('Getter forbidden');}}),owner=createBandOwner();owner.test('partial',()=>owner.call('evaluateCadPart',()=>({outputs:[o,bad]}),[]));owner.test('later',()=>owner.call('bandSurface',()=>({brep:a}),[]));const c=await owner.runCallbacks(2);assert.equal(c.producerGroups.length,2);assert.deepEqual(c.producerGroups[0].breps,[a]);assert.equal(c.producerGroups[0].occurrences.length,2);assert.equal(c.producerGroups[0].complete,false);assert.equal(c.producerGroups[1].complete,true);assert.equal(c.callbacks[1].rejected,false);
});
test('callback/module/API counters remain separate without retaining successful query results',async()=>{
 const owner=createBandOwner();for(let i=0;i<2;i++)owner.test('callback'+i,()=>{for(const module of ['one','two'])owner.call('evaluateSurfaceD1',()=>false,[],module);});const c=await owner.runCallbacks(2);assert.equal(c.counters.length,4);assert.deepEqual(c.counters.map(row=>[row.callback,row.module]),[[0,'one'],[0,'two'],[1,'one'],[1,'two']]);assert.equal(c.queryThrows.length,0);assert.equal(c.calls.length,0);
});
test('calls outside an invoked original callback are refused before native activity',()=>{
 const owner=createBandOwner();let calls=0;assert.throws(()=>owner.call('bandSurface',()=>{calls++;},[]));assert.throws(()=>owner.call('checkBrep',()=>{calls++;},[]));assert.equal(calls,0);assert.equal(owner.capture.counters.length,0);
});

test('original report queries keep complete arguments/results/errors without becoming producer groups',async()=>{
 const brep={},report={valid:true},args=[brep,{strict:true}],reason={},owner=createBandOwner();owner.test('reports',()=>{assert.equal(owner.call('checkBrep',function(body,options){assert.equal(this,undefined);assert.equal(body,brep);assert.equal(options,args[1]);return report;},args,'public'),report);assert.equal(owner.call('surfaceAreaOf',()=>12,[{brep}],'public'),12);assert.throws(()=>owner.call('checkBrep',()=>{throw reason;},[brep],'public'),value=>value===reason);});const c=await owner.runCallbacks(1);assert.equal(c.reportQueries.length,3);assert.equal(c.reportQueries[0],c.calls[0]);assert.equal(c.reportQueries[0].args,args);assert.equal(c.reportQueries[0].value,report);assert.equal(c.reportQueries[1].value,12);assert.equal(c.reportQueries[2].reason,reason);assert.equal(c.queryThrows[0].reason,reason);assert.equal(c.producerAttempts.length,0);assert.equal(c.producerGroups.length,0);assert.ok(c.counters.every(row=>row.scope==='report-query'));assert.equal(c.callbacks[0].rejected,false);
 for(const falsey of [undefined,null,false,0,'']){const row=await run(owner=>owner.call('checkBrep',()=>{throw falsey;},[brep]));assert.equal(row.reportQueries[0].reasonPresent,true);assert.equal(row.reportQueries[0].reason,falsey);assert.equal(row.queryThrows[0].reason,falsey);assert.equal(row.callbacks[0].reason,falsey);}
});

test('interleaved report rows do not shift producer identities or partial reconciliation',async()=>{
 const brep={},part={outputs:[{brep}]},owner=createBandOwner();owner.test('mixed',()=>{owner.call('checkBrep',()=>({valid:true}),[brep]);owner.call('evaluateCadPart',()=>part,[]);owner.call('surfaceAreaOf',()=>1,[part.outputs[0]]);owner.call('bandSurface',()=>({brep}),[]);});const c=await owner.runCallbacks(1);assert.deepEqual(c.producerAttempts.map(row=>row.call),[1,3]);assert.deepEqual(c.producerGroups.map(row=>row.call),[1,3]);assert.equal(c.producerGroups[0].snapshot,c.snapshots[0]);assert.equal(c.producerGroups[0].result,part);assert.equal(c.reportQueries[0],c.calls[0]);assert.equal(c.reportQueries[1],c.calls[2]);assert.equal(c.producerGroups[1].brep,brep);
});
test('counter-only Promise and thenable returns keep identity without observing or awaiting results',async()=>{
 const promise=Promise.resolve(7);let getterReads=0;const thenable=Object.defineProperty({},'then',{get(){getterReads++;throw Error('Do not inspect query results');}});const c=await run(owner=>{assert.equal(owner.call('outputOf',()=>promise,[]),promise);assert.equal(owner.call('outputOf',()=>thenable,[]),thenable);});assert.equal(getterReads,0);assert.equal(c.counters[0].returned,2);assert.equal(c.calls.length,0);assert.equal(c.queryThrows.length,0);
});

export const registeredControlCount=17;
