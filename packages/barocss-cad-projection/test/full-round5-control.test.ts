import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
// Register the fixture at module scope, before creating the separate root count test.
const base=resolve(process.cwd(),'conformance');
const fixture:typeof import('../conformance/full-round5-controls.mjs')=await import(pathToFileURL(join(base,'full-round5-controls.mjs')).href);
test('register complete full-round5 fake protocol/source controls',()=>{
 assert.equal(fixture.registeredControlCount,25);
});
