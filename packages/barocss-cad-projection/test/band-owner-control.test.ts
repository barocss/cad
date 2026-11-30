// Registers the same generic controls as the standalone pure fixture. No CAD import.
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
const repositoryRoot=resolve(process.cwd(),'../..');
const controls:typeof import('../conformance/band-owner-controls.mjs')=await import(pathToFileURL(join(repositoryRoot,'packages/barocss-cad-projection/conformance/band-owner-controls.mjs')).href);
assert.equal(controls.registeredControlCount,17);
