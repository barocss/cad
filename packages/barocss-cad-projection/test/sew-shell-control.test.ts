// Register the portable fake-only fixture through the existing Node/esbuild test runner.
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
const base=resolve(process.cwd(),'conformance');
const fixture:typeof import('../conformance/sew-shell-controls.mjs')=
  await import(pathToFileURL(join(base,'sew-shell-controls.mjs')).href);
assert.equal(fixture.registeredControlCount,15);
