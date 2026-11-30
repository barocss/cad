// Observe only original imported calls and the admitted asynchronous binding; no CAD/provider import.
import assert from 'node:assert/strict';
import {types} from 'node:util';
import {createExactOwner} from './exact-owner.mjs';
export const MESH4_PRODUCERS=Object.freeze(['brepFromTriangles','readObj','readStl','evaluateCadPart']);
export const MESH4_REPORTS=Object.freeze(['brepMassProperties','checkBrep','massPropertiesOf','isMeshBrepError']);
export const MESH4_EXCHANGES=Object.freeze(['encodeBinaryStl','exportStep']);
const names=[...MESH4_PRODUCERS,...MESH4_REPORTS,...MESH4_EXCHANGES,'outputOf'];
const own=(value,key)=>{
  const descriptor=Object.getOwnPropertyDescriptor(value,key);
  assert.ok(descriptor&&Object.hasOwn(descriptor,'value'),'Own data field required: '+key);
  return descriptor.value;
};
const typed=Object.getPrototypeOf(Uint8Array.prototype);
const byteOffset=Object.getOwnPropertyDescriptor(typed,'byteOffset').get;
const byteLength=Object.getOwnPropertyDescriptor(typed,'byteLength').get;
const promiseThen=Promise.prototype.then;

