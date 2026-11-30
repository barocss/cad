// Original public calls only. Shared snapshot capture/lifecycle stay unchanged.
import assert from 'node:assert/strict';
import {types} from 'node:util';
import {createExactOwner} from './exact-owner.mjs';
import {subd14MeshPolicy} from './subd14-owner.mjs';
export const CACHE_OWNER_FUNCTIONS=Object.freeze(['checkBrep','evaluateCadPart','massPropertiesOf','reevaluate','tessellateBrep']);
export const CACHE_OWNER_PRODUCERS=Object.freeze(['evaluateCadPart','reevaluate','tessellateBrep']);
const own=(value,key,optional=false)=>{const d=Object.getOwnPropertyDescriptor(value,key);if(optional&&!d)return undefined;assert.ok(d&&Object.hasOwn(d,'value'),'Original own data required: '+key);return d.value;};
export function createCacheOwner({onEvent}={}){
 let active,closed=false,ran=false;
 const attempts=new Map(),counters=new Map(),handled=new WeakSet(),tags=new WeakSet();
 const consume=value=>{if(!handled.has(value)){handled.add(value);Reflect.apply(Promise.prototype.then,value,[undefined,()=>{}]);}};
 const base=createExactOwner({onEvent(phase,row){
  if(phase==='callback-before')active=row;if(phase==='callback-after')active=undefined;
  if(phase==='native-before'){
   if(['checkBrep','massPropertiesOf'].includes(row.name))capture.reportRows.push(row);
   if(CACHE_OWNER_PRODUCERS.includes(row.name)){const attempt={ordinal:capture.producerAttempts.length,call:row.ordinal,callback:row.callback,api:row.name,module:row.module,callRow:row,bindingAttempted:false};capture.producerAttempts.push(attempt);attempts.set(row.ordinal,attempt);}
  }
  if(phase==='native-returned'){
   if(types.isPromise(row.value)){consume(row.value);assert.fail('Original APIs must return synchronously.');}
   if(CACHE_OWNER_PRODUCERS.includes(row.name))bind(attempts.get(row.ordinal),row,true);
  }
  if(onEvent)return onEvent(phase,row);
 }}),capture=base.capture;
 Object.assign(capture,{producerAttempts:[],producerGroups:[],reportRows:[],counters:[],
  observationScope:'five original imported calls with actual args/results/reasons; own descriptors only; no private WeakMap/cache/per-step immutability proof',
  originalSelectorImports:0,originalPrivateImports:0});
 function failure(phase,reason){const tagged=new Error('Cache-owner passive observation/preflight failed.',{cause:reason});tags.add(tagged);capture.observationErrors.push({phase,reason,tagged});capture.nativePassed=false;return tagged;}
 function bind(attempt,row,inspect){
  if(row.outcome!=='returned')return;
  if(!attempt.group){attempt.group={ordinal:capture.producerGroups.length,attempt:attempt.ordinal,call:row.ordinal,callback:row.callback,api:row.name,module:row.module,result:row.value,kind:row.name==='tessellateBrep'?'mesh':'model',complete:false};capture.producerGroups.push(attempt.group);}
  const group=attempt.group;
  if(group.kind==='model'){
   const snapshot=capture.snapshots.find(value=>value.call===row.ordinal);if(snapshot)Object.assign(group,{snapshot,outputs:snapshot.outputs,occurrences:snapshot.occurrences,breps:snapshot.breps,complete:snapshot.complete});
  }else if(inspect&&!attempt.bindingAttempted){
   attempt.bindingAttempted=true;
   group.positions=own(row.value,'positions');group.indices=own(row.value,'indices');
   for(const key of ['normals','faces','edges'])group[key]=own(row.value,key,true);
   group.meshSourceBrep=row.args[0];group.sourceOutputOccurrences=capture.outputs.filter(value=>value.brep===group.meshSourceBrep);
   assert.ok(group.sourceOutputOccurrences.length>0,'Original mesh source must be an earlier actual model output BRep.');
   assert.ok(group.sourceOutputOccurrences.every(value=>capture.snapshots[value.snapshot]?.complete===true),'Original source snapshots must be complete.');
   group.meshPolicy=subd14MeshPolicy(group.meshSourceBrep);
   assert.equal(group.meshPolicy.open,false,'This closed-solid unit refuses sheet/mixed/unknown metadata.');
   group.complete=true;
  }
 }
 function count(name,module){const key=JSON.stringify([active.ordinal,name,module??null]);if(!counters.has(key)){const row={callback:active.ordinal,api:name,module,attempted:0,invoked:0,returned:0,threw:0,notInvoked:0};counters.set(key,row);capture.counters.push(row);}return counters.get(key);}
 function call(name,fn,args,module){
  if(!active||!active.invoked)throw failure('native-outside-callback',new Error('An invoked original callback is required.'));
  if(!CACHE_OWNER_FUNCTIONS.includes(name))throw failure('unmapped-original-api',new Error('Only the five original imported functions are admitted.'));
  if(typeof fn!=='function')throw failure('native-function-binding',new Error('The actual imported function is required.'));
  const counter=count(name,module);counter.attempted++;const index=capture.calls.length;
  try{return base.call(name,fn,args,module);}finally{
   // Reconcile already-owned partial rows only; never retry a failed native descriptor.
   const row=capture.calls[index];if(row){
    if(row.outcome==='returned'&&types.isPromise(row.value))try{consume(row.value);}catch(reason){capture.observationErrors.push({phase:'promise-handler',reason});}
    counter.invoked+=row.invoked?1:0;counter.returned+=row.outcome==='returned'?1:0;counter.threw+=row.outcome==='threw'?1:0;counter.notInvoked+=row.invoked?0:1;
    const attempt=attempts.get(index);if(attempt)bind(attempt,row,false);
   }else counter.notInvoked++;
  }
 }
 return{capture,call,markNotInvoked:base.markNotInvoked,
  test(name,callback){if(closed)throw failure('late-registration',new Error('Original registration is closed.'));return base.test(name,callback);},
  async runCallbacks(expected){if(ran)throw failure('late-callback-run',new Error('Original callbacks may run only once.'));ran=true;closed=true;const result=await base.runCallbacks(expected);
   for(const row of capture.callbacks)if(row.rejected&&tags.has(row.reason))row.originalFailed=false;
   return result;
  }};
}
