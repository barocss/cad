// Actual references only. This module imports no CAD, fixture generator or projector.
import assert from 'node:assert/strict';
const own=(value,key)=>{const d=Object.getOwnPropertyDescriptor(value,key);assert.ok(d&&Object.hasOwn(d,'value'));return d.value;};
export function createSweepOwner(){
 let registration,ran=false;const observationFailures=new WeakSet();
 const capture={calls:[],snapshots:[],outputs:[],breps:[],observerErrors:[],callbackInvoked:false,callbackSettled:false,callbackReasonPresent:false,originalFailed:false,deferredReasonPresent:false,nativePassed:false};
 const observe=fn=>{try{return fn();}catch(reason){capture.observerErrors.push(reason);const tagged=new Error('Sweep observation failed.',{cause:reason});observationFailures.add(tagged);throw tagged;}};
 const owner={inspect:()=>capture,test(name,callback){assert.equal(registration,undefined);registration={name,callback};},
 call(name,fn,args){const row={name,args,invoked:true,outcome:'pending'};capture.calls.push(row);let value;try{value=Reflect.apply(fn,undefined,args);}catch(reason){row.outcome='threw';row.reason=reason;throw reason;}row.outcome='returned';row.value=value;
  if(name==='evaluateCadPart')observe(()=>{const snapshot={snapshot:value,outputs:undefined,complete:false};capture.snapshots.push(snapshot);snapshot.outputs=own(value,'outputs');assert.ok(Array.isArray(snapshot.outputs));for(let i=0;i<snapshot.outputs.length;i++){const output=own(snapshot.outputs,String(i));capture.outputs.push(output);capture.breps.push(own(output,'brep'));}snapshot.complete=true;});return value;
 },
 async run(){assert.equal(ran,false);assert.ok(registration);ran=true;capture.callbackInvoked=true;try{await registration.callback();}catch(reason){capture.callbackReasonPresent=true;capture.callbackReason=reason;capture.originalFailed=!observationFailures.has(reason);}finally{capture.callbackSettled=true;}
  if(!capture.callbackReasonPresent)try{assert.deepEqual(capture.calls.map(row=>row.name),['evaluateCadPart','checkBrep','massPropertiesOf']);assert.ok(capture.calls.every(row=>row.outcome==='returned'));assert.equal(capture.snapshots.length,1);assert.equal(capture.snapshots[0].complete,true);assert.ok(capture.outputs.length>0);assert.deepEqual(capture.observerErrors,[]);assert.equal(capture.calls[1].args[0],own(capture.outputs[0],'brep'));assert.equal(capture.calls[2].args[0],capture.outputs[0]);assert.equal(own(capture.outputs[0],'id'),'w');capture.nativePassed=true;}catch(reason){capture.deferredReasonPresent=true;capture.deferredReason=reason;}
  return capture;
 }};return owner;
}
