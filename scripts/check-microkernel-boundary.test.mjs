import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkMicrokernelBoundary } from './check-microkernel-boundary.mjs';

test('check-microkernel-boundary passes on the live workspace (0 hard violations, 0 new upward edges)', () => {
  const report = checkMicrokernelBoundary();
  assert.equal(report.ok, true, JSON.stringify({ hard: report.hardViolations, added: report.newFeatureEdges }));
  assert.equal(report.hardViolations.length, 0);
  assert.equal(report.newFeatureEdges.length, 0);
});

test('check-microkernel-boundary catches hard-forbidden part/, io/, domain packages, nurbs->features, and new brep->features edges', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-boundary-'));
  try {
    for (const sub of ['core', 'brep', 'nurbs', 'intersect', 'blend', 'mesh', 'features', 'part', 'io']) {
      mkdirSync(join(dir, 'packages/barocss-cad/src', sub), { recursive: true });
    }
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    writeFileSync(
      join(dir, 'scripts/microkernel-boundary-baseline.json'),
      JSON.stringify({ version: 1, legacyFeatureEdges: ['brep/allowed.ts -> features/prismatic-solid.js'] }),
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/brep/allowed.ts'),
      "import { x } from '../features/prismatic-solid.js'; export const a = x;\n",
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/brep/bad-new.ts'),
      "import { y } from '../features/new-generator.js'; export const b = y;\n",
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/core/bad-part.ts'),
      "import { p } from '../part/part-model.js'; export const c = p;\n",
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/mesh/bad-io.ts'),
      "import { s } from '../io/step.js'; export const d = s;\n",
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/blend/bad-pkg.ts'),
      "import { g } from '@barocss/cad-parts'; export const e = g;\n",
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/intersect/bad-intersect.ts'),
      "import { f } from '../features/revolve.js'; export const k = f;\n",
    );

    const report = checkMicrokernelBoundary(dir);
    assert.equal(report.ok, false);
    assert.equal(report.hardViolations.length, 4);
    assert.deepEqual(report.newFeatureEdges, ['brep/bad-new.ts -> features/new-generator.js']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
