// Register the portable fake-only controls through the existing Node test route.
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
const fixture:typeof import('../conformance/facet9-controls.mjs')=
 await import(pathToFileURL(join(resolve(process.cwd(),'conformance'),'facet9-controls.mjs')).href);
assert.equal(fixture.registeredControlCount,26);
