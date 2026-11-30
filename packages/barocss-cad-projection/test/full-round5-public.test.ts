import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as nativeAPI from '@barocss/cad';
import * as projection from '../src/index.js';
test('whole original full-round5: every returned model/output reaches public single/four/small CPU images',async()=>{
 const repositoryRoot=resolve(process.cwd(),'../..'),base=join(repositoryRoot,'packages/barocss-cad-projection/conformance');
 const {runOriginalFullRound5}:typeof import('../conformance/full-round5-source.mjs')=await import(pathToFileURL(join(base,'full-round5-source.mjs')).href);
 const {assertFullRound5PublicImages}:typeof import('../conformance/full-round5-images.mjs')=await import(pathToFileURL(join(base,'full-round5-images.mjs')).href);
 for(const key of ['document','window','OffscreenCanvas'])assert.equal(key in globalThis,false);
 // Explicit own-data bindings of the same bundled CAD value graph; no second native import.
 const bindings=Object.freeze({evaluateCadPart:nativeAPI.evaluateCadPart,reevaluate:nativeAPI.reevaluate,loadCadPart:nativeAPI.loadCadPart,massPropertiesOf:nativeAPI.massPropertiesOf,checkOutput:nativeAPI.checkOutput,saveCadPart:nativeAPI.saveCadPart,outputOf:nativeAPI.outputOf,CadPartError:nativeAPI.CadPartError});
 for(const name of Object.keys(bindings) as (keyof typeof bindings)[]){assert.equal(bindings[name],nativeAPI[name]);assert.equal(typeof bindings[name],'function');const d=Object.getOwnPropertyDescriptor(bindings,name);assert.ok(d&&Object.hasOwn(d,'value')&&!Object.hasOwn(d,'get'));}
 const capture=await runOriginalFullRound5({repositoryRoot,nativeAPI:bindings});
 assert.equal(capture.nativePassed,true,'All original criteria, observation, source and cleanup must pass before2D.');
 assert.equal(capture.callbacks.length,5);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);
 assert.equal(capture.sourceProof?.directRegistrations,5);assert.equal(capture.sourceProof?.queuedRegistrations,5);assert.equal(capture.sourceProof?.actualCadPartError,nativeAPI.CadPartError);
 assert.equal(capture.acceptanceMode,'in-memory-original-assertions');assert.equal(capture.selectorValuesRetained,false);
 const G=capture.producerGroups.length;assert.ok(G>0);assert.equal(G,capture.producerAttempts.filter(row=>row.callRow.outcome==='returned').length);
 assert.equal(G,capture.snapshots.length);assert.ok(capture.producerGroups.every(row=>row.complete));
 for(const group of capture.producerGroups){assert.equal(group.kind,'model');assert.equal(capture.producerAttempts[group.attempt].group,group);assert.equal(capture.calls[group.call].value,group.result);assert.equal(group.outputs,group.snapshot?.outputs);assert.equal(group.result,group.snapshot?.snapshot);}
 assert.ok(capture.exchangeRows.length>0);for(const row of capture.exchangeRows){assert.equal(row.name,'saveCadPart');assert.equal(row.outcome,'returned');assert.equal(typeof row.value,'string');assert.ok(capture.calls.some(call=>call.name==='loadCadPart'&&call.args[0]===row.value));}
 const result=await assertFullRound5PublicImages(capture,projection);assert.deepEqual(result.errors,[]);assert.equal(result.cases.length,G);
 for(const count of [result.projectionAttempts,result.projectionReturns,result.projectionValidated])assert.equal(count,2*G);
 for(const count of [result.renderAttempts,result.renderReturns,result.renderValidated])assert.equal(count,6*G);
 assert.equal(result.meshGroups,0);assert.equal(result.sparseCIImplemented,false);assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);
});
