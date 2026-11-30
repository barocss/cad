// Observe only original imported calls and the admitted asynchronous binding; no CAD/provider import.
import assert from 'node:assert/strict';
import {types} from 'node:util';
import {createExactOwner} from './exact-owner.mjs';
export const SUBD14_PRODUCERS=Object.freeze(['subdBrep','importStep','evaluateCadPart','tessellateBrep','tessellateBrepWithParameters','buildSubd']);
export const SUBD14_REPORTS=Object.freeze(['subdReport','checkBrep','brepMassProperties','brepSurfaceArea','checkOutput','massPropertiesOf','evaluateSurface','evaluateSurfaceD1','openEdges']);
export const SUBD14_EXCHANGES=Object.freeze(['exportStep']);
const names=[...SUBD14_PRODUCERS,...SUBD14_REPORTS,...SUBD14_EXCHANGES,'readFileSync','outputOf'];
const own=(value,key)=>{
  const descriptor=Object.getOwnPropertyDescriptor(value,key);
  assert.ok(descriptor&&Object.hasOwn(descriptor,'value'),'Own data field required: '+key);
  return descriptor.value;
};

function arrayValues(value){assert.ok(Array.isArray(value));const length=own(value,'length');assert.ok(Number.isSafeInteger(length)&&length>=0);const out=[];for(let i=0;i<length;i++)out.push(own(value,String(i)));return out;}
export function subd14MeshPolicy(brep){
 const bodies=arrayValues(own(brep,'bodies')),shells=arrayValues(own(brep,'shells'));
 assert.ok(bodies.length>0&&shells.length>0);
 const kinds=new Set(),used=new Set(),rows=[];
 for(const body of bodies){const kind=own(body,'kind'),id=own(body,'id');assert.equal(typeof id,'string');assert.ok(id.length>0);assert.ok(kind==='solid'||kind==='sheet');kinds.add(kind);
  const ids=arrayValues(own(body,'shells'));assert.ok(ids.length>0);const bound=[];
  for(const shellId of ids){assert.equal(typeof shellId,'string');assert.ok(!used.has(shellId));used.add(shellId);
   const matches=shells.filter(shell=>own(shell,'id')===shellId);assert.equal(matches.length,1);
   const shell=matches[0],closed=own(shell,'closed');assert.equal(own(shell,'body'),id);assert.equal(typeof closed,'boolean');
   if(kind==='solid')assert.equal(closed,true,'A solid requires closed source shells.');bound.push({shell,shellId,closed});
  }rows.push({body,id,kind,shells:bound});
 }
 assert.equal(kinds.size,1,'Mixed sheet/solid mesh policy is deliberately not admitted.');assert.equal(used.size,shells.length);
 return{sourceBrep:brep,open:kinds.has('sheet'),bodies:rows,policy:'all-solid-closed:false; all-sheet:true; mixed/unknown:refused-before-images'};
}
const promiseThen=Promise.prototype.then;
export function createSubd14Owner({internalAPI={},externalAPI={},onEvent}={}){
  let active,closed=false,buildFacade,fsFacade;
  const attempts=new Map(),counters=new Map(),handledPromises=new WeakSet(),loaderTags=new WeakSet();
  function consumePromise(value){
    if(!handledPromises.has(value)){handledPromises.add(value);Reflect.apply(promiseThen,value,[undefined,()=>{}]);}
  }
  const base=createExactOwner({onEvent(phase,row){
    if(phase==='callback-before')active=row;
    if(phase==='callback-after')active=undefined;
    if(phase==='native-before'){
      if(SUBD14_REPORTS.includes(row.name))capture.reportRows.push(row);
      if(SUBD14_EXCHANGES.includes(row.name))capture.exchangeRows.push(row);
      if(row.name==='readFileSync')capture.fileInputRows.push(row);
      if(SUBD14_PRODUCERS.includes(row.name)){
        const attempt={ordinal:capture.producerAttempts.length,call:row.ordinal,callback:row.callback,
          api:row.name,module:row.module,callRow:row,bindingAttempted:false};
        capture.producerAttempts.push(attempt);attempts.set(row.ordinal,attempt);
      }
    }
    if(phase==='native-returned'){
      if(types.isPromise(row.value)){consumePromise(row.value);assert.fail('Original native calls must return synchronously.');}
      if(SUBD14_PRODUCERS.includes(row.name))bind(attempts.get(row.ordinal),row,true);
      if(row.name==='readFileSync')assert.equal(typeof row.value,'string');
      if(row.name==='exportStep')assert.equal(typeof row.value,'string');
    }
    // Both original PERF3 timers surround buildSubd. Keep all fixed-cost rows/refs, but no user IO hook.
    if(onEvent&&!(phase.startsWith('native-')&&row.name==='buildSubd'))return onEvent(phase,row);
  }}),capture=base.capture;
  Object.assign(capture,{producerAttempts:[],producerGroups:[],reportRows:[],exchangeRows:[],fileInputRows:[],counters:[],
    selectorThrows:[],selectorValuesRetained:false,importBindings:[],
    observationScope:'all original imported public/internal/helper/file args/results/errors; outputOf counters/throws only; raw Map/Set/URL/PolyMesh refs retained but own descriptors do not prove private slots; no new queries'});
  function failure(phase,reason){
    const tagged=new Error('Subd14 observed import/lifecycle failed.',{cause:reason});
    loaderTags.add(tagged);capture.observationErrors.push({phase,reason,tagged});capture.nativePassed=false;
    return tagged;
  }
  function loaderEvent(phase,row){
    if(!onEvent)return;
    const value=onEvent(phase,row);
    if(types.isPromise(value)){consumePromise(value);throw Error('Import binding event hooks must finish synchronously.');}
  }
  async function importOriginal(specifier){
    const row={ordinal:capture.importBindings.length,callback:active?.ordinal,specifier,
      outcome:'pending',namespaceImported:false,nativeInvoked:false};capture.importBindings.push(row);
    try{
      assert.ok(active&&active.invoked,'Binding requires the active original callback.');
      assert.ok((specifier==='../dist/features/subd.js'&&[11,12].includes(active.ordinal))||
        (specifier==='node:fs'&&active.ordinal===13),'Only the three original awaited bindings are admitted.');
      assert.equal(capture.importBindings.filter(r=>r.callback===active.ordinal).length,1);
      loaderEvent('import-before',row);
      let facade;
      if(specifier==='../dist/features/subd.js'){
        if(!buildFacade){const fn=own(internalAPI,'buildSubd');assert.equal(typeof fn,'function');
          buildFacade=Object.freeze({buildSubd(...args){return call('buildSubd',fn,args,specifier);}});}
        facade=buildFacade;
      }else{
        if(!fsFacade){const fn=own(externalAPI,'readFileSync');assert.equal(typeof fn,'function');
          fsFacade=Object.freeze({readFileSync(...args){return call('readFileSync',fn,args,'node:fs');}});}
        facade=fsFacade;
      }
      row.facade=facade;row.outcome='returned';loaderEvent('import-returned',row);return facade;
    }catch(reason){row.outcome='failed';row.reasonPresent=true;row.reason=reason;throw failure('import-binding',reason);}
  }
  function bind(attempt,row,inspect){
    if(row.outcome!=='returned')return;
    if(!attempt.group){
      const kind=row.name==='evaluateCadPart'?'model':['subdBrep','importStep','buildSubd'].includes(row.name)?'brep':'mesh';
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
        // buildSubd retains the whole raw wrapper before binding only its own native BRep.
        const brep=row.name==='buildSubd'?own(row.value,'brep'):row.value;
        group.breps=[brep];assert.ok(brep!==null&&typeof brep==='object'&&!Array.isArray(brep));
      }else{
        const mesh=row.name==='tessellateBrepWithParameters'?own(row.value,'mesh'):row.value;
        group.mesh=mesh;group.positions=own(mesh,'positions');group.indices=own(mesh,'indices');
        for(const key of ['normals','faces','edges']){
          const descriptor=Object.getOwnPropertyDescriptor(mesh,key);
          if(descriptor){assert.ok(Object.hasOwn(descriptor,'value'));group[key]=descriptor.value;}
        }
        if(row.name==='tessellateBrepWithParameters'){
          group.parameters=own(row.value,'parameters');group.segments=own(row.value,'segments');
        }
        group.meshSourceBrep=row.args[0];group.meshPolicy=subd14MeshPolicy(group.meshSourceBrep);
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
  return{capture,call,importOriginal,markNotInvoked:base.markNotInvoked,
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
