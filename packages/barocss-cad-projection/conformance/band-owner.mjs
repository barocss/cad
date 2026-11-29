// Producer-only observation. The exact owner supplies registration and error tagging unchanged.
import assert from 'node:assert/strict';
import {createExactOwner} from './exact-owner.mjs';
export const BAND_PRODUCER_NAMES=Object.freeze(['evaluateCadPart','bandSurface']);
export const BAND_REPORT_QUERY_NAMES=Object.freeze(['checkBrep','surfaceAreaOf']);
export const BAND_QUERY_NAMES=Object.freeze(['evaluateCurve','evaluateSurface','outputOf','evaluateSurfaceD1']);
const own=(value,key)=>{const descriptor=Object.getOwnPropertyDescriptor(value,key);assert.ok(descriptor&&Object.hasOwn(descriptor,'value'),'An own data descriptor is required: '+key);return descriptor.value;};
export function createBandOwner({onEvent}={}){
 let active;
 const attemptsByCall=new Map(),counterRows=new Map();
 const base=createExactOwner({onEvent(phase,row){
  if(phase==='callback-before')active=row;
  if(phase==='callback-after')active=undefined;
  if(phase==='native-before'&&BAND_REPORT_QUERY_NAMES.includes(row.name))capture.reportQueries.push(row);
  if(phase==='native-before'&&BAND_PRODUCER_NAMES.includes(row.name)){
   const attempt={ordinal:capture.producerAttempts.length,call:row.ordinal,callback:row.callback,api:row.name,module:row.module,callRow:row,bindingAttempted:false,returnedEvent:false};
   capture.producerAttempts.push(attempt);attemptsByCall.set(row.ordinal,attempt);
  }
  if(phase==='native-returned'&&BAND_PRODUCER_NAMES.includes(row.name)){
   const attempt=attemptsByCall.get(row.ordinal);attempt.returnedEvent=true;bindReturned(attempt,row,true);
  }
  if(onEvent)return onEvent(phase,row);
 }});
 const capture=base.capture;
 Object.assign(capture,{observationScope:'producer-and-original-report-records-other-query-counters-and-throw-references-only',producerAttempts:[],producerGroups:[],reportQueries:[],counters:[],queryThrows:[],counterOnlyQueriesHaveArgumentOrResultRecords:false});
 function counter(name,module){
  const key=JSON.stringify([active.ordinal,name,module??null]);let row=counterRows.get(key);
  if(!row){row={callback:active.ordinal,api:name,module,scope:BAND_PRODUCER_NAMES.includes(name)?'producer':BAND_REPORT_QUERY_NAMES.includes(name)?'report-query':'query-counter-only',attempted:0,invoked:0,returned:0,threw:0,notInvoked:0};counterRows.set(key,row);capture.counters.push(row);}return row;
 }
 function bindReturned(attempt,row,reflectDirect){
  if(row.outcome!=='returned')return;
  if(!attempt.group){attempt.group={ordinal:capture.producerGroups.length,attempt:attempt.ordinal,call:row.ordinal,callback:row.callback,api:row.name,module:row.module,kind:row.name==='evaluateCadPart'?'part':'directBandResult',result:row.value,breps:[],complete:false};capture.producerGroups.push(attempt.group);}
  const group=attempt.group;
  if(row.name==='evaluateCadPart'){
   const snapshot=capture.snapshots.find(value=>value.call===row.ordinal);
   if(snapshot){group.snapshot=snapshot;group.outputs=snapshot.outputs;group.occurrences=snapshot.occurrences;group.breps=snapshot.breps;group.complete=snapshot.complete;}
  }else if(reflectDirect&&!attempt.bindingAttempted){
   // Keep the exact result even when the descriptor observation fails. Never retry it in finally.
   attempt.bindingAttempted=true;group.brep=own(row.value,'brep');group.breps.push(group.brep);group.complete=true;
  }
 }
 function call(name,fn,args,module){
  assert.ok(active&&active.invoked,'Native calls must belong to an invoked original callback.');
  assert.ok(BAND_PRODUCER_NAMES.includes(name)||BAND_REPORT_QUERY_NAMES.includes(name)||BAND_QUERY_NAMES.includes(name),'Map every original imported API explicitly.');
  const counts=counter(name,module);counts.attempted++;
  if(BAND_QUERY_NAMES.includes(name)){
   counts.invoked++;
   try{const value=Reflect.apply(fn,undefined,args);counts.returned++;return value;}
   catch(reason){counts.threw++;capture.queryThrows.push({callback:active.ordinal,api:name,module,reasonPresent:true,reason});throw reason;}
  }
  const ordinal=capture.calls.length;
  try{return base.call(name,fn,args,module);}
  finally{
   // Only base-owned rows/arrays are read here. No native reflection and no replacement of a primary throw.
   const row=capture.calls[ordinal];
   if(row){counts.invoked+=row.invoked?1:0;counts.returned+=row.outcome==='returned'?1:0;counts.threw+=row.outcome==='threw'?1:0;counts.notInvoked+=row.invoked?0:1;const attempt=attemptsByCall.get(ordinal);if(attempt)bindReturned(attempt,row,false);if(BAND_REPORT_QUERY_NAMES.includes(name)&&row.outcome==='threw')capture.queryThrows.push({callback:row.callback,api:name,module,reasonPresent:true,reason:row.reason});}
   else counts.notInvoked++;
  }
 }
 return{capture,test:base.test,call,markNotInvoked:base.markNotInvoked,runCallbacks:base.runCallbacks};
}
