import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as nativeAPI from '@barocss/cad';
import * as projection from '../src/index.js';
test('whole original sweep callback and all live outputs retain two bounded FRONT image witnesses',async()=>{
 const repositoryRoot=resolve(process.cwd(),'../..'),source=join(repositoryRoot,'packages/barocss-cad-projection/conformance');
 const {runOriginalSweep}:typeof import('../conformance/sweep-source.mjs')=await import(pathToFileURL(join(source,'sweep-source.mjs')).href);
 const {assertSweepPublicImages}:typeof import('../conformance/sweep-images.mjs')=await import(pathToFileURL(join(source,'sweep-images.mjs')).href);
 const capture=await runOriginalSweep({repositoryRoot,nativeAPI});assert.equal(capture.nativePassed,true);assert.equal(capture.callbackSettled,true);assert.equal(capture.originalFailed,false);assert.equal(capture.deferredReasonPresent,false);assert.equal(capture.sourceProof.wholeCallbackUnchanged,true);assert.equal(capture.calls.length,3);assert.deepEqual(capture.calls.map(row=>row.name),['evaluateCadPart','checkBrep','massPropertiesOf']);assert.ok(capture.outputs.length>0);assert.equal(capture.outputs[0].id,'w');
 const result=await assertSweepPublicImages(capture,projection);assert.equal(result.projectionCalls,2);assert.equal(result.renderCalls,6);assert.equal(result.sparseFrontWitnesses,true);assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.exactTorusClaim,false);
});
