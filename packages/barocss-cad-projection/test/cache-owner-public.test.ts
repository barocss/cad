import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as nativeAPI from '@barocss/cad';
import * as projection from '../src/index.js';
test('whole original cache-owner3: both owner orders, every actual model/mesh Scene',async()=>{
 const repositoryRoot=resolve(process.cwd(),'../..'),base=join(repositoryRoot,'packages/barocss-cad-projection/conformance');
 const {runOriginalCacheOwner}:typeof import('../conformance/cache-owner-source.mjs')=await import(pathToFileURL(join(base,'cache-owner-source.mjs')).href);
 const {assertCacheOwnerPublicImages}:typeof import('../conformance/cache-owner-images.mjs')=await import(pathToFileURL(join(base,'cache-owner-images.mjs')).href);
 for(const key of ['document','window','OffscreenCanvas'])assert.equal(key in globalThis,false);
 // These are the same five public function refs in this bundled CAD/Projection graph, not another native import.
 const nativeBindings=Object.freeze({checkBrep:nativeAPI.checkBrep,evaluateCadPart:nativeAPI.evaluateCadPart,massPropertiesOf:nativeAPI.massPropertiesOf,reevaluate:nativeAPI.reevaluate,tessellateBrep:nativeAPI.tessellateBrep});
 for(const name of Object.keys(nativeBindings) as (keyof typeof nativeBindings)[]){assert.equal(nativeBindings[name],nativeAPI[name]);assert.equal(typeof nativeBindings[name],'function');const d=Object.getOwnPropertyDescriptor(nativeBindings,name);assert.ok(d&&Object.hasOwn(d,'value')&&!Object.hasOwn(d,'get'));}
 const capture=await runOriginalCacheOwner({repositoryRoot,nativeAPI:nativeBindings});
 assert.equal(capture.nativePassed,true,'All original criteria, observation, source and cleanup must pass before2D.');assert.equal(capture.callbacks.length,3);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);
 assert.equal(capture.sourceProof?.directRegistrations,1);assert.equal(capture.sourceProof?.queuedRegistrations,3);assert.equal(capture.sourceProof?.authoredTestCallSites,2);assert.equal(capture.acceptanceMode,'in-memory-original-assertions');
 const G=capture.producerGroups.length;assert.ok(G>0);assert.equal(G,capture.producerAttempts.filter(row=>row.callRow.outcome==='returned').length);assert.ok(capture.producerGroups.every(row=>row.complete));
 assert.equal(capture.producerGroups.filter(row=>row.kind==='model').length,capture.snapshots.length);
 for(const group of capture.producerGroups){assert.equal(capture.producerAttempts[group.attempt].group,group);assert.equal(capture.calls[group.call].value,group.result);if(group.kind==='mesh'){assert.equal(group.meshSourceBrep,capture.calls[group.call].args[0]);assert.equal(capture.calls[group.call].args.length,1,'Original default tessellation options stay omitted.');assert.equal(group.meshPolicy?.open,false);assert.ok(group.sourceOutputOccurrences?.every(row=>row.brep===group.meshSourceBrep));}}
 for(const row of capture.calls.filter(row=>row.name==='checkBrep'))assert.deepEqual(row.args[1],{strict:true});
 const result=await assertCacheOwnerPublicImages(capture,projection);assert.deepEqual(result.errors,[]);assert.equal(result.cases.length,G);
 for(const value of [result.projectionAttempts,result.projectionReturns,result.projectionValidated])assert.equal(value,2*G);
 for(const value of [result.renderAttempts,result.renderReturns,result.renderValidated])assert.equal(value,6*G);
 assert.equal(result.sparseCIImplemented,false);assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);
});
