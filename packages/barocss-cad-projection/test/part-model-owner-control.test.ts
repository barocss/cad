// Load the portable fake-only control fixture through the existing test runner.
import assert from 'node:assert/strict';import {resolve,join} from 'node:path';import {pathToFileURL} from 'node:url';
const base=resolve(process.cwd(),'conformance'),fixture:typeof import('../conformance/part-model-owner-controls.mjs')=await import(pathToFileURL(join(base,'part-model-owner-controls.mjs')).href);assert.equal(fixture.registeredControlCount,17);
