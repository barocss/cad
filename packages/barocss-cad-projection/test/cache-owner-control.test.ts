import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
const fixture:typeof import('../conformance/cache-owner-controls.mjs')=await import(pathToFileURL(join(resolve(process.cwd(),'conformance'),'cache-owner-controls.mjs')).href);
assert.equal(fixture.registeredControlCount,26);
