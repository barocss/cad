import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as nativeAPI from '@barocss/cad';
import * as projection from '../src/index.js';
test('complete original Mesh4 with observed awaited import and every actual mesh/BRep/model Scene',async()=>{
 const repositoryRoot=resolve(process.cwd(),'../..'),base=join(repositoryRoot,'packages/barocss-cad-projection/conformance');
 const {runOriginalMesh4}:typeof import('../conformance/mesh4-source.mjs')=await import(pathToFileURL(join(base,'mesh4-source.mjs')).href);
 const {assertMesh4PublicImages}:typeof import('../conformance/mesh4-images.mjs')=await import(pathToFileURL(join(base,'mesh4-images.mjs')).href);
 assert.equal('document'in globalThis,false);assert.equal('window'in globalThis,false);assert.equal('OffscreenCanvas'in globalThis,false);
 // The bundled import namespace can expose compiler getters. Bind only the original required functions
 // as own data, preserving their exact identities in this same bundled CAD/Projection graph.
 const nativeBindings=Object.freeze({
  brepFromTriangles:nativeAPI.brepFromTriangles,
  readObj:nativeAPI.readObj,
  readStl:nativeAPI.readStl,
  encodeBinaryStl:nativeAPI.encodeBinaryStl,
  brepMassProperties:nativeAPI.brepMassProperties,
  checkBrep:nativeAPI.checkBrep,
  isMeshBrepError:nativeAPI.isMeshBrepError,
  exportStep:nativeAPI.exportStep,
  outputOf:nativeAPI.outputOf,
  massPropertiesOf:nativeAPI.massPropertiesOf,
  evaluateCadPart:nativeAPI.evaluateCadPart,
 });
 for(const name of Object.keys(nativeBindings) as (keyof typeof nativeBindings)[]){
  const descriptor=Object.getOwnPropertyDescriptor(nativeBindings,name);
  assert.ok(descriptor&&Object.hasOwn(descriptor,'value')&&!Object.hasOwn(descriptor,'get')&&!Object.hasOwn(descriptor,'set'));
  assert.equal(typeof descriptor.value,'function');
  assert.equal(descriptor.value,nativeAPI[name]);
  assert.equal(nativeBindings[name],nativeAPI[name]);
 }
 const capture=await runOriginalMesh4({repositoryRoot,nativeAPI:nativeBindings});
 assert.equal(capture.nativePassed,true,'All four original callbacks, expected refusals, source and observer/cleanup checks must pass.');
 assert.equal(capture.callbacks.length,4);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);
 assert.equal(capture.acceptanceMode,'in-memory-original-assertions');assert.equal(Object.hasOwn(capture,'finalNativeRecordDurable'),false);
 assert.equal(capture.sourceProof?.wholeOriginalSourceInverseExact,true);assert.equal(capture.sourceProof?.staticImportReplacements,3);assert.equal(capture.sourceProof?.dynamicImportExpressionReplacements,1);
 assert.equal(capture.importBindings.length,1);assert.equal(capture.importBindings[0].callback,3);assert.equal(capture.importBindings[0].outcome,'returned');assert.equal(capture.importBindings[0].namespaceImported,false);assert.equal(capture.importBindings[0].nativeInvoked,false);
 const G=capture.producerGroups.length;assert.ok(G>0);assert.equal(G,capture.producerAttempts.filter(row=>row.callRow.outcome==='returned').length);assert.ok(capture.producerGroups.every(row=>row.complete));
 assert.ok(capture.producerGroups.some(row=>row.api==='readObj'));assert.ok(capture.producerGroups.some(row=>row.api==='readStl'&&row.indices===null));assert.ok(capture.producerGroups.some(row=>row.api==='brepFromTriangles'));assert.ok(capture.producerGroups.some(row=>row.api==='evaluateCadPart'));
 assert.equal(capture.selectorValuesRetained,false);
 const result=await assertMesh4PublicImages(capture,projection);assert.deepEqual(result.errors,[]);
 assert.equal(result.cases.length,G);assert.equal(result.projectionAttempts,2*G);assert.equal(result.projectionReturns,2*G);assert.equal(result.projectionValidated,2*G);assert.equal(result.renderAttempts,6*G);assert.equal(result.renderReturns,6*G);assert.equal(result.renderValidated,6*G);
 assert.equal(result.meshGroups,capture.producerGroups.filter(row=>row.kind==='mesh').length);assert.equal(result.directBrepGroups,capture.producerGroups.filter(row=>row.kind==='brep').length);
 assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.sparseCIImplemented,false);
});
