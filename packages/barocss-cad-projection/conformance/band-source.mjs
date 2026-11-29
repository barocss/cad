// Test-only whole Band owner. Every original callback/helper remains unchanged.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {createBandOwner} from './band-owner.mjs';
import {settleExactMemoryOwner} from './exact-source.mjs';
import {rewriteOwner} from './exact-rewrite.mjs';
export {settleExactMemoryOwner as settleBandMemoryOwner};
export const BAND_OWNER={name:'band-surface.test.mjs',sha256:'ff5b11e0ecc006705419aace1344c6d92b47110f05306bf1d60115a42e0752fa',registrations:19};
export function assertBandSource(source){assert.equal(createHash('sha256').update(source).digest('hex'),BAND_OWNER.sha256,'Review the whole Band owner before updating its conformance pin.');}
export function rewriteBandOwner(source,ts){return rewriteOwner(source,ts,{bandSurface:true});}
export async function runOriginalBand({repositoryRoot,nativeAPI,internalAPI,onEvent}){
 const owner=createBandOwner({onEvent});let temp;
 const sourceGuard=()=>{const source=readFileSync(join(repositoryRoot,'packages/barocss-cad/test',BAND_OWNER.name),'utf8');assertBandSource(source);return{owner:BAND_OWNER.name,sha256:BAND_OWNER.sha256};};
 return settleExactMemoryOwner({owner,expectedRegistrations:BAND_OWNER.registrations,sourceGuard,cleanup:()=>{if(temp)rmSync(temp,{recursive:true,force:true});},initialize:async()=>{
  const source=readFileSync(join(repositoryRoot,'packages/barocss-cad/test',BAND_OWNER.name),'utf8');assertBandSource(source);const ts=createRequire(join(repositoryRoot,'package.json'))('typescript'),rewritten=rewriteBandOwner(source,ts);assert.equal(rewritten.inverseWholeSource,source);assert.equal(rewritten.registrations,BAND_OWNER.registrations);
  owner.capture.sourceProof={unit:'band',owner:BAND_OWNER.name,sha256:BAND_OWNER.sha256,wholeNonImportBodyUnchanged:true,imports:rewritten.changes};temp=mkdtempSync(join(tmpdir(),'cad-band-conformance-'));writeFileSync(join(temp,'original.mjs'),rewritten.generated,{flag:'wx'});const module=await import(pathToFileURL(join(temp,'original.mjs')).href);await module.initializeOriginal({owner,assertAPI:assert,nativeAPI,internalAPI});
 }});
}
