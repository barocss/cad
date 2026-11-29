import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as nativeAPI from '@barocss/cad';
import * as projection from '../src/index.js';

test('whole original STEP native callback and all17 public projection cases retain bounded physical/image invariants',async()=>{
  // scripts/test.mjs sets cwd to this package; bundled import.meta paths point at its temporary output.
  const repositoryRoot=resolve(process.cwd(),'../..'),conformance=join(repositoryRoot,'packages/barocss-cad-projection/conformance');
  const {runOriginalStep}:typeof import('../conformance/step-source.mjs')=await import(pathToFileURL(join(conformance,'step-source.mjs')).href);
  const {assertStepPublicImages}:typeof import('../conformance/step-images.mjs')=await import(pathToFileURL(join(conformance,'step-images.mjs')).href);
  const capture=await runOriginalStep({repositoryRoot,nativeAPI});
  assert.equal(capture.nativePassed,true);assert.equal(capture.callbackSettled,true);assert.equal(capture.originalFailed,false);assert.equal(capture.deferredReasonPresent,false);
  assert.equal(capture.sourceProof.wholeCallbackUnchanged,true);assert.equal(capture.sourceProof.awaitedFixtureImports,2);
  assert.equal(capture.imports.length,14);assert.equal(capture.snapshots.length,3);
  for(const row of capture.snapshots){assert.equal(row.outputs,row.snapshot.outputs);for(let i=0;i<row.outputs.length;i++)assert.equal(row.breps[i],row.outputs[i].brep);}
  const result=await assertStepPublicImages(capture,projection);assert.equal(result.cases.length,17);assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);
});
