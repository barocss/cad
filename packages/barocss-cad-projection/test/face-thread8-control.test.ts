import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
// Register the fixture at module scope, before creating the separate root count test.
const base=resolve(process.cwd(),'conformance');
const fixture:typeof import('../conformance/face-thread8-controls.mjs')=await import(pathToFileURL(join(base,'face-thread8-controls.mjs')).href);
test('register complete face-thread8 fake protocol/source controls',()=>{
 assert.equal(fixture.registeredControlCount,28);
});
