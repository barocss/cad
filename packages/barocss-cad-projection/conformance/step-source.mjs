// Development conformance only. Execute the whole owning callback; never a simplified STEP fixture.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {finishStepCleanup} from './step-cleanup.mjs';
const title='STEP from other systems: analytic surfaces, closed circles, seams and poles become seamless patches';
const originalOwnerSHA256='8e18c1fc647ed77dffe8471b15a1385d5309bb0f3e440f084517f179f966df37';
const fixturePins={'step-fixtures.mjs':'310c6dcf5223738a9ac7b28a007dc936db769b0fee4284348ff567426733dda7','step-offset-fixtures.mjs':'6a03baa9a5e8911d9112c766bad17ac6b572be2212f74afe62254aca1e2c6217'};
const NL=String.fromCharCode(10);
const hash=text=>createHash('sha256').update(text).digest('hex');
export async function runOriginalStep({repositoryRoot,nativeAPI}){
 const require=createRequire(join(repositoryRoot,'package.json')),ts=require('typescript');
 const nativeTests=join(repositoryRoot,'packages/barocss-cad/test'),source=readFileSync(join(nativeTests,'step.test.mjs'),'utf8');assert.equal(hash(source),originalOwnerSHA256,'Review the whole original owner before updating its conformance source pin.');
 const ast=ts.createSourceFile('step.test.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const registrations=ast.statements.filter(statement=>ts.isExpressionStatement(statement)&&ts.isCallExpression(statement.expression)&&statement.expression.expression.getText(ast)==='test');
 const selected=registrations.filter(statement=>ts.isStringLiteral(statement.expression.arguments[0])&&statement.expression.arguments[0].text===title);assert.equal(selected.length,1);assert.equal(registrations.indexOf(selected[0]),2);
 const imports=ast.statements.filter(ts.isImportDeclaration),prefix=source.slice(imports.at(-1).end,registrations[0].getStart(ast)),callback=source.slice(selected[0].getStart(ast),selected[0].end);
 assert.ok(callback.includes("await import('./step-fixtures.mjs')"));assert.ok(callback.includes("await import('./step-offset-fixtures.mjs')"));
 const temp=mkdtempSync(join(tmpdir(),'cad-step-conformance-'));let result;const state={primaryPresent:false,value:undefined};
 try{
  const fixtureHashes={};mkdirSync(join(temp,'original-fixtures'));copyFileSync(join(repositoryRoot,'packages/barocss-cad-projection/conformance/step-owner.mjs'),join(temp,'step-owner.mjs'));
  for(const name of ['step-fixtures.mjs','step-offset-fixtures.mjs']){
   const original=readFileSync(join(nativeTests,name),'utf8');fixtureHashes[name]=hash(original);assert.equal(fixtureHashes[name],fixturePins[name],'Review the whole original fixture before updating its source pin.');writeFileSync(join(temp,'original-fixtures',name),original,{flag:'wx'});
   const fixture=ts.createSourceFile(name,original,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
   const names=fixture.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.modifiers?.some(modifier=>modifier.kind===ts.SyntaxKind.ExportKeyword)).map(node=>node.name.text);
   const wrapper=["import * as original from './original-fixtures/"+name+"';","import {owner} from './original.mjs';",...names.map(key=>`export const ${key}=(...args)=>owner.produce('${key}',original.${key},args);`)];writeFileSync(join(temp,name),wrapper.join(NL)+NL,{flag:'wx'});
  }
  const names=['evaluateCadPart','exportStep','importStep','checkBrep','brepMassProperties','massPropertiesOf'];
  const prelude=["import assert from 'node:assert/strict';","import {createStepOwner} from './step-owner.mjs';",'export const owner=createStepOwner();const test=owner.test;let api,BrepError;',...names.map(name=>`const ${name}=(...args)=>owner.call('${name}',api.${name},args);`)];
  const generated=[prelude.join(NL),prefix,callback,'export async function run(value){api=value;BrepError=api.BrepError;return owner.run();}'].join(NL)+NL;
  writeFileSync(join(temp,'original.mjs'),generated,{flag:'wx'});
  const module=await import(pathToFileURL(join(temp,'original.mjs')).href);result=await module.run(nativeAPI);state.value=result;
  result.sourceProof={ownerSHA256:hash(source),selectedRegistrationSHA256:hash(callback),prefixSHA256:hash(prefix),fixtureSHA256:fixtureHashes,wholeCallbackUnchanged:true,awaitedFixtureImports:2,temporaryCopiesNeverNativeInputs:true};return result;
 }catch(primary){state.primaryPresent=true;state.primary=primary;throw primary;}finally{finishStepCleanup(state,()=>rmSync(temp,{recursive:true,force:true}));}
}
