// Whole original14 owner. Root injects one canonical public/private/builtin graph.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {createSubd14Owner} from './subd14-owner.mjs';
import {settleExactMemoryOwner} from './exact-source.mjs';
import {SUBD14_OWNER,assertSubd14Source,rewriteSubd14Owner} from './subd14-rewrite.mjs';
export {SUBD14_OWNER,assertSubd14Source,rewriteSubd14Owner};
export const settleSubd14MemoryOwner=settleExactMemoryOwner;
export async function runOriginalSubd14({repositoryRoot,nativeAPI,internalAPI,externalAPI,onEvent}){
 const owner=createSubd14Owner({internalAPI,externalAPI,onEvent});let temp;
 const originalPath=realpathSync(join(repositoryRoot,'packages/barocss-cad/test',SUBD14_OWNER.name));
 const originalModuleURL=pathToFileURL(originalPath).href;
 const guard=()=>{
  assertSubd14Source(readFileSync(originalPath,'utf8'));
  for(const [path,expected]of [[SUBD14_OWNER.fixture,SUBD14_OWNER.fixtureSHA256],[SUBD14_OWNER.stages,SUBD14_OWNER.stagesSHA256]])assert.equal(createHash('sha256').update(readFileSync(join(repositoryRoot,path))).digest('hex'),expected);
  return{unit:'subd14',owner:SUBD14_OWNER.name,sha256:SUBD14_OWNER.sha256,originalModuleURL,fixtureURL:new URL('../conformance/r8/subd-pipe-clamp.json',originalModuleURL).href};
 };
 return settleExactMemoryOwner({owner,expectedRegistrations:14,sourceGuard:guard,cleanup(){if(temp)rmSync(temp,{recursive:true,force:true});},async initialize(){
  const source=readFileSync(originalPath,'utf8'),ts=createRequire(join(repositoryRoot,'package.json'))('typescript'),rewritten=rewriteSubd14Owner(source,ts);
  owner.capture.sourceProof={...guard(),wholeOriginalSourceInverseExact:true,staticImportReplacements:5,dynamicImportExpressionReplacements:3,sourceURLExpressionReplacements:1,registrations:14,changes:rewritten.changes,actualSubdError:nativeAPI.SubdError};
  temp=mkdtempSync(join(tmpdir(),'cad-subd14-conformance-'));writeFileSync(join(temp,'original.mjs'),rewritten.generated,{flag:'wx'});
  const module=await import(pathToFileURL(join(temp,'original.mjs')).href);
  await module.initializeOriginal({owner,assertAPI:assert,nativeAPI,internalAPI,externalAPI,originalModuleURL});
 }});
}
