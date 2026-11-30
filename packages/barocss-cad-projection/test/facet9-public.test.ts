import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as nativeAPI from '@barocss/cad';
import * as projection from '../src/index.js';
test('whole original Facet9: every actual direct/array/model/mesh group through public Scene',async()=>{
 const repositoryRoot=resolve(process.cwd(),'../..'),base=join(repositoryRoot,'packages/barocss-cad-projection/conformance');
 const {runOriginalFacet9}:typeof import('../conformance/facet9-source.mjs')=await import(pathToFileURL(join(base,'facet9-source.mjs')).href);
 const {assertFacet9PublicImages}:typeof import('../conformance/facet9-images.mjs')=await import(pathToFileURL(join(base,'facet9-images.mjs')).href);
 for(const name of ['document','window','OffscreenCanvas'])assert.equal(name in globalThis,false);
 const capture=await runOriginalFacet9({repositoryRoot,nativeAPI});
 assert.equal(capture.nativePassed,true,'Complete original assertions, observers, source and cleanup must pass.');
 assert.equal(capture.callbacks.length,9);assert.ok(capture.callbacks.every(row=>row.invoked&&row.settled&&!row.rejected));
 assert.equal(capture.sourceAfterExact,true);assert.equal(capture.acceptanceMode,'in-memory-original-assertions');
 assert.equal(capture.sourceProof?.actualCadPartError,nativeAPI.CadPartError);
 assert.deepEqual(capture.constantBindings,[{name:'FACET_PREVIEW_TRIANGLES',value:nativeAPI.FACET_PREVIEW_TRIANGLES},{name:'FACET_EXPLODE_TRIANGLES',value:nativeAPI.FACET_EXPLODE_TRIANGLES}]);
 const G=capture.producerGroups.length,returned=capture.producerAttempts.filter(row=>row.callRow.outcome==='returned');
 assert.ok(G>0);assert.equal(G,returned.length);assert.ok(capture.producerGroups.every(row=>row.complete));
 for(const group of capture.producerGroups){const attempt=capture.producerAttempts[group.attempt];assert.equal(attempt.group,group);assert.equal(attempt.callRow.value,group.result);}
 assert.equal(capture.producerGroups.filter(row=>row.kind==='model').length,capture.snapshots.length);
 for(const group of capture.producerGroups.filter(row=>row.kind==='breps')){assert.equal(group.length,group.breps?.length);assert.equal(group.length,group.occurrences?.length);}
 assert.ok(capture.reportRows.some(row=>row.name==='facetPieces'&&row.outcome==='returned'));
 // The complete original random classifier loop remains its own criterion; no guessed fixed call count.
 assert.ok(capture.reportRows.filter(row=>row.name==='classifyPointInFacets'&&row.outcome==='returned').length>1500);
 const result=await assertFacet9PublicImages(capture,projection);
 assert.deepEqual(result.errors,[]);assert.equal(result.cases.length,G);
 assert.equal(result.projectionAttempts,2*G);assert.equal(result.projectionReturns,2*G);assert.equal(result.projectionValidated,2*G);
 assert.equal(result.renderAttempts,6*G);assert.equal(result.renderReturns,6*G);assert.equal(result.renderValidated,6*G);
 assert.equal(result.wholeImageQualified,false);assert.equal(result.generalPhysicalQualified,false);assert.equal(result.sparseCIImplemented,false);
});
