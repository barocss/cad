// Test-only observer. Native values are actual references, never rehydrated inputs.
import assert from 'node:assert/strict';
const sourceNames=['cylinder','holed-box','frustum','sphere','pocketed-cylinder','extruded-bspline-side','revolved-bspline-profile'];
const order=[...Array.from({length:7},()=>['importStep','checkBrep','brepMassProperties','brepMassProperties','exportStep','importStep','checkBrep']).flat(),'evaluateCadPart','checkBrep','massPropertiesOf','evaluateCadPart','checkBrep','massPropertiesOf','massPropertiesOf','evaluateCadPart','massPropertiesOf','massPropertiesOf','evaluateCadPart','importStep','importStep'];
const own=(value,key)=>{const d=Object.getOwnPropertyDescriptor(value,key);assert.ok(d&&Object.hasOwn(d,'value'));return d.value;};
export function createStepOwner(){
 let registration,ran=false;const observationFailures=new WeakSet();
 const capture={calls:[],imports:[],snapshots:[],allOutputs:[],producers:[],inputTexts:[],exportTexts:[],observerErrors:[],batches:[],callbackInvoked:false,callbackSettled:false,callbackRejected:false,callbackReasonPresent:false,originalFailed:false,deferredReasonPresent:false,nativePassed:false,qualification:'UNQUALIFIED_OUTSIDE_THE_ORIGINAL_NATIVE_ASSERTIONS'};
 const {calls,imports,snapshots,allOutputs,producers,inputTexts,exportTexts,observerErrors}=capture;
 const observer=fn=>{try{return fn();}catch(reason){observerErrors.push(reason);const tagged=new Error('STEP capture observation failed.',{cause:reason});observationFailures.add(tagged);throw tagged;}};
 const owner={
  inspect:()=>capture,
  test(name,callback){assert.equal(registration,undefined);registration={name,callback};},
  produce(name,fn,args){const value=Reflect.apply(fn,undefined,args);observer(()=>{assert.equal(typeof value,'string');producers.push({name,text:value});});return value;},
  call(name,fn,args){
   const row={ordinal:calls.length+1,name,args,invoked:false,outcome:'not-invoked'};calls.push(row);
   observer(()=>{if(name==='importStep')inputTexts.push(args[0]);if(name==='evaluateCadPart')for(const feature of own(args[0],'features'))if(own(feature,'kind')==='import')inputTexts.push(own(feature,'step'));});
   let value;row.invoked=true;try{value=Reflect.apply(fn,undefined,args);}catch(reason){row.outcome='threw';row.reason=reason;throw reason;}
   row.outcome='returned';row.value=value;
   observer(()=>{
    if(name==='importStep')imports.push(value);
    if(name==='exportStep')exportTexts.push(value);
    if(name==='evaluateCadPart'){
     const snapshot={snapshot:value,outputs:undefined,breps:[],complete:false};snapshots.push(snapshot);snapshot.outputs=own(value,'outputs');assert.ok(Array.isArray(snapshot.outputs));
     for(let i=0;i<snapshot.outputs.length;i++){const output=own(snapshot.outputs,String(i));allOutputs.push(output);snapshot.breps.push(own(output,'brep'));}snapshot.complete=true;
    }
   });return value;
  },
  async run(){
   assert.equal(ran,false);assert.ok(registration);ran=true;capture.callbackInvoked=true;
   try{await registration.callback();}catch(reason){capture.callbackRejected=true;capture.callbackReasonPresent=true;capture.callbackReason=reason;capture.originalFailed=!observationFailures.has(reason);}finally{capture.callbackSettled=true;}
   // Every actual value remains reachable even if the original callback or deferred checks fail.
   capture.batches=imports.map((brep,index)=>({id:sourceNames[Math.floor(index/2)]+'/'+(index%2?'roundtrip':'direct'),breps:[brep]}));
   for(const [index,row]of snapshots.entries())capture.batches.push({id:['holed-chain','rim-chain','chamfered-chain'][index],breps:row.breps,snapshot:row.snapshot,outputs:row.outputs,complete:row.complete});
   if(!capture.callbackRejected)try{
    assert.deepEqual(calls.map(row=>row.name),order);assert.equal(calls.length,62);assert.ok(calls.every(row=>row.invoked));assert.deepEqual(calls.map(row=>row.outcome),[...Array(59).fill('returned'),...Array(3).fill('threw')]);
    assert.equal(imports.length,14);assert.equal(snapshots.length,3);assert.ok(allOutputs.length>=3);assert.ok(snapshots.every(row=>row.complete));assert.equal(producers.length,13);assert.equal(inputTexts.length,20);assert.equal(exportTexts.length,7);assert.deepEqual(observerErrors,[]);
    for(const row of calls){if(['checkBrep','brepMassProperties','exportStep'].includes(row.name))assert.ok(imports.includes(row.args[0])||allOutputs.some(output=>own(output,'brep')===row.args[0]));if(row.name==='massPropertiesOf')assert.ok(allOutputs.includes(row.args[0]));if(row.name==='exportStep'){const next=calls[row.ordinal];assert.equal(next.name,'importStep');assert.equal(row.value,next.args[0]);}}
    assert.equal(capture.batches.length,17);capture.nativePassed=true;
   }catch(reason){capture.deferredReasonPresent=true;capture.deferredReason=reason;}
   return capture;
  }
 };return owner;
}