export function createMesh4Owner({nativeAPI,onEvent}={}){
  let active,closed=false,facade;
  const attempts=new Map(),counters=new Map(),handledPromises=new WeakSet(),loaderTags=new WeakSet();
  function consumePromise(value){
    if(!handledPromises.has(value)){handledPromises.add(value);Reflect.apply(promiseThen,value,[undefined,()=>{}]);}
  }
  const base=createExactOwner({onEvent(phase,row){
    if(phase==='callback-before')active=row;
    if(phase==='callback-after')active=undefined;
    if(phase==='native-before'){
      if(MESH4_REPORTS.includes(row.name))capture.reportRows.push(row);
      if(MESH4_EXCHANGES.includes(row.name))capture.exchangeRows.push(row);
      if(MESH4_PRODUCERS.includes(row.name)){
        const attempt={ordinal:capture.producerAttempts.length,call:row.ordinal,callback:row.callback,
          api:row.name,module:row.module,callRow:row,bindingAttempted:false};
        capture.producerAttempts.push(attempt);attempts.set(row.ordinal,attempt);
      }
    }
    if(phase==='native-returned'){
      if(types.isPromise(row.value)){consumePromise(row.value);assert.fail('Original native calls must return synchronously.');}
      if(MESH4_PRODUCERS.includes(row.name))bind(attempts.get(row.ordinal),row,true);
      if(row.name==='encodeBinaryStl'){
        assert.ok(types.isUint8Array(row.value));
        row.binaryView={byteOffset:Reflect.apply(byteOffset,row.value,[]),byteLength:Reflect.apply(byteLength,row.value,[])};
      }
      if(row.name==='exportStep')assert.equal(typeof row.value,'string');
    }
    if(onEvent)return onEvent(phase,row);
  }}),capture=base.capture;
  Object.assign(capture,{producerAttempts:[],producerGroups:[],reportRows:[],exchangeRows:[],counters:[],
    selectorThrows:[],selectorValuesRetained:false,importBindings:[],
    observationScope:'ten original API args/results/errors; outputOf counters/throw references only; no private calls or added queries'});
  function failure(phase,reason){
    const tagged=new Error('Mesh4 observed import/lifecycle failed.',{cause:reason});
    loaderTags.add(tagged);capture.observationErrors.push({phase,reason,tagged});capture.nativePassed=false;
    return tagged;
  }
  function loaderEvent(phase,row){
    if(!onEvent)return;
    const value=onEvent(phase,row);
    if(types.isPromise(value)){consumePromise(value);throw Error('Import binding event hooks must finish synchronously.');}
  }
  async function importPublic(specifier){
    const row={ordinal:capture.importBindings.length,callback:active?.ordinal,specifier,
      outcome:'pending',namespaceImported:false,nativeInvoked:false};
    capture.importBindings.push(row);
    try{
      assert.ok(active&&active.invoked,'Import binding requires the active original callback.');
      assert.equal(specifier,'../dist/index.js');loaderEvent('import-before',row);
      if(!facade){
        const evaluate=own(nativeAPI,'evaluateCadPart');assert.equal(typeof evaluate,'function');
        facade=Object.freeze({evaluateCadPart(...args){return call('evaluateCadPart',evaluate,args,'../dist/index.js');}});
      }
      row.facade=facade;row.outcome='returned';loaderEvent('import-returned',row);return facade;
    }catch(reason){row.outcome='failed';row.reasonPresent=true;row.reason=reason;throw failure('import-binding',reason);}
  }
  function bind(attempt,row,inspect){
    if(row.outcome!=='returned')return;
    if(!attempt.group){
      const kind=row.name==='evaluateCadPart'?'model':row.name==='brepFromTriangles'?'brep':'mesh';
      attempt.group={ordinal:capture.producerGroups.length,attempt:attempt.ordinal,call:row.ordinal,
        callback:row.callback,api:row.name,module:row.module,result:row.value,kind,complete:false};
      capture.producerGroups.push(attempt.group);
    }
    const group=attempt.group;
    if(group.kind==='model'){
      const snapshot=capture.snapshots.find(value=>value.call===row.ordinal);
      if(snapshot)Object.assign(group,{snapshot,outputs:snapshot.outputs,occurrences:snapshot.occurrences,
        breps:snapshot.breps,complete:snapshot.complete});
    }else if(inspect&&!attempt.bindingAttempted){
      attempt.bindingAttempted=true;
      if(group.kind==='brep'){
        group.breps=[row.value];assert.ok(row.value!==null&&typeof row.value==='object'&&!Array.isArray(row.value));
      }else if(row.name==='readObj'){
        group.meshKind='indexed';group.positions=own(row.value,'positions');group.indices=own(row.value,'indices');
      }else{
        group.meshKind='soup';group.positions=row.value;group.indices=null;
        assert.ok(types.isFloat64Array(row.value),'Original readStl must return its actual Float64Array.');
      }
      group.complete=true;
    }
  }
  function count(name,module){
    const key=JSON.stringify([active.ordinal,name,module??null]);
    if(!counters.has(key)){
      const row={callback:active.ordinal,api:name,module,scope:name==='outputOf'?'selector-counter-only':'retained-original-call',
        attempted:0,invoked:0,returned:0,threw:0,notInvoked:0};
      counters.set(key,row);capture.counters.push(row);
    }
    return counters.get(key);
  }
  function call(name,fn,args,module){
    if(!active||!active.invoked)throw failure('native-outside-callback',new Error('Native calls require the active original callback.'));
    if(!names.includes(name))throw failure('unmapped-original-api',new Error('An explicit original API role is required.'));
    const counter=count(name,module);counter.attempted++;
    if(name==='outputOf'){
      counter.invoked++;let value;
      try{value=Reflect.apply(fn,undefined,args);}catch(reason){counter.threw++;capture.selectorThrows.push({callback:active.ordinal,api:name,module,reasonPresent:true,reason});throw reason;}
      counter.returned++;
      if(types.isPromise(value)){
        try{consumePromise(value);}catch(reason){capture.observationErrors.push({phase:'selector-promise-handler',reason});}
        capture.observationErrors.push({phase:'selector-synchronous-result',reason:new Error('Native selector returned a Promise.')});
      }
      return value;
    }
    const index=capture.calls.length;
    try{return base.call(name,fn,args,module);}
    finally{
      const row=capture.calls[index];
      if(row){
        if(row.outcome==='returned'&&types.isPromise(row.value))try{consumePromise(row.value);}catch(reason){capture.observationErrors.push({phase:'returned-promise-handler',reason});}
        counter.invoked+=row.invoked?1:0;counter.returned+=row.outcome==='returned'?1:0;
        counter.threw+=row.outcome==='threw'?1:0;counter.notInvoked+=row.invoked?0:1;
        const attempt=attempts.get(index);if(attempt)bind(attempt,row,false);
      }else counter.notInvoked++;
    }
  }
  return{capture,call,importPublic,markNotInvoked:base.markNotInvoked,
    test(name,callback){
      if(closed)throw failure('late-registration',new Error('Original registration is already closed.'));
      return base.test(name,callback);
    },
    async runCallbacks(expected){
      closed=true;await base.runCallbacks(expected);
      // Refine only this facade's own tagged observer Errors; never compare primitive native reasons.
      for(const row of capture.callbacks)if(row.rejected&&loaderTags.has(row.reason))row.originalFailed=false;
      return capture;
    },
  };
}
