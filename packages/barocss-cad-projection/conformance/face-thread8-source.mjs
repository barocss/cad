// Three import spans only. Initialize the whole original module before its eight callbacks.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {createFaceThread8Owner} from './face-thread8-owner.mjs';
import {settleExactMemoryOwner} from './exact-source.mjs';
import {rewriteOwner} from './exact-rewrite.mjs';
export const FACE_THREAD8_OWNER=Object.freeze({name:'face-thread.test.mjs',sha256:'4d6fe33a4e336d9dd6a928a6e8d3c786c1615bee82dd82e3120ec1c054520c1f',directRegistrations:8,queuedRegistrations:8});
export const settleFaceThread8MemoryOwner=settleExactMemoryOwner;
export function assertFaceThread8Source(source){assert.equal(createHash('sha256').update(source).digest('hex'),FACE_THREAD8_OWNER.sha256,'Review the complete original face-thread owner before changing this pin.');}
export function rewriteFaceThread8Owner(source,ts){
 assertFaceThread8Source(source);const result=rewriteOwner(source,ts);
 assert.equal(result.inverseWholeSource,source);assert.equal(result.registrations,8);assert.equal(result.changes.length,3);
 const ast=ts.createSourceFile(FACE_THREAD8_OWNER.name,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);assert.equal(ast.parseDiagnostics.length,0);
 const imports=ast.statements.filter(ts.isImportDeclaration);assert.deepEqual(imports.map(node=>node.moduleSpecifier.text),['node:test','node:assert/strict','../dist/index.js']);
 const clause=imports[2].importClause;assert.ok(clause&&!clause.name&&clause.namedBindings&&ts.isNamedImports(clause.namedBindings));assert.ok(clause.namedBindings.elements.every(item=>!item.propertyName));
 assert.deepEqual(clause.namedBindings.elements.map(item=>item.name.text),['evaluateCadPart','outputOf','massPropertiesOf','checkOutput','reevaluate','saveCadPart','loadCadPart','CadPartError','evaluateSurface']);
 return result;
}
export async function runOriginalFaceThread8({repositoryRoot,nativeAPI,onEvent}){
 const owner=createFaceThread8Owner({onEvent});let temp;
 const read=()=>readFileSync(join(repositoryRoot,'packages/barocss-cad/test',FACE_THREAD8_OWNER.name),'utf8');
 const sourceGuard=()=>{assertFaceThread8Source(read());return{unit:'face-thread8',owner:FACE_THREAD8_OWNER.name,sha256:FACE_THREAD8_OWNER.sha256};};
 return settleExactMemoryOwner({owner,expectedRegistrations:8,sourceGuard,cleanup(){if(temp)rmSync(temp,{recursive:true,force:true});},async initialize(){
  const source=read(),ts=createRequire(join(repositoryRoot,'package.json'))('typescript'),rewritten=rewriteFaceThread8Owner(source,ts);
  assert.equal(typeof nativeAPI.CadPartError,'function');
  owner.capture.sourceProof={unit:'face-thread8',owner:FACE_THREAD8_OWNER.name,sha256:FACE_THREAD8_OWNER.sha256,wholeNonImportBodyUnchanged:true,directRegistrations:8,queuedRegistrations:8,imports:rewritten.changes,actualCadPartError:nativeAPI.CadPartError};
  temp=mkdtempSync(join(tmpdir(),'cad-face-thread8-conformance-'));writeFileSync(join(temp,'original.mjs'),rewritten.generated,{flag:'wx'});
  const module=await import(pathToFileURL(join(temp,'original.mjs')).href);await module.initializeOriginal({owner,assertAPI:assert,nativeAPI,internalAPI:{}});
 }});
}
