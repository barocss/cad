// Actual original references only. No CAD, private provider or geometry query is imported here.
import assert from 'node:assert/strict';
import {types} from 'node:util';
import {createExactOwner} from './exact-owner.mjs';
export const DRIVE8_DIRECT=Object.freeze(['sprocket','pulley','beltBand','couplingEnvelope']);
export const DRIVE8_MODELS=Object.freeze(['evaluateCadPart']);
export const DRIVE8_REPORTS=Object.freeze(['sprocketPitchDiameter','timingPitchDiameter','openBeltLength','chainLinks','driveRowProblem','checkBrep','brepMassProperties','evaluateSurface','surfaceDomain']);
export const DRIVE8_PREDICATES=Object.freeze(['isDriveError']);
export const DRIVE8_SELECTORS=Object.freeze(['outputOf']);
export const DRIVE8_FUNCTIONS=Object.freeze([...DRIVE8_DIRECT,...DRIVE8_MODELS,...DRIVE8_REPORTS,...DRIVE8_PREDICATES,...DRIVE8_SELECTORS]);
const own=(value,key)=>{const descriptor=Object.getOwnPropertyDescriptor(value,key);assert.ok(descriptor&&Object.hasOwn(descriptor,'value'),'Original direct '+key+' must be own data.');return descriptor.value;};
export function createDrive8Owner({onEvent}={}){
 let active,closed=false,ran=false,invocation=0,currentInvocation;
 const attempts=new Map(),counters=new Map(),handled=new WeakSet(),tags=new WeakSet();
 const consume=value=>{if(!handled.has(value)){handled.add(value);Reflect.apply(Promise.prototype.then,value,[undefined,()=>{}]);}};
 const base=createExactOwner({onEvent(phase,row){
  if(phase==='callback-before')active=row;
  if(phase==='callback-after')active=undefined;
  if(phase==='native-before'){
   row.invocation=currentInvocation;
   if(DRIVE8_REPORTS.includes(row.name))capture.reportRows.push(row);
   if(DRIVE8_PREDICATES.includes(row.name))capture.predicateRows.push(row);
   if(DRIVE8_DIRECT.includes(row.name)||DRIVE8_MODELS.includes(row.name)){
    const attempt={ordinal:capture.producerAttempts.length,invocation:currentInvocation,call:row.ordinal,callback:row.callback,api:row.name,module:row.module,callRow:row,bindingAttempted:false};
    capture.producerAttempts.push(attempt);attempts.set(row.ordinal,attempt);
   }
  }
  if(phase==='native-returned'){
   if(types.isPromise(row.value)){consume(row.value);assert.fail('Original imported functions must return synchronously.');}
   bind(attempts.get(row.ordinal),row);
  }
  if(onEvent)return onEvent(phase,row);
 }}),capture=base.capture;
 Object.assign(capture,{producerAttempts:[],producerGroups:[],reportRows:[],predicateRows:[],counters:[],selectorThrows:[],selectorValuesRetained:false,
  originalSelectorImports:1,originalPrivateImports:0,originalClassImports:0,
  observationScope:'fifteen original function args/results/reasons retained; outputOf-counter-and-throw-only; own descriptors only; no private factory snapshot/cache trace'});
 function failure(phase,reason){
  const tagged=new Error('Drive8 passive preflight failed.',{cause:reason});tags.add(tagged);
  capture.observationErrors.push({phase,reasonPresent:true,reason,tagged});capture.nativePassed=false;return tagged;
 }
 function bind(attempt,row){
  if(!attempt||row.outcome!=='returned'||attempt.bindingAttempted)return;
  attempt.bindingAttempted=true;
  const group={ordinal:capture.producerGroups.length,attempt:attempt.ordinal,invocation:attempt.invocation,call:row.ordinal,callback:row.callback,api:row.name,module:row.module,callRow:row,result:row.value,kind:DRIVE8_DIRECT.includes(row.name)?'direct-wrapper':'model',complete:false};
  attempt.group=group;capture.producerGroups.push(group);
  // A contradictory Promise remains a raw returned value, not a synthetic geometry result.
  if(types.isPromise(row.value))return;
  if(group.kind==='direct-wrapper'){
   group.brep=own(row.value,'brep');assert.ok(group.brep!==null&&typeof group.brep==='object');
   group.report=own(row.value,'report');assert.ok(group.report!==null&&typeof group.report==='object');
   group.binding=Object.freeze({wrapper:row.value,brep:group.brep,report:group.report});
   group.breps=[group.brep]; // Derived observer array, NEVER a native outputs array.
   group.complete=true;
  }else{
   const snapshot=capture.snapshots.find(value=>value.call===row.ordinal);
   if(snapshot)Object.assign(group,{snapshot,outputs:snapshot.outputs,occurrences:snapshot.occurrences,breps:snapshot.breps,complete:snapshot.complete});
  }
 }
 function count(name,module){
  const key=JSON.stringify([active.ordinal,name,module??null]);
  if(!counters.has(key)){const row={callback:active.ordinal,api:name,module,scope:DRIVE8_SELECTORS.includes(name)?'selector-counter-only':'retained-original-call',attempted:0,invoked:0,returned:0,threw:0,notInvoked:0};counters.set(key,row);capture.counters.push(row);}
  return counters.get(key);
 }
 function call(name,fn,args,module){
  if(!active||!active.invoked)throw failure('native-outside-callback',new Error('An invoked original callback is required.'));
  if(!DRIVE8_FUNCTIONS.includes(name))throw failure('unmapped-original-api',new Error('Only the sixteen original functions are admitted.'));
  if(typeof fn!=='function')throw failure('native-function-binding',new Error('The actual original function is required.'));
  const counter=count(name,module);counter.attempted++;const ordinal=invocation++;
  if(DRIVE8_SELECTORS.includes(name)){
   counter.invoked++;let value;
   try{value=Reflect.apply(fn,undefined,args);}catch(reason){counter.threw++;capture.selectorThrows.push({invocation:ordinal,callback:active.ordinal,api:name,module,reasonPresent:true,reason});throw reason;}
   counter.returned++;
   if(types.isPromise(value)){try{consume(value);}catch(reason){failure('selector-promise-handler',reason);}failure('selector-synchronous-result',new Error('Unsupported asynchronous selector result.'));}
   return value;
  }
  currentInvocation=ordinal;const index=capture.calls.length;
  try{return base.call(name,fn,args,module);}
  finally{
   const row=capture.calls[index];
   if(row){
    if(row.outcome==='returned'&&types.isPromise(row.value))try{consume(row.value);}catch(reason){failure('promise-handler',reason);}
    counter.invoked+=row.invoked?1:0;counter.returned+=row.outcome==='returned'?1:0;counter.threw+=row.outcome==='threw'?1:0;counter.notInvoked+=row.invoked?0:1;
    // bind marks its attempt BEFORE native descriptor reads; failed reads are never retried.
    bind(attempts.get(index),row);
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
