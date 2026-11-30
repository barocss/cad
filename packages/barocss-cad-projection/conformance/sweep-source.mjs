// Test-only whole-owner extraction. Public CAD values are injected by the caller.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,copyFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {finishStepCleanup} from './step-cleanup.mjs';
const title='a circle swept along a quarter turn: a bent rod, its volume by Pappus (the area times the centre’s path)';
const ownerSHA256='1a5aff6db94defdf7d0d9a41be88520777d40c20baacbceba7a9bbc839589637';
const hash=value=>createHash('sha256').update(value).digest('hex'),NL=String.fromCharCode(10);
export function assertSweepSource(source){assert.equal(hash(source),ownerSHA256,'Review the whole sweep owner before updating its conformance pin.');}
export async function runOriginalSweep({repositoryRoot,nativeAPI}){
 const source=readFileSync(join(repositoryRoot,'packages/barocss-cad/test/sweep-solid.test.mjs'),'utf8');assertSweepSource(source);
 const ts=createRequire(join(repositoryRoot,'package.json'))('typescript'),ast=ts.createSourceFile('sweep-solid.test.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const registrations=ast.statements.filter(row=>ts.isExpressionStatement(row)&&ts.isCallExpression(row.expression)&&row.expression.expression.getText(ast)==='test'),selected=registrations.filter(row=>ts.isStringLiteral(row.expression.arguments[0])&&row.expression.arguments[0].text===title);assert.equal(selected.length,1);assert.equal(registrations.indexOf(selected[0]),0);
 const imports=ast.statements.filter(ts.isImportDeclaration),prefix=source.slice(imports.at(-1).end,registrations[0].getStart(ast)),callback=source.slice(selected[0].getStart(ast),selected[0].end);
 const temp=mkdtempSync(join(tmpdir(),'cad-sweep-conformance-')),state={primaryPresent:false,value:undefined};
 try{
  copyFileSync(join(repositoryRoot,'packages/barocss-cad-projection/conformance/sweep-owner.mjs'),join(temp,'sweep-owner.mjs'));
  const names=['evaluateCadPart','checkBrep','massPropertiesOf'],prelude=["import assert from 'node:assert/strict';","import {createSweepOwner} from './sweep-owner.mjs';",'export const owner=createSweepOwner();const test=owner.test;let api,CadPartError;',...names.map(name=>`const ${name}=(...args)=>owner.call('${name}',api.${name},args);`)];
  writeFileSync(join(temp,'original.mjs'),[prelude.join(NL),prefix,callback,'export async function run(value){api=value;CadPartError=api.CadPartError;return owner.run();}'].join(NL)+NL,{flag:'wx'});
  const module=await import(pathToFileURL(join(temp,'original.mjs')).href),capture=await module.run(nativeAPI);state.value=capture;capture.sourceProof={ownerSHA256:hash(source),prefixSHA256:hash(prefix),callbackSHA256:hash(callback),wholeCallbackUnchanged:true,sourceRepresentation:'faceted-native-BRep-original-default-mode',exactTorusClaim:false};return capture;
 }catch(primary){state.primaryPresent=true;state.primary=primary;throw primary;}finally{finishStepCleanup(state,()=>rmSync(temp,{recursive:true,force:true}));}
}
