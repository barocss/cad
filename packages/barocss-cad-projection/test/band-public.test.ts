import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as nativeAPI from '@barocss/cad';
import {evaluateSurfaceD1} from '../../barocss-cad/src/core/derivatives.js';
import {bandSurface,BandError} from '../../barocss-cad/src/features/band-surface.js';
import * as projection from '../src/index.js';
test('whole original Band19 retains every setup/direct/output occurrence and six distinct bounded CI rays',async()=>{
 const repositoryRoot=resolve(process.cwd(),'../..'),base=join(repositoryRoot,'packages/barocss-cad-projection/conformance');
 const {runOriginalBand}:typeof import('../conformance/band-source.mjs')=await import(pathToFileURL(join(base,'band-source.mjs')).href);
 const {assertBandPublicImages}:typeof import('../conformance/band-images.mjs')=await import(pathToFileURL(join(base,'band-images.mjs')).href);
 assert.equal('document' in globalThis,false);assert.equal('window' in globalThis,false);assert.equal('OffscreenCanvas' in globalThis,false);
 const capture=await runOriginalBand({repositoryRoot,nativeAPI,internalAPI:{evaluateSurfaceD1,bandSurface,BandError}});
 assert.equal(capture.nativePassed,true,'All original native assertions/observations/source/cleanup must pass.');assert.equal(capture.acceptanceMode,'in-memory-original-assertions');assert.equal(Object.hasOwn(capture,'finalNativeRecordDurable'),false);assert.equal(capture.callbacks.length,19);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceProof?.wholeNonImportBodyUnchanged,true);assert.equal(capture.sourceAfterExact,true);
 // Independently reviewed coverage after native acceptance; these are not native acceptance gates.
 const attempts=capture.producerAttempts.map(row=>row.callRow);assert.equal(attempts.length,80);for(const [api,returns,throws]of [['evaluateCadPart',39,21],['bandSurface',14,6]] as const){assert.equal(attempts.filter(row=>row.name===api&&row.outcome==='returned').length,returns);assert.equal(attempts.filter(row=>row.name===api&&row.outcome==='threw').length,throws);}
 assert.equal(capture.producerGroups.length,53);assert.equal(capture.snapshots.length,39);assert.equal(capture.outputs.length,108);assert.equal(capture.producerGroups.reduce((sum,group)=>sum+group.breps.length,0),122);assert.equal(capture.reportQueries.length,9);assert.equal(capture.calls.length,89);
 const result=await assertBandPublicImages(capture,projection);assert.deepEqual(result.errors,[]);assert.equal(result.cases.length,53);assert.equal(result.projectionAttempts,106);assert.equal(result.projectionCalls,106);assert.equal(result.projectionValidated,106);assert.equal(result.renderAttempts,318);assert.equal(result.renderCalls,318);assert.equal(result.renderValidated,318);assert.equal(result.boundedCIPoints,6);assert.equal(result.strongHistoricalPhysicalOracle,'HELD_MISSING_ORIGINAL_DEFAULT_REPORTS');assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);
});
