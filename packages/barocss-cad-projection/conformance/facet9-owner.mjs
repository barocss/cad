// Original imported API observation only. No native dependency, new query or geometry reconstruction.
import assert from 'node:assert/strict';
import {types} from 'node:util';
import {createExactOwner} from './exact-owner.mjs';
export const FACET9_MODELS=Object.freeze(['evaluateCadPart','reevaluate']);
export const FACET9_DIRECT=Object.freeze(['facetBrepFromTriangles','brepFromTriangles','transformBrep','importStep']);
export const FACET9_ARRAYS=Object.freeze(['facetBrepsFromTriangles']);
export const FACET9_MESHES=Object.freeze(['readObj','tessellateBrep']);
export const FACET9_PRODUCERS=Object.freeze([...FACET9_MODELS,...FACET9_DIRECT,...FACET9_ARRAYS,...FACET9_MESHES]);
export const FACET9_REPORTS=Object.freeze(['facetPieces','classifyPointInFacets','brepMassProperties','brepSurfaceArea','faceGeometry','facetArea','massPropertiesOf','checkBrep','checkOutput','isMeshBrepError']);
export const FACET9_EXCHANGES=Object.freeze(['exportStep','saveCadPart']);
export const FACET9_SELECTORS=Object.freeze(['outputOf']);
const all=[...FACET9_PRODUCERS,...FACET9_REPORTS,...FACET9_EXCHANGES,...FACET9_SELECTORS];
const own=(value,key,optional=false)=>{const d=Object.getOwnPropertyDescriptor(value,key);if(optional&&!d)return undefined;assert.ok(d&&Object.hasOwn(d,'value'),'Own data field required: '+key);return d.value;};
export function createFacet9Owner({onEvent}={}){
 let active,invocation=0,currentInvocation,registrationClosed=false;
 const attempts=new Map(),counters=new Map(),handledPromises=new WeakSet(),preflightTags=new WeakSet();
 function handleUnexpectedPromise(value){
  if(!handledPromises.has(value)){handledPromises.add(value);Promise.prototype.then.call(value,undefined,()=>{});}
 }
 const base=createExactOwner({onEvent(phase,row){
  if(phase==='callback-before')active=row;if(phase==='callback-after')active=undefined;
  if(phase==='native-before'){
   row.invocation=currentInvocation;
   if(FACET9_REPORTS.includes(row.name))capture.reportRows.push(row);
   if(FACET9_EXCHANGES.includes(row.name))capture.exchangeRows.push(row);
   if(FACET9_PRODUCERS.includes(row.name)){const a={ordinal:capture.producerAttempts.length,invocation:currentInvocation,call:row.ordinal,callback:row.callback,api:row.name,module:row.module,callRow:row,bindingAttempted:false};capture.producerAttempts.push(a);attempts.set(row.ordinal,a);}
  }
  if(phase==='native-returned'){
   if(types.isPromise(row.value)){handleUnexpectedPromise(row.value);assert.fail('Original imported functions must return synchronously.');}
   if(FACET9_PRODUCERS.includes(row.name))bind(attempts.get(row.ordinal),row,true);
   if(FACET9_EXCHANGES.includes(row.name))assert.equal(typeof row.value,'string');
  }
  if(onEvent)return onEvent(phase,row);
 }}),capture=base.capture;
 Object.assign(capture,{producerAttempts:[],producerGroups:[],reportRows:[],exchangeRows:[],constantBindings:[],counters:[],selectorThrows:[],selectorValuesRetained:false,observationScope:'all producer/report/classifier/exchange original args/results; outputOf-counter-and-throw-only; own data only; no getter/prototype/private state trace'});
 // These facade-owned failures occur before shared native transport. Record them even when caught.
 function preflightFailure(phase,reason){
  const tagged=new Error('Facet9 passive preflight failed.',{cause:reason});
  preflightTags.add(tagged);capture.observationErrors.push({phase,reason,tagged});
  capture.nativePassed=false;return tagged;
 }
 function counts(name,module){const key=JSON.stringify([active.ordinal,name,module??null]);if(!counters.has(key)){const r={callback:active.ordinal,api:name,module,scope:FACET9_SELECTORS.includes(name)?'selector-counter-only':'retained-original-call',attempted:0,invoked:0,returned:0,threw:0,notInvoked:0};counters.set(key,r);capture.counters.push(r);}return counters.get(key);}
 function bind(attempt,row,reflectMesh){
  if(row.outcome!=='returned')return;
  if(!attempt.group){attempt.group={ordinal:capture.producerGroups.length,attempt:attempt.ordinal,invocation:attempt.invocation,call:row.ordinal,callback:row.callback,api:row.name,module:row.module,result:row.value,kind:FACET9_MODELS.includes(row.name)?'model':FACET9_MESHES.includes(row.name)?'mesh':FACET9_ARRAYS.includes(row.name)?'breps':'brep',complete:false};capture.producerGroups.push(attempt.group);}
  const group=attempt.group;
  if(group.kind==='model'){const snapshot=capture.snapshots.find(s=>s.call===row.ordinal);if(snapshot){group.snapshot=snapshot;group.outputs=snapshot.outputs;group.occurrences=snapshot.occurrences;group.breps=snapshot.breps;group.complete=snapshot.complete;}}
  else if(reflectMesh&&!attempt.bindingAttempted){
   attempt.bindingAttempted=true;
   if(group.kind==='mesh'){
    group.positions=own(row.value,'positions');group.indices=own(row.value,'indices');
    for(const key of ['normals','faces','edges'])group[key]=own(row.value,key,true);
   }else if(group.kind==='brep'){
    group.breps=[row.value];
    assert.ok(row.value!==null&&typeof row.value==='object'&&!Array.isArray(row.value),'Actual original BRep required.');
   }else{
    // Keep the raw array before any descriptor. Each occurrence exists before its element read.
    group.occurrences=[];group.breps=[];
    assert.ok(Array.isArray(row.value),'Actual original ordered BRep array required.');
    const length=own(row.value,'length');group.length=length;
    assert.ok(Number.isInteger(length)&&length>=0);
    for(let index=0;index<length;index++){
     const occurrence={index};group.occurrences.push(occurrence);
     occurrence.brep=own(row.value,String(index));group.breps.push(occurrence.brep);
     assert.ok(occurrence.brep!==null&&typeof occurrence.brep==='object'&&!Array.isArray(occurrence.brep),'Actual original BRep element required.');
    }
   }
   group.complete=true;
  }
 }
 function call(name,fn,args,module){
  if(!active||!active.invoked)throw preflightFailure('outside-active-callback',new Error('Native calls require an invoked original callback.'));
  if(!all.includes(name))throw preflightFailure('unmapped-original-api',new Error('Explicit original API mapping required.'));
  const c=counts(name,module);c.attempted++;const ordinal=invocation++;
  if(FACET9_SELECTORS.includes(name)){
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
 return{capture,call,markNotInvoked:base.markNotInvoked,
  test(name,callback){
   if(registrationClosed)throw preflightFailure('late-registration',new Error('Original registration is closed.'));
   return base.test(name,callback);
  },
  async runCallbacks(expected){
   registrationClosed=true;
   // Preserve the shared return object and any primary rejection; refine only our own tagged objects.
   const result=await base.runCallbacks(expected);
   for(const row of capture.callbacks)if(row.rejected&&preflightTags.has(row.reason))row.originalFailed=false;
   return result;
  },
 };
}
