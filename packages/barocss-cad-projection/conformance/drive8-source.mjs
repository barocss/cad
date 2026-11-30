// Three import spans only. Initialize the whole original module before its eight callbacks.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {createDrive8Owner} from './drive8-owner.mjs';
import {settleExactMemoryOwner} from './exact-source.mjs';
import {rewriteOwner} from './exact-rewrite.mjs';
export const DRIVE8_OWNER=Object.freeze({name:'r12c-drive.test.mjs',sha256:'05c3022742758ee5f899053529a6b3005c516f02ae306b1feda805c53056cbb6',directRegistrations:8,queuedRegistrations:8});
export const settleDrive8MemoryOwner=settleExactMemoryOwner;
export function assertDrive8Source(source){assert.equal(createHash('sha256').update(source).digest('hex'),DRIVE8_OWNER.sha256,'Review the complete original drive owner before changing this pin.');}
export function rewriteDrive8Owner(source,ts){
 assertDrive8Source(source);const result=rewriteOwner(source,ts);
 assert.equal(result.inverseWholeSource,source);assert.equal(result.registrations,8);assert.equal(result.changes.length,3);
 const ast=ts.createSourceFile(DRIVE8_OWNER.name,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);assert.equal(ast.parseDiagnostics.length,0);
 const imports=ast.statements.filter(ts.isImportDeclaration);assert.deepEqual(imports.map(node=>node.moduleSpecifier.text),['node:test','node:assert/strict','../dist/index.js']);
 const clause=imports[2].importClause;assert.ok(clause&&!clause.name&&clause.namedBindings&&ts.isNamedImports(clause.namedBindings));assert.ok(clause.namedBindings.elements.every(item=>!item.propertyName));
 assert.deepEqual(clause.namedBindings.elements.map(item=>item.name.text),['sprocket','sprocketPitchDiameter','timingPitchDiameter','pulley','openBeltLength','chainLinks','beltBand','couplingEnvelope','driveRowProblem','isDriveError','checkBrep','brepMassProperties','evaluateSurface','surfaceDomain','evaluateCadPart','outputOf']);
 return result;
}
export async function runOriginalDrive8({repositoryRoot,nativeAPI,onEvent}){
 const owner=createDrive8Owner({onEvent});let temp;
 const read=()=>readFileSync(join(repositoryRoot,'packages/barocss-cad/test',DRIVE8_OWNER.name),'utf8');
 const sourceGuard=()=>{assertDrive8Source(read());return{unit:'drive8',owner:DRIVE8_OWNER.name,sha256:DRIVE8_OWNER.sha256};};
 return settleExactMemoryOwner({owner,expectedRegistrations:8,sourceGuard,cleanup(){if(temp)rmSync(temp,{recursive:true,force:true});},async initialize(){
  const source=read(),ts=createRequire(join(repositoryRoot,'package.json'))('typescript'),rewritten=rewriteDrive8Owner(source,ts);
  assert.equal(typeof nativeAPI.isDriveError,'function');
  owner.capture.sourceProof={unit:'drive8',owner:DRIVE8_OWNER.name,sha256:DRIVE8_OWNER.sha256,wholeNonImportBodyUnchanged:true,directRegistrations:8,queuedRegistrations:8,imports:rewritten.changes,actualIsDriveError:nativeAPI.isDriveError};
  temp=mkdtempSync(join(tmpdir(),'cad-drive8-conformance-'));writeFileSync(join(temp,'original.mjs'),rewritten.generated,{flag:'wx'});
  const module=await import(pathToFileURL(join(temp,'original.mjs')).href);await module.initializeOriginal({owner,assertAPI:assert,nativeAPI,internalAPI:{}});
 }});
}
