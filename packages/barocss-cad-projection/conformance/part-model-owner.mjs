// Original imported API observation only. No native dependency, new query or geometry reconstruction.
import assert from 'node:assert/strict';
import {types} from 'node:util';
import {createExactOwner} from './exact-owner.mjs';
export const PART_MODEL_PRODUCERS=Object.freeze(['evaluateCadPart','reevaluate','loadCadPart','tessellateBrep']);
export const PART_MODEL_REPORTS=Object.freeze(['checkBrep','checkOutput','massPropertiesOf','brepMassProperties']);
export const PART_MODEL_EXCHANGES=Object.freeze(['saveCadPart','exportStl']);
export const PART_MODEL_FACTORIES=Object.freeze(['emptyCadPart']);
export const PART_MODEL_SELECTORS=Object.freeze(['outputOf']);
const all=[...PART_MODEL_PRODUCERS,...PART_MODEL_REPORTS,...PART_MODEL_EXCHANGES,...PART_MODEL_FACTORIES,...PART_MODEL_SELECTORS];
const own=(value,key,optional=false)=>{const d=Object.getOwnPropertyDescriptor(value,key);if(optional&&!d)return undefined;assert.ok(d&&Object.hasOwn(d,'value'),'Own data field required: '+key);return d.value;};
// Fixed builtin typed-view intrinsics; no lookup through an original value's prototype/provider.
const typed=Object.getPrototypeOf(Uint8Array.prototype),offset=Object.getOwnPropertyDescriptor(typed,'byteOffset').get,length=Object.getOwnPropertyDescriptor(typed,'byteLength').get;
export function createPartModelOwner({onEvent}={}){
 let active,invocation=0,currentInvocation;
 const attempts=new Map(),counters=new Map(),handledPromises=new WeakSet();
 function handleUnexpectedPromise(value){
  if(!handledPromises.has(value)){handledPromises.add(value);Promise.prototype.then.call(value,undefined,()=>{});}
 }
 const base=createExactOwner({onEvent(phase,row){
  if(phase==='callback-before')active=row;if(phase==='callback-after')active=undefined;
  if(phase==='native-before'){
   row.invocation=currentInvocation;
   if(PART_MODEL_REPORTS.includes(row.name))capture.reportRows.push(row);
   if(PART_MODEL_EXCHANGES.includes(row.name))capture.exchangeRows.push(row);
   if(PART_MODEL_FACTORIES.includes(row.name))capture.factoryRows.push(row);
   if(PART_MODEL_PRODUCERS.includes(row.name)){const a={ordinal:capture.producerAttempts.length,invocation:currentInvocation,call:row.ordinal,callback:row.callback,api:row.name,module:row.module,callRow:row,bindingAttempted:false};capture.producerAttempts.push(a);attempts.set(row.ordinal,a);}
  }
  if(phase==='native-returned'){
   if(types.isPromise(row.value)){handleUnexpectedPromise(row.value);assert.fail('Original imported functions must return synchronously.');}
   if(PART_MODEL_PRODUCERS.includes(row.name))bind(attempts.get(row.ordinal),row,true);
   if(row.name==='exportStl'){assert.ok(types.isUint8Array(row.value));row.binaryView={byteOffset:Reflect.apply(offset,row.value,[]),byteLength:Reflect.apply(length,row.value,[])};}
   if(row.name==='saveCadPart')assert.equal(typeof row.value,'string');
  }
  if(onEvent)return onEvent(phase,row);
 }}),capture=base.capture;
 Object.assign(capture,{producerAttempts:[],producerGroups:[],reportRows:[],exchangeRows:[],factoryRows:[],counters:[],selectorThrows:[],selectorValuesRetained:false,observationScope:'eleven-original-API-args-results; outputOf-counter-and-throw-only; no private native call trace'});
 function counts(name,module){const key=JSON.stringify([active.ordinal,name,module??null]);if(!counters.has(key)){const r={callback:active.ordinal,api:name,module,scope:PART_MODEL_SELECTORS.includes(name)?'selector-counter-only':'retained-original-call',attempted:0,invoked:0,returned:0,threw:0,notInvoked:0};counters.set(key,r);capture.counters.push(r);}return counters.get(key);}
 function bind(attempt,row,reflectMesh){
  if(row.outcome!=='returned')return;
  if(!attempt.group){attempt.group={ordinal:capture.producerGroups.length,attempt:attempt.ordinal,invocation:attempt.invocation,call:row.ordinal,callback:row.callback,api:row.name,module:row.module,result:row.value,kind:row.name==='tessellateBrep'?'mesh':'model',complete:false};capture.producerGroups.push(attempt.group);}
  const group=attempt.group;
  if(group.kind==='model'){const snapshot=capture.snapshots.find(s=>s.call===row.ordinal);if(snapshot){group.snapshot=snapshot;group.outputs=snapshot.outputs;group.occurrences=snapshot.occurrences;group.breps=snapshot.breps;group.complete=snapshot.complete;}}
  else if(reflectMesh&&!attempt.bindingAttempted){attempt.bindingAttempted=true;group.positions=own(row.value,'positions');group.indices=own(row.value,'indices');for(const key of ['normals','faces','edges'])group[key]=own(row.value,key,true);group.complete=true;}
 }
 function call(name,fn,args,module){
  assert.ok(active&&active.invoked);assert.ok(all.includes(name),'Explicit original API mapping required.');const c=counts(name,module);c.attempted++;const ordinal=invocation++;
  if(PART_MODEL_SELECTORS.includes(name)){
   c.invoked++;let value;
   try{value=Reflect.apply(fn,undefined,args);}catch(reason){c.threw++;capture.selectorThrows.push({invocation:ordinal,callback:active.ordinal,api:name,module,reasonPresent:true,reason});throw reason;}
   c.returned++;
   if(types.isPromise(value)){
    try{handleUnexpectedPromise(value);}catch(reason){capture.observationErrors.push({phase:'selector-promise-handler',reason});}
    capture.observationErrors.push({phase:'selector-synchronous-result',reason:new Error('Selector returned a Promise; unsupported observation.')});
   }
   return value;
  }
  currentInvocation=ordinal;const index=capture.calls.length;
  try{return base.call(name,fn,args,module);}finally{
   // Reconcile only already-owned rows; never reread a failed native descriptor or replace a primary reason.
   const row=capture.calls[index];if(row){if(row.outcome==='returned'&&types.isPromise(row.value))try{handleUnexpectedPromise(row.value);}catch(reason){capture.observationErrors.push({phase:'returned-promise-handler',reason});}c.invoked+=row.invoked?1:0;c.returned+=row.outcome==='returned'?1:0;c.threw+=row.outcome==='threw'?1:0;c.notInvoked+=row.invoked?0:1;const a=attempts.get(index);if(a)bind(a,row,false);}else c.notInvoked++;
  }
 }
 return{capture,test:base.test,call,markNotInvoked:base.markNotInvoked,runCallbacks:base.runCallbacks};
}
