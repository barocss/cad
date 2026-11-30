// Complete original module initialized before its entire47callback queue. Shared rewrite/lifecycle unchanged.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {createPartModelOwner} from './part-model-owner.mjs';
import {settleExactMemoryOwner} from './exact-source.mjs';
import {rewriteOwner} from './exact-rewrite.mjs';
export {settleExactMemoryOwner as settlePartModelMemoryOwner};
export const PART_MODEL_OWNER={name:'part-model.test.mjs',sha256:'21e2e53465bc5cc7ece42016dcb48751fcdc656d61192e5327f5d46000562c6a',directRegistrations:42,queuedRegistrations:47};
export function assertPartModelSource(source){assert.equal(createHash('sha256').update(source).digest('hex'),PART_MODEL_OWNER.sha256,'Review the whole part-model owner before changing its pin.');}
export async function runOriginalPartModel({repositoryRoot,nativeAPI,onEvent}){
 const owner=createPartModelOwner({onEvent});let temp;
 const sourceGuard=()=>{const source=readFileSync(join(repositoryRoot,'packages/barocss-cad/test',PART_MODEL_OWNER.name),'utf8');assertPartModelSource(source);return{owner:PART_MODEL_OWNER.name,sha256:PART_MODEL_OWNER.sha256};};
 return settleExactMemoryOwner({owner,expectedRegistrations:47,sourceGuard,cleanup:()=>{if(temp)rmSync(temp,{recursive:true,force:true});},initialize:async()=>{
  const source=readFileSync(join(repositoryRoot,'packages/barocss-cad/test',PART_MODEL_OWNER.name),'utf8');assertPartModelSource(source);const ts=createRequire(join(repositoryRoot,'package.json'))('typescript'),rewritten=rewriteOwner(source,ts);assert.equal(rewritten.inverseWholeSource,source);assert.equal(rewritten.registrations,42);assert.equal(rewritten.changes.length,3);
  owner.capture.sourceProof={unit:'part-model',owner:PART_MODEL_OWNER.name,sha256:PART_MODEL_OWNER.sha256,wholeNonImportBodyUnchanged:true,directRegistrations:42,queuedRegistrations:47,imports:rewritten.changes};temp=mkdtempSync(join(tmpdir(),'cad-part-model-conformance-'));writeFileSync(join(temp,'original.mjs'),rewritten.generated,{flag:'wx'});const module=await import(pathToFileURL(join(temp,'original.mjs')).href);await module.initializeOriginal({owner,assertAPI:assert,nativeAPI,internalAPI:{}});
 }});
}
