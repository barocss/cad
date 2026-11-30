// Register fake-only controls through the existing Node/esbuild test runner.
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
const fixture:typeof import('../conformance/mesh4-controls.mjs')=
 await import(pathToFileURL(join(resolve(process.cwd(),'conformance'),'mesh4-controls.mjs')).href);
assert.equal(fixture.registeredControlCount,18);
