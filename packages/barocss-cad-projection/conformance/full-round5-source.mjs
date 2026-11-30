// Three import spans only. Initialize the whole original module before its five callbacks.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {createFullRound5Owner} from './full-round5-owner.mjs';
import {settleExactMemoryOwner} from './exact-source.mjs';
import {rewriteOwner} from './exact-rewrite.mjs';
export const FULL_ROUND5_OWNER=Object.freeze({name:'full-round.test.mjs',sha256:'7270ebcb1ca3cbd85c4069826cb5d7788cd9e2413e0fff3063476e70973dfe52',directRegistrations:5,queuedRegistrations:5});
export const settleFullRound5MemoryOwner=settleExactMemoryOwner;
export function assertFullRound5Source(source){assert.equal(createHash('sha256').update(source).digest('hex'),FULL_ROUND5_OWNER.sha256,'Review the complete original full-round owner before changing this pin.');}
export function rewriteFullRound5Owner(source,ts){
 assertFullRound5Source(source);const result=rewriteOwner(source,ts);
 assert.equal(result.inverseWholeSource,source);assert.equal(result.registrations,5);assert.equal(result.changes.length,3);
 const ast=ts.createSourceFile(FULL_ROUND5_OWNER.name,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);assert.equal(ast.parseDiagnostics.length,0);
 const imports=ast.statements.filter(ts.isImportDeclaration);assert.deepEqual(imports.map(node=>node.moduleSpecifier.text),['node:test','node:assert/strict','../dist/index.js']);
 const clause=imports[2].importClause;assert.ok(clause&&!clause.name&&clause.namedBindings&&ts.isNamedImports(clause.namedBindings));assert.ok(clause.namedBindings.elements.every(item=>!item.propertyName));
 assert.deepEqual(clause.namedBindings.elements.map(item=>item.name.text),['evaluateCadPart','outputOf','massPropertiesOf','checkOutput','reevaluate','saveCadPart','loadCadPart','CadPartError']);
 return result;
}
export async function runOriginalFullRound5({repositoryRoot,nativeAPI,onEvent}){
 const owner=createFullRound5Owner({onEvent});let temp;
 const read=()=>readFileSync(join(repositoryRoot,'packages/barocss-cad/test',FULL_ROUND5_OWNER.name),'utf8');
 const sourceGuard=()=>{assertFullRound5Source(read());return{unit:'full-round5',owner:FULL_ROUND5_OWNER.name,sha256:FULL_ROUND5_OWNER.sha256};};
 return settleExactMemoryOwner({owner,expectedRegistrations:5,sourceGuard,cleanup(){if(temp)rmSync(temp,{recursive:true,force:true});},async initialize(){
  const source=read(),ts=createRequire(join(repositoryRoot,'package.json'))('typescript'),rewritten=rewriteFullRound5Owner(source,ts);
  assert.equal(typeof nativeAPI.CadPartError,'function');
  owner.capture.sourceProof={unit:'full-round5',owner:FULL_ROUND5_OWNER.name,sha256:FULL_ROUND5_OWNER.sha256,wholeNonImportBodyUnchanged:true,directRegistrations:5,queuedRegistrations:5,imports:rewritten.changes,actualCadPartError:nativeAPI.CadPartError};
  temp=mkdtempSync(join(tmpdir(),'cad-full-round5-conformance-'));writeFileSync(join(temp,'original.mjs'),rewritten.generated,{flag:'wx'});
  const module=await import(pathToFileURL(join(temp,'original.mjs')).href);await module.initializeOriginal({owner,assertAPI:assert,nativeAPI,internalAPI:{}});
 }});
}
