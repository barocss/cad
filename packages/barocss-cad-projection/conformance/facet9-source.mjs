// Complete original module, initialized before its nine queued callbacks. No native import here.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createFacet9Owner} from './facet9-owner.mjs';
import {settleExactMemoryOwner} from './exact-source.mjs';
import {FACET9_OWNER,assertFacet9Source,rewriteFacet9Owner} from './facet9-rewrite.mjs';
export {FACET9_OWNER,assertFacet9Source,rewriteFacet9Owner};
export const settleFacet9MemoryOwner=settleExactMemoryOwner;
export async function runOriginalFacet9({repositoryRoot,nativeAPI,onEvent}){
 const owner=createFacet9Owner({onEvent});let temp;
 const read=()=>readFileSync(join(repositoryRoot,'packages/barocss-cad/test',FACET9_OWNER.name),'utf8');
 const sourceGuard=()=>{assertFacet9Source(read());return{unit:'facet9',owner:FACET9_OWNER.name,sha256:FACET9_OWNER.sha256};};
 return settleExactMemoryOwner({owner,expectedRegistrations:9,sourceGuard,
  cleanup(){if(temp)rmSync(temp,{recursive:true,force:true});},
  async initialize(){
   const source=read(),ts=createRequire(join(repositoryRoot,'package.json'))('typescript');
   const rewritten=rewriteFacet9Owner(source,ts);
   owner.capture.sourceProof={unit:'facet9',owner:FACET9_OWNER.name,sha256:FACET9_OWNER.sha256,
    wholeNonImportBodyUnchanged:true,registrations:9,imports:rewritten.changes,
    constantNames:rewritten.constantBindings,actualCadPartError:nativeAPI.CadPartError};
   assert.equal(typeof nativeAPI.CadPartError,'function');
   temp=mkdtempSync(join(tmpdir(),'cad-facet9-conformance-'));
   writeFileSync(join(temp,'original.mjs'),rewritten.generated,{flag:'wx'});
   const module=await import(pathToFileURL(join(temp,'original.mjs')).href);
   await module.initializeOriginal({owner,assertAPI:assert,nativeAPI,internalAPI:{}});
   assert.deepEqual(owner.capture.constantBindings.map(row=>row.name),rewritten.constantBindings);
  }});
}
