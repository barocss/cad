// Complete original owners; shared import rewrite and memory lifecycle stay unchanged.
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {createSewShellOwner} from './sew-shell-owner.mjs';
import {settleExactMemoryOwner} from './exact-source.mjs';
import {rewriteOwner} from './exact-rewrite.mjs';

export const SEW_SHELL_UNITS = Object.freeze({
  sew: {name: 'sew-solid.test.mjs', sha256: 'c9cdcab4cc627dff38b1ca0bed4a392e355a3985c52a46d8534558c35ed01ef2', registrations: 5},
  'shell-walls': {name: 'part-shell-walls.test.mjs', sha256: 'bf7254d86f828d27f3973d7c2ce7d319a48c42f2cf2e4df0095767e80bf20743', registrations: 3},
});
export function assertSewShellSource(unit, source) {
  assert.ok(Object.hasOwn(SEW_SHELL_UNITS, unit));
  assert.equal(createHash('sha256').update(source).digest('hex'), SEW_SHELL_UNITS[unit].sha256,
    'Review the whole original owner before changing its source pin.');
}
export const settleSewShellMemoryOwner = settleExactMemoryOwner;
export async function runOriginalSewShell({unit, repositoryRoot, nativeAPI, onEvent}) {
  assert.ok(Object.hasOwn(SEW_SHELL_UNITS, unit));
  const spec = SEW_SHELL_UNITS[unit], owner = createSewShellOwner({onEvent});
  let temp;
  const read = () => readFileSync(join(repositoryRoot, 'packages/barocss-cad/test', spec.name), 'utf8');
  const sourceGuard = () => {
    assertSewShellSource(unit, read());
    return {unit, owner: spec.name, sha256: spec.sha256};
  };
  return settleExactMemoryOwner({owner, expectedRegistrations: spec.registrations,
    sourceGuard, cleanup() { if (temp) rmSync(temp, {recursive: true, force: true}); },
    async initialize() {
      const source = read(); assertSewShellSource(unit, source);
      const ts = createRequire(join(repositoryRoot, 'package.json'))('typescript');
      const rewritten = rewriteOwner(source, ts);
      assert.equal(rewritten.inverseWholeSource, source);
      assert.equal(rewritten.registrations, spec.registrations);
      assert.equal(rewritten.changes.length, 3);
      owner.capture.sourceProof = {unit, owner: spec.name, sha256: spec.sha256,
        wholeNonImportBodyUnchanged: true, registrations: spec.registrations, imports: rewritten.changes};
      temp = mkdtempSync(join(tmpdir(), 'cad-sew-shell-conformance-'));
      writeFileSync(join(temp, 'original.mjs'), rewritten.generated, {flag: 'wx'});
      const module = await import(pathToFileURL(join(temp, 'original.mjs')).href);
      await module.initializeOriginal({owner, assertAPI: assert, nativeAPI, internalAPI: {}});
    },
  });
}
