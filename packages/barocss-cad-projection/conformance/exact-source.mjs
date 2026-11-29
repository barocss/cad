// Whole original native assertions; memory acceptance is not a disk-record protocol.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {createExactOwner} from './exact-owner.mjs';
import {rewriteOwner} from './exact-rewrite.mjs';
import {finishStepCleanup} from './step-cleanup.mjs';
export {createExactOwner,rewriteOwner};
export const EXACT_OWNER_UNITS={arc:{name:'exact-arc-sweep.test.mjs',sha256:'911c3c16d3150679a2f217f8cd10b02950e673c533200ec6a69ee7283884e34a',registrations:14},straight:{name:'exact-straight-sweep.test.mjs',sha256:'bff55490defaa7a2cfc85b493882612c5c096ca41b007076d88a53c17cbb1875',registrations:4}};
export function assertExactSource(unit,source){assert.ok(Object.hasOwn(EXACT_OWNER_UNITS,unit));assert.equal(createHash('sha256').update(source).digest('hex'),EXACT_OWNER_UNITS[unit].sha256,'Review the complete original exact sweep owner before changing this pin.');}
export async function settleExactMemoryOwner({owner,initialize,expectedRegistrations,sourceGuard,cleanup}){
 const capture=owner.capture,note=(stage,reason)=>capture.lifecycleErrors.push({stage,reason});
 let phase='source-before';
 try{capture.sourceBefore=await sourceGuard();capture.sourceBeforePassed=true;phase='initialization';await initialize();phase='original-callbacks';await owner.runCallbacks(expectedRegistrations);}catch(reason){note(phase,reason);if(!capture.callbacksSettled)owner.markNotInvoked(expectedRegistrations,reason);}
 finally{
  try{finishStepCleanup({primaryPresent:false,value:capture},cleanup);capture.cleanupPassed=!capture.cleanupReasonPresent;}catch(reason){note('cleanup-decision',reason);}
  if(capture.cleanupReasonPresent)note('cleanup',capture.cleanupReason);
  try{capture.sourceAfter=await sourceGuard();capture.sourceAfterExact=true;}catch(reason){capture.sourceAfterExact=false;note('source-after',reason);}
  capture.acceptanceMode='in-memory-original-assertions';
  capture.nativePassed=capture.sourceBeforePassed===true&&capture.initialized&&capture.callbacksSettled&&capture.cleanupPassed&&capture.sourceAfterExact&&capture.lifecycleErrors.length===0&&capture.observationErrors.length===0&&capture.callbacks.length===expectedRegistrations&&capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected)&&capture.snapshots.every(row=>row.complete);
 }
 return capture;
}
export async function runOriginalExactSweep({unit,repositoryRoot,nativeAPI,internalAPI,onEvent}){
 assert.ok(Object.hasOwn(EXACT_OWNER_UNITS,unit));const spec=EXACT_OWNER_UNITS[unit],owner=createExactOwner({onEvent});let temp;
 const sourceGuard=()=>{const source=readFileSync(join(repositoryRoot,'packages/barocss-cad/test',spec.name),'utf8');assertExactSource(unit,source);return{unit,owner:spec.name,sha256:spec.sha256};};
 return settleExactMemoryOwner({owner,expectedRegistrations:spec.registrations,sourceGuard,cleanup:()=>{if(temp)rmSync(temp,{recursive:true,force:true});},initialize:async()=>{
  const source=readFileSync(join(repositoryRoot,'packages/barocss-cad/test',spec.name),'utf8');assertExactSource(unit,source);const ts=createRequire(join(repositoryRoot,'package.json'))('typescript'),rewritten=rewriteOwner(source,ts);assert.equal(rewritten.inverseWholeSource,source);assert.equal(rewritten.registrations,spec.registrations);
  owner.capture.sourceProof={unit,owner:spec.name,sha256:spec.sha256,wholeNonImportBodyUnchanged:true,imports:rewritten.changes};temp=mkdtempSync(join(tmpdir(),'cad-exact-conformance-'));writeFileSync(join(temp,'original.mjs'),rewritten.generated,{flag:'wx'});const module=await import(pathToFileURL(join(temp,'original.mjs')).href);await module.initializeOriginal({owner,assertAPI:assert,nativeAPI,internalAPI});
 }});
}
