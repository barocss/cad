import test from 'node:test';
import assert from 'node:assert/strict';
import { part } from '../dist/api/index.js';
import { checkBrep, evaluateCadPart, outputOf, tessellateBrep, validateExportMesh } from '../dist/index.js';

test('#4317: draft(10 deg) + vertical fillet(3) + top fillet(2) converges within station budget with strict watertight B-Rep', () => {
  const drafted = part('repro_draft10_fillet')
    .box({ w: 60, d: 50, h: 25 })
    .draft((b) => b.faces().vertical(), { angle: 10, pull: 'z' });
  const stage1 = drafted.fillet((b) => b.edges().not(b.edges().horizontal()), { radius: 3 });
  const stage2 = stage1.fillet((b) => b.edges().onFace(b.faces().top()), { radius: 2 });

  const out = outputOf(evaluateCadPart(stage2.doc), stage2.doc.features.at(-1).id);
  const report = checkBrep(out.brep, { strict: true });
  assert.equal(report.valid, true, JSON.stringify(report.issues));
  assert.equal(out.brep.bodies.length, 1);
  assert.equal(report.counts.shells, 1);

  const vol1 = stage1.mass({ density: 1 }).volume;
  const vol2 = stage2.mass({ density: 1 }).volume;
  assert.ok(vol2 > 0 && vol2 < vol1, `expected top fillet volume ${vol2} < stage1 volume ${vol1}`);

  const mesh = tessellateBrep(out.brep);
  const validation = validateExportMesh(mesh, { format: 'stl' });
  assert.equal(validation.ok, true, JSON.stringify(validation.issues));
});
