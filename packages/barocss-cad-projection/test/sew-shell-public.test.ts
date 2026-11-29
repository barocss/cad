import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as nativeAPI from '@barocss/cad';
import * as projection from '../src/index.js';

for (const unit of ['sew','shell-walls'] as const) {
  test('whole original '+unit+': every actual snapshot/import BRep through public Scene',async()=>{
    const repositoryRoot=resolve(process.cwd(),'../..');
    const base=join(repositoryRoot,'packages/barocss-cad-projection/conformance');
    const {runOriginalSewShell,SEW_SHELL_UNITS}:typeof import('../conformance/sew-shell-source.mjs')=
      await import(pathToFileURL(join(base,'sew-shell-source.mjs')).href);
    const {assertSewShellPublicImages}:typeof import('../conformance/sew-shell-images.mjs')=
      await import(pathToFileURL(join(base,'sew-shell-images.mjs')).href);
    assert.equal('document' in globalThis,false);
    assert.equal('window' in globalThis,false);
    assert.equal('OffscreenCanvas' in globalThis,false);
    const capture=await runOriginalSewShell({unit,repositoryRoot,nativeAPI});
    assert.equal(capture.nativePassed,true,'All original callbacks, assertions, observation, source and cleanup must pass.');
    assert.equal(capture.callbacks.length,SEW_SHELL_UNITS[unit].registrations);
    assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));
    assert.equal(capture.sourceAfterExact,true);
    assert.equal(capture.acceptanceMode,'in-memory-original-assertions');
    assert.equal(Object.hasOwn(capture,'finalNativeRecordDurable'),false);
    // Native inventory follows acceptance; G is the actual number of returned producers, not a source guess.
    const G=capture.producerGroups.length,models=capture.producerGroups.filter(row=>row.kind==='model');
    const direct=capture.producerGroups.filter(row=>row.kind==='brep');
    assert.ok(G>0);
    assert.equal(G,capture.producerAttempts.filter(row=>row.callRow.outcome==='returned').length);
    assert.ok(capture.producerGroups.every(row=>row.complete));
    assert.equal(models.length,capture.snapshots.length);
    if(unit==='sew') {
      assert.equal(direct.length,2,'Both original admitted dz0 face orders remain actual importStep BRep producers.');
      assert.equal(capture.exchangeRows.filter(row=>row.name==='exportStep'&&row.outcome==='returned').length,2);
      assert.equal(capture.exchangeRows.filter(row=>row.name==='exportStep'&&row.outcome==='threw').length,2);
    } else assert.equal(direct.length,0,'Original faceGeometry reports are not geometry producers.');
    const result=await assertSewShellPublicImages(capture,projection,{unit});
    assert.deepEqual(result.errors,[],'Every required actual Scene/render group must succeed without native input repair.');
    assert.equal(result.cases.length,G);
    assert.equal(result.projectionAttempts,2*G);
    assert.equal(result.projectionReturns,2*G);
    assert.equal(result.projectionValidated,2*G);
    assert.equal(result.renderAttempts,6*G);
    assert.equal(result.renderReturns,6*G);
    assert.equal(result.renderValidated,6*G);
    assert.equal(result.directBrepGroups,direct.length);
    assert.equal(result.wholeImageQualified,false);
    assert.equal(result.generalPhysicalQualified,false);
    assert.equal(result.sparseCIImplemented,false);
  });
}
