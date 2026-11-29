import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as nativeAPI from '@barocss/cad';
import {evaluateSurfaceD1} from '../../barocss-cad/src/core/derivatives.js';
import {brepBounds} from '../../barocss-cad/src/brep/brep-bounds.js';
import * as projection from '../src/index.js';
// These imports are bundled together by the existing runner, so public/internal CAD share one graph.
for(const unit of ['arc','straight'] as const)test('whole original exact '+unit+' sweep: all snapshots and bounded source-fixed images',async()=>{
 const repositoryRoot=resolve(process.cwd(),'../..'),base=join(repositoryRoot,'packages/barocss-cad-projection/conformance');
 const {runOriginalExactSweep}:typeof import('../conformance/exact-source.mjs')=await import(pathToFileURL(join(base,'exact-source.mjs')).href);
 const {assertExactPublicImages}:typeof import('../conformance/exact-images.mjs')=await import(pathToFileURL(join(base,'exact-images.mjs')).href);
 const capture=await runOriginalExactSweep({unit,repositoryRoot,nativeAPI,internalAPI:{evaluateSurfaceD1,brepBounds}});
 assert.equal(capture.nativePassed,true,'Complete original native unit must pass; capture retains every original failure.');assert.equal(capture.acceptanceMode,'in-memory-original-assertions');assert.equal(Object.hasOwn(capture,'finalNativeRecordDurable'),false);assert.equal(capture.callbacks.length,unit==='arc'?14:4);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));assert.equal(capture.sourceProof?.wholeNonImportBodyUnchanged,true);assert.equal(capture.sourceAfterExact,true);
 // Original assertions accept the native unit. These independent inventory checks do not rewrite native acceptance.
 assert.equal(capture.snapshots.length,unit==='arc'?40:11);assert.ok(capture.snapshots.every(row=>row.complete));
 const result=await assertExactPublicImages(capture,projection,{unit});
 assert.deepEqual(result.errors,[]);assert.equal(result.missingWitnessPairs.length,0);assert.equal(result.cases.length,capture.snapshots.length);assert.equal(result.projectionCalls,2*capture.snapshots.length);assert.equal(result.renderCalls,6*capture.snapshots.length);assert.equal(result.witnessPairs,unit==='arc'?27:9);assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.exactTorusClaim,false);
});
