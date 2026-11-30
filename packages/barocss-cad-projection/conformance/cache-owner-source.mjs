// Whole two-owner loop plus analytic callback. No callback extraction or source geometry evaluation.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {createCacheOwner} from './cache-owner.mjs';
import {settleExactMemoryOwner} from './exact-source.mjs';
import {rewriteOwner} from './exact-rewrite.mjs';
export const CACHE_OWNER={name:'part-cache-owner.test.mjs',sha256:'1fd8d8bdcf4c6f741c14b7ac24e15c9992877829492c250b85915a853686b753',directRegistrations:1,queuedRegistrations:3,authoredTestCallSites:2};
export const settleCacheOwnerMemory=settleExactMemoryOwner;
export function assertCacheOwnerSource(source){assert.equal(createHash('sha256').update(source).digest('hex'),CACHE_OWNER.sha256,'Whole original cache-owner source must be reviewed before its pin changes.');}
export function rewriteCacheOwner(source,ts){
 assertCacheOwnerSource(source);const rewritten=rewriteOwner(source,ts);assert.equal(rewritten.inverseWholeSource,source);assert.equal(rewritten.changes.length,3);assert.equal(rewritten.registrations,1);
 const ast=ts.createSourceFile(CACHE_OWNER.name,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);assert.equal(ast.parseDiagnostics.length,0);const imports=ast.statements.filter(ts.isImportDeclaration);
 assert.deepEqual(imports.map(node=>node.moduleSpecifier.text),['node:test','node:assert/strict','../dist/index.js']);
 const clause=imports[2].importClause;assert.ok(clause&&!clause.name&&clause.namedBindings&&ts.isNamedImports(clause.namedBindings));assert.ok(clause.namedBindings.elements.every(element=>!element.propertyName));
 assert.deepEqual(clause.namedBindings.elements.map(element=>element.name.text),['checkBrep','evaluateCadPart','massPropertiesOf','reevaluate','tessellateBrep']);
 // Complete source hash preserves the original owner loop, clone calls, late helpers and all criteria.
 return rewritten;
}
export async function runOriginalCacheOwner({repositoryRoot,nativeAPI,onEvent}){
 const owner=createCacheOwner({onEvent});let temp;
 const read=()=>readFileSync(join(repositoryRoot,'packages/barocss-cad/test',CACHE_OWNER.name),'utf8');
 const sourceGuard=()=>{assertCacheOwnerSource(read());return{unit:'cache-owner3',owner:CACHE_OWNER.name,sha256:CACHE_OWNER.sha256};};
 return settleExactMemoryOwner({owner,expectedRegistrations:3,sourceGuard,cleanup(){if(temp)rmSync(temp,{recursive:true,force:true});},async initialize(){
  const source=read(),ts=createRequire(join(repositoryRoot,'package.json'))('typescript'),rewritten=rewriteCacheOwner(source,ts);
  owner.capture.sourceProof={unit:'cache-owner3',owner:CACHE_OWNER.name,sha256:CACHE_OWNER.sha256,wholeNonImportBodyUnchanged:true,directRegistrations:1,queuedRegistrations:3,authoredTestCallSites:2,imports:rewritten.changes};
  temp=mkdtempSync(join(tmpdir(),'cad-cache-owner-conformance-'));writeFileSync(join(temp,'original.mjs'),rewritten.generated,{flag:'wx'});
  const module=await import(pathToFileURL(join(temp,'original.mjs')).href);await module.initializeOriginal({owner,assertAPI:assert,nativeAPI,internalAPI:{}});
 }});
}
