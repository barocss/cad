import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as nativeAPI from '@barocss/cad';
import * as projection from '../src/index.js';
test('whole original Drive8: every actual direct wrapper and complete model output batch reaches CPU images',async()=>{
 const repositoryRoot=resolve(process.cwd(),'../..'),base=join(repositoryRoot,'packages/barocss-cad-projection/conformance');
 const {runOriginalDrive8}:typeof import('../conformance/drive8-source.mjs')=await import(pathToFileURL(join(base,'drive8-source.mjs')).href);
 const {assertDrive8PublicImages}:typeof import('../conformance/drive8-images.mjs')=await import(pathToFileURL(join(base,'drive8-images.mjs')).href);
 for(const name of ['document','window','OffscreenCanvas'])assert.equal(name in globalThis,false);
 // Own-data bindings keep exactly the already bundled public CAD value graph.
 const bindings=Object.freeze({sprocket:nativeAPI.sprocket,sprocketPitchDiameter:nativeAPI.sprocketPitchDiameter,timingPitchDiameter:nativeAPI.timingPitchDiameter,pulley:nativeAPI.pulley,openBeltLength:nativeAPI.openBeltLength,chainLinks:nativeAPI.chainLinks,beltBand:nativeAPI.beltBand,couplingEnvelope:nativeAPI.couplingEnvelope,driveRowProblem:nativeAPI.driveRowProblem,isDriveError:nativeAPI.isDriveError,checkBrep:nativeAPI.checkBrep,brepMassProperties:nativeAPI.brepMassProperties,evaluateSurface:nativeAPI.evaluateSurface,surfaceDomain:nativeAPI.surfaceDomain,evaluateCadPart:nativeAPI.evaluateCadPart,outputOf:nativeAPI.outputOf});
 for(const name of Object.keys(bindings) as (keyof typeof bindings)[]){assert.equal(bindings[name],nativeAPI[name]);assert.equal(typeof bindings[name],'function');const descriptor=Object.getOwnPropertyDescriptor(bindings,name);assert.ok(descriptor&&Object.hasOwn(descriptor,'value')&&!Object.hasOwn(descriptor,'get'));}
 const capture=await runOriginalDrive8({repositoryRoot,nativeAPI:bindings});
 assert.equal(capture.nativePassed,true,'All original native assertions, observation, source and cleanup must pass before 2D.');
 assert.equal(capture.callbacks.length,8);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceAfterExact,true);
 assert.equal(capture.sourceProof?.unit,'drive8');assert.equal(capture.sourceProof?.actualIsDriveError,nativeAPI.isDriveError);
 assert.equal(capture.acceptanceMode,'in-memory-original-assertions');assert.equal(capture.selectorValuesRetained,false);assert.equal(capture.originalClassImports,0);assert.equal(capture.originalPrivateImports,0);
 assert.equal(Object.hasOwn(capture,'exchangeRows'),false);
 const G=capture.producerGroups.length;assert.ok(G>0);assert.equal(G,capture.producerAttempts.filter(row=>row.callRow.outcome==='returned').length);
 for(const group of capture.producerGroups){assert.equal(group.complete,true);assert.equal(capture.producerAttempts[group.attempt].group,group);assert.equal(capture.calls[group.call].value,group.result);if(group.kind==='model'){assert.equal(group.result,group.snapshot?.snapshot);assert.equal(group.outputs,group.snapshot?.outputs);}else{assert.equal(group.result,group.binding?.wrapper);assert.equal(group.brep,group.binding?.brep);assert.equal(group.report,group.binding?.report);}}
 for(const row of [...capture.reportRows,...capture.predicateRows]){assert.equal(capture.calls[row.ordinal],row);assert.equal(capture.producerGroups.some(group=>group.call===row.ordinal),false);}
 // Original face-dependent domain and Point reports are measured, never thinned to a source guessed count.
 const domains=capture.reportRows.filter(row=>row.name==='surfaceDomain'&&row.outcome==='returned'),points=capture.reportRows.filter(row=>row.name==='evaluateSurface'&&row.outcome==='returned');
 assert.equal(points.length,97*domains.length);
 const result=await assertDrive8PublicImages(capture,projection);assert.deepEqual(result.errors,[]);assert.equal(result.cases.length,G);
 for(const count of [result.projectionAttempts,result.projectionReturns,result.projectionValidated])assert.equal(count,2*G);
 for(const count of [result.renderAttempts,result.renderReturns,result.renderValidated])assert.equal(count,6*G);
 assert.equal(result.meshGroups,0);assert.equal(result.sparseCIImplemented,false);assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);
});
