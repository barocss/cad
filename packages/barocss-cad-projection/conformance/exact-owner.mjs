// Generic actual-reference owner. No CAD, parser, fixture or renderer import.
import assert from 'node:assert/strict';
import {types} from 'node:util';
const own=(value,key)=>{const descriptor=Object.getOwnPropertyDescriptor(value,key);assert.ok(descriptor&&Object.hasOwn(descriptor,'value'));return descriptor.value;};
export function createExactOwner({onEvent}={}){
 const queue=[],transportTags=new WeakSet();let active,ran=false,registrationClosed=false;
 const capture={registered:[],callbacks:[],calls:[],snapshots:[],outputs:[],observationErrors:[],lifecycleErrors:[],sourceBefore:undefined,sourceAfter:undefined,initialized:false,callbacksSettled:false,cleanupPassed:false,nativePassed:false};
 function observe(phase,fn){try{return fn();}catch(reason){const tagged=new Error('Exact sweep passive observation failed.',{cause:reason});transportTags.add(tagged);capture.observationErrors.push({phase,reason,tagged});throw tagged;}}
 function event(phase,value){if(onEvent)observe(phase,()=>{const result=onEvent(phase,value);if(types.isPromise(result)){Promise.prototype.then.call(result,undefined,()=>{});throw Error('Contemporaneous event hooks must finish synchronously.');}});}
 const owner={capture,test(name,callback){assert.equal(registrationClosed,false);assert.equal(typeof name,'string');assert.equal(typeof callback,'function');const row={ordinal:queue.length,name,callback};queue.push(row);capture.registered.push(row);event('registered',row);},
 call(name,fn,args,module){assert.ok(active,'Native calls must belong to an original callback.');const row={ordinal:capture.calls.length,callback:active.ordinal,name,module,args,invoked:false,outcome:'not-invoked'};capture.calls.push(row);event('native-before',row);assert.equal(typeof fn,'function');row.invoked=true;
  let value;try{value=Reflect.apply(fn,undefined,args);}catch(reason){row.outcome='threw';row.reasonPresent=true;row.reason=reason;try{event('native-threw',row);}catch{}throw reason;}
  row.outcome='returned';row.value=value;
  observe('native-return-observation',()=>{
   if(['evaluateCadPart','reevaluate','loadCadPart'].includes(name)){
    const snapshot={ordinal:capture.snapshots.length,call:row.ordinal,callback:active.ordinal,api:name,snapshot:value,outputs:undefined,occurrences:[],breps:[],complete:false};capture.snapshots.push(snapshot);snapshot.outputs=own(value,'outputs');assert.ok(Array.isArray(snapshot.outputs));
    const length=own(snapshot.outputs,'length');assert.ok(Number.isInteger(length)&&length>=0);for(let index=0;index<length;index++){const output=own(snapshot.outputs,String(index)),occurrence={snapshot:snapshot.ordinal,index,output,brep:undefined};snapshot.occurrences.push(occurrence);capture.outputs.push(occurrence);occurrence.brep=own(output,'brep');snapshot.breps.push(occurrence.brep);}snapshot.complete=true;
   }
  });event('native-returned',row);return value;
 },
 markNotInvoked(expectedRegistrations,reason){capture.notInvoked=Array.from({length:expectedRegistrations},(_,ordinal)=>({ordinal,name:queue[ordinal]?.name??null,registered:ordinal<queue.length,invoked:false,reasonPresent:true,reason}));},
 async runCallbacks(expectedRegistrations){assert.equal(ran,false);ran=true;registrationClosed=true;assert.equal(queue.length,expectedRegistrations);capture.initialized=true;
  for(const registered of queue){const row={ordinal:registered.ordinal,name:registered.name,invoked:false,settled:false,rejected:false,reasonPresent:false,resolutionPresent:false,originalFailed:false};capture.callbacks.push(row);active=row;
   try{event('callback-before',row);row.invoked=true;row.resolution=await Reflect.apply(registered.callback,undefined,[]);row.resolutionPresent=true;}catch(reason){row.rejected=true;row.reasonPresent=true;row.reason=reason;row.originalFailed=!transportTags.has(reason);}finally{row.settled=true;active=undefined;try{event('callback-after',row);}catch{}}
  }
  capture.callbacksSettled=true;return capture;
 }};return owner;
}
