// One fresh compiled graph. Imported only by the unbundled child process, never a bundled CAD namespace.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,symlinkSync,lstatSync,readdirSync,copyFileSync,realpathSync,rmSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {runOriginalSubd14,SUBD14_OWNER} from './subd14-source.mjs';
import {assertSubd14PublicImages} from './subd14-images.mjs';
const hash=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
// Physical no-follow copies. Unknown links are refused, not followed/deduplicated.
function copyTree(source,destination,rows=[]){
 const stat=lstatSync(source);assert.equal(stat.isSymbolicLink(),false);
 if(stat.isDirectory()){mkdirSync(destination,{recursive:true});for(const entry of readdirSync(source,{withFileTypes:true})){assert.equal(entry.isSymbolicLink(),false);copyTree(join(source,entry.name),join(destination,entry.name),rows);}}
 else{assert.ok(stat.isFile());copyFileSync(source,destination);rows.push({source,destination,sha256:hash(source)});assert.equal(hash(destination),hash(source));}return rows;
}
export function assertSubd14Graph(cad,builder,report,tess){
 for(const name of ['subdBrep','subdReport','tessellateBrep','evaluateSurfaceD1','SubdError','checkBrep','brepMassProperties','brepSurfaceArea','evaluateCadPart','exportStep','importStep','evaluateSurface','outputOf','checkOutput','massPropertiesOf'])assert.equal(typeof cad[name],'function');
 assert.equal(typeof builder.buildSubd,'function');assert.equal(typeof tess.tessellateBrepWithParameters,'function');
 assert.equal(cad.subdBrep,builder.subdBrep);assert.equal(cad.subdReport,report.subdReport);assert.equal(cad.SubdError,builder.SubdError);assert.equal(cad.tessellateBrep,tess.tessellateBrep);
}
export async function runSubd14CompiledPublic(repositoryRoot){
 assert.equal(process.version,'v22.19.0');assert.equal(process.env.NODE_OPTIONS??'','');assert.equal(process.env.NODE_PATH??'','');
 for(const key of ['document','window','OffscreenCanvas'])assert.equal(key in globalThis,false);
 Object.defineProperty(globalThis,'navigator',{configurable:true,get(){throw Error('No browser or GPU access is admitted.');}});
 const temp=mkdtempSync(join(tmpdir(),'cad-subd14-public-')),stage=realpathSync(temp),rows=[];
 try{
  for(const name of ['cad','cad-projection']){
   const source=join(repositoryRoot,'packages/barocss-'+name),target=join(stage,'packages',name);mkdirSync(target,{recursive:true});
   rows.push(...copyTree(join(source,'dist'),join(target,'dist')));
   const original=JSON.parse(readFileSync(join(source,'package.json'),'utf8'));
   const manifest={...original,...original.publishConfig};delete manifest.publishConfig;
   assert.equal(manifest.exports['.'].import,'./dist/index.js');writeFileSync(join(target,'package.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
  }
  mkdirSync(join(stage,'node_modules/@barocss'),{recursive:true});
  for(const name of ['cad','cad-projection'])symlinkSync('../../packages/'+name,join(stage,'node_modules/@barocss',name),'dir');
  const cadPath=realpathSync(join(stage,'packages/cad/dist/index.js')),projectionPath=realpathSync(join(stage,'packages/cad-projection/dist/index.js'));
  const buildPath=realpathSync(join(stage,'packages/cad/dist/features/subd.js')),tessPath=realpathSync(join(stage,'packages/cad/dist/brep/brep-tessellate.js'));
  // Resolver-only witness lives in the stage's root; it evaluates no native function.
  const witness=join(stage,'resolve.mjs');writeFileSync(witness,"export const cad=import.meta.resolve('@barocss/cad');export const projection=import.meta.resolve('@barocss/cad-projection');\n",{flag:'wx'});
  const resolved=await import(pathToFileURL(witness).href);assert.equal(resolved.cad,pathToFileURL(cadPath).href);assert.equal(resolved.projection,pathToFileURL(projectionPath).href);
  const cad=await import(pathToFileURL(cadPath).href),projection=await import(pathToFileURL(projectionPath).href);
  const builder=await import(pathToFileURL(buildPath).href),tess=await import(pathToFileURL(tessPath).href);
  const report=await import(pathToFileURL(realpathSync(join(stage,'packages/cad/dist/features/subd-report.js'))).href);
  assertSubd14Graph(cad,builder,report,tess);
  const stagesPath=realpathSync(join(repositoryRoot,SUBD14_OWNER.stages));assert.equal(hash(stagesPath),SUBD14_OWNER.stagesSHA256);
  const stages=await import(pathToFileURL(stagesPath).href),builtin=await import('node:fs');
  const nativeAPI=Object.freeze(Object.fromEntries(['subdBrep','subdReport','tessellateBrep','evaluateSurfaceD1','SubdError','checkBrep','brepMassProperties','brepSurfaceArea','evaluateCadPart','exportStep','importStep','evaluateSurface','outputOf','checkOutput','massPropertiesOf'].map(name=>[name,cad[name]])));
  for(const [name,fn]of Object.entries(nativeAPI)){assert.equal(typeof fn,'function');assert.equal(fn,cad[name]);}
  const internalAPI=Object.freeze({buildSubd:builder.buildSubd,tessellateBrepWithParameters:tess.tessellateBrepWithParameters});
  const externalAPI=Object.freeze({openEdges:stages.openEdges,readFileSync:builtin.readFileSync});
  const capture=await runOriginalSubd14({repositoryRoot,nativeAPI,internalAPI,externalAPI});
  assert.equal(capture.nativePassed,true,'All14 original criteria, including unchanged measured warm/cold timing, must pass.');
  assert.equal(capture.callbacks.length,14);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);
  assert.equal(capture.importBindings.length,3);assert.equal(capture.importBindings[0].facade,capture.importBindings[1].facade);assert.equal(capture.fileInputRows.length,1);
  const G=capture.producerGroups.length;assert.ok(G>0);assert.equal(G,capture.producerAttempts.filter(a=>a.callRow.outcome==='returned').length);assert.ok(capture.producerGroups.every(g=>g.complete));
  assert.equal(capture.producerGroups.filter(g=>g.kind==='model').length,capture.snapshots.length);
  const result=await assertSubd14PublicImages(capture,projection);assert.deepEqual(result.errors,[]);assert.equal(result.cases.length,G);
  for(const key of ['projectionAttempts','projectionReturns','projectionValidated'])assert.equal(result[key],2*G);
  for(const key of ['renderAttempts','renderReturns','renderValidated'])assert.equal(result[key],6*G);
  for(const row of rows){assert.equal(hash(row.source),row.sha256);assert.equal(hash(row.destination),row.sha256);}
  assert.equal(result.wholeImageQualified,false);assert.equal(result.sparseCIImplemented,false);
  return{nativePassed:capture.nativePassed,callbacks:14,groups:G,projectionDocuments:2*G,svgPngAssets:6*G,canonicalCAD:cadPath,canonicalProjection:projectionPath,wholeImageQualified:false};
 }finally{rmSync(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){assert.equal(process.argv.length,3);const result=await runSubd14CompiledPublic(resolve(process.argv[2]));console.log(JSON.stringify(result));}
