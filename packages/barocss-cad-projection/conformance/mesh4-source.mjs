// Whole original module and awaited import adaptation; unchanged memory lifecycle is not a durability protocol.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createMesh4Owner} from './mesh4-owner.mjs';
import {MESH4_OWNER,assertMesh4Source,rewriteMesh4Owner} from './mesh4-rewrite.mjs';
import {settleExactMemoryOwner} from './exact-source.mjs';
export {MESH4_OWNER,assertMesh4Source,rewriteMesh4Owner};
export const settleMesh4MemoryOwner=settleExactMemoryOwner;
export async function runOriginalMesh4({repositoryRoot,nativeAPI,onEvent}){
  const owner=createMesh4Owner({nativeAPI,onEvent});let temp;
  const read=()=>readFileSync(join(repositoryRoot,'packages/barocss-cad/test',MESH4_OWNER.name),'utf8');
  const sourceGuard=()=>{assertMesh4Source(read());return{unit:'mesh4',owner:MESH4_OWNER.name,sha256:MESH4_OWNER.sha256};};
  return settleExactMemoryOwner({owner,sourceGuard,expectedRegistrations:4,
    cleanup(){if(temp)rmSync(temp,{recursive:true,force:true});},
    async initialize(){
      const source=read(),ts=createRequire(join(repositoryRoot,'package.json'))('typescript');
      const rewritten=rewriteMesh4Owner(source,ts);
      owner.capture.sourceProof={unit:'mesh4',owner:MESH4_OWNER.name,sha256:MESH4_OWNER.sha256,
        wholeOriginalSourceInverseExact:true,staticImportReplacements:3,dynamicImportExpressionReplacements:1,
        registrations:4,changes:rewritten.changes};
      temp=mkdtempSync(join(tmpdir(),'cad-mesh4-conformance-'));
      writeFileSync(join(temp,'original.mjs'),rewritten.generated,{flag:'wx'});
      const module=await import(pathToFileURL(join(temp,'original.mjs')).href);
      await module.initializeOriginal({owner,assertAPI:assert,nativeAPI,internalAPI:{}});
    },
  });
}
