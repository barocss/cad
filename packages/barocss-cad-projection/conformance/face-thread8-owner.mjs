// Observe only the eight original public functions; the actual class remains a direct binding. Native inputs/results are never cloned.
import assert from 'node:assert/strict';
import {types} from 'node:util';
import {createExactOwner} from './exact-owner.mjs';
export const FACE_THREAD8_MODELS=Object.freeze(['evaluateCadPart','reevaluate','loadCadPart']);
export const FACE_THREAD8_REPORTS=Object.freeze(['massPropertiesOf','checkOutput','evaluateSurface','checkBrep','projectBrepHiddenLines','tessellateBrepWithEdgeParameters']);
export const FACE_THREAD8_EXCHANGES=Object.freeze(['saveCadPart']);
export const FACE_THREAD8_SELECTORS=Object.freeze(['outputOf']);
export const FACE_THREAD8_FUNCTIONS=Object.freeze([...FACE_THREAD8_MODELS,...FACE_THREAD8_REPORTS,...FACE_THREAD8_EXCHANGES,...FACE_THREAD8_SELECTORS]);
export function createFaceThread8Owner({onEvent}={}){
 let active,closed=false,ran=false,invocation=0,currentInvocation;
 const attempts=new Map(),counters=new Map(),handled=new WeakSet(),tags=new WeakSet();
 const consume=value=>{if(!handled.has(value)){handled.add(value);Reflect.apply(Promise.prototype.then,value,[undefined,()=>{}]);}};
 const base=createExactOwner({onEvent(phase,row){
  if(phase==='callback-before')active=row;
  if(phase==='callback-after')active=undefined;
  if(phase==='native-before'){
   row.invocation=currentInvocation;
   if(FACE_THREAD8_REPORTS.includes(row.name))capture.reportRows.push(row);
   if(FACE_THREAD8_EXCHANGES.includes(row.name))capture.exchangeRows.push(row);
   if(FACE_THREAD8_MODELS.includes(row.name)){
    const attempt={ordinal:capture.producerAttempts.length,invocation:currentInvocation,call:row.ordinal,callback:row.callback,api:row.name,module:row.module,callRow:row};
    capture.producerAttempts.push(attempt);attempts.set(row.ordinal,attempt);
   }
  }
  if(phase==='native-returned'){
   if(types.isPromise(row.value)){consume(row.value);assert.fail('Original imported functions must return synchronously.');}
   if(FACE_THREAD8_MODELS.includes(row.name))bind(attempts.get(row.ordinal),row);
   if(FACE_THREAD8_EXCHANGES.includes(row.name))assert.equal(typeof row.value,'string');
  }
  // A real optional synchronous sink sees saveCadPart's actual text before the original load/assertions.
  if(onEvent)return onEvent(phase,row);
 }}),capture=base.capture;
 Object.assign(capture,{producerAttempts:[],producerGroups:[],reportRows:[],exchangeRows:[],counters:[],selectorThrows:[],selectorValuesRetained:false,
  observationScope:'seven original imported function args/results/reasons; outputOf-counter-and-throw-only; own descriptors only; no private cache trace',
  originalSelectorImports:1,originalPrivateImports:0});
 function failure(phase,reason){
  const tagged=new Error('Face-thread8 passive preflight failed.',{cause:reason});
  tags.add(tagged);capture.observationErrors.push({phase,reason,tagged});capture.nativePassed=false;return tagged;
 }
 function bind(attempt,row){
  if(row.outcome!=='returned')return;
  if(!attempt.group){
   attempt.group={ordinal:capture.producerGroups.length,attempt:attempt.ordinal,invocation:attempt.invocation,call:row.ordinal,callback:row.callback,api:row.name,module:row.module,result:row.value,kind:'model',complete:false};
   capture.producerGroups.push(attempt.group);
  }
  const snapshot=capture.snapshots.find(value=>value.call===row.ordinal);
  if(snapshot)Object.assign(attempt.group,{snapshot,outputs:snapshot.outputs,occurrences:snapshot.occurrences,breps:snapshot.breps,complete:snapshot.complete});
 }
 function count(name,module){
  const key=JSON.stringify([active.ordinal,name,module??null]);
  if(!counters.has(key)){const row={callback:active.ordinal,api:name,module,scope:FACE_THREAD8_SELECTORS.includes(name)?'selector-counter-only':'retained-original-call',attempted:0,invoked:0,returned:0,threw:0,notInvoked:0};counters.set(key,row);capture.counters.push(row);}
  return counters.get(key);
 }
 function call(name,fn,args,module){
  if(!active||!active.invoked)throw failure('native-outside-callback',new Error('An invoked original callback is required.'));
  if(!FACE_THREAD8_FUNCTIONS.includes(name))throw failure('unmapped-original-api',new Error('Only the eight original functions are admitted.'));
  if(typeof fn!=='function')throw failure('native-function-binding',new Error('The actual imported function is required.'));
  const counter=count(name,module);counter.attempted++;const ordinal=invocation++;
  if(FACE_THREAD8_SELECTORS.includes(name)){
   counter.invoked++;let value;
   try{value=Reflect.apply(fn,undefined,args);}
   catch(reason){counter.threw++;capture.selectorThrows.push({invocation:ordinal,callback:active.ordinal,api:name,module,reasonPresent:true,reason});throw reason;}
   counter.returned++;
   if(types.isPromise(value)){
    try{consume(value);}catch(reason){failure('selector-promise-handler',reason);}
    failure('selector-synchronous-result',new Error('Unsupported asynchronous selector result.'));
   }
   return value;
  }
  currentInvocation=ordinal;const index=capture.calls.length;
  try{return base.call(name,fn,args,module);}
  finally{
   // Reconcile only already-owned rows. Never retry a failed result/output descriptor.
   const row=capture.calls[index];
   if(row){
    if(row.outcome==='returned'&&types.isPromise(row.value))try{consume(row.value);}catch(reason){failure('promise-handler',reason);}
    counter.invoked+=row.invoked?1:0;counter.returned+=row.outcome==='returned'?1:0;counter.threw+=row.outcome==='threw'?1:0;counter.notInvoked+=row.invoked?0:1;
    const attempt=attempts.get(index);if(attempt)bind(attempt,row);
   }else counter.notInvoked++;
  }
 }
 return{capture,call,markNotInvoked:base.markNotInvoked,
  test(name,callback){
   if(closed)throw failure('late-registration',new Error('Original registration is closed.'));
   if(typeof name!=='string'||typeof callback!=='function')throw failure('invalid-registration',new Error('Original name and callback are required.'));
   return base.test(name,callback);
  },
  async runCallbacks(expected){
   if(ran)throw failure('late-callback-run',new Error('Original callbacks may run only once.'));
   ran=true;closed=true;const result=await base.runCallbacks(expected);
   for(const row of capture.callbacks)if(row.rejected&&tags.has(row.reason))row.originalFailed=false;
   return result;
  },
 };
}
