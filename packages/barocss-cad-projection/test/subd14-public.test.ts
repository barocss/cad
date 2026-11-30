// The bundled runner launches an unbundled compiled child; no CAD/native import in this parent.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {resolve,join} from 'node:path';
test('complete original SubD14 in one compiled public/private/Projection graph',()=>{
 const repositoryRoot=resolve(process.cwd(),'../..');
 const child=join(repositoryRoot,'packages/barocss-cad-projection/conformance/subd14-public-child.mjs');
 const output=execFileSync(process.execPath,[child,repositoryRoot],{cwd:repositoryRoot,encoding:'utf8',env:{...process.env,NODE_OPTIONS:'',NODE_PATH:''}});
 const result=JSON.parse(output.trim());assert.equal(result.nativePassed,true);assert.equal(result.callbacks,14);assert.equal(result.projectionDocuments,2*result.groups);assert.equal(result.svgPngAssets,6*result.groups);assert.equal(result.wholeImageQualified,false);
});
