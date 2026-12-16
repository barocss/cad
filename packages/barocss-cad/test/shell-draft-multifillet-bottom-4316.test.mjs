import test from 'node:test';
import assert from 'node:assert/strict';
import { part, BarocssError } from '../dist/api/index.js';
import { checkBrep, evaluateCadPart, outputOf, tessellateBrep, validateExportMesh } from '../dist/index.js';

test('#4316: draft(5 deg) + side fillet(3) + top fillet(2) + bottom open shell(1.5) builds watertight shell without false WALL_TOO_THIN', () => {
  const solid = part('repro_draft_shell')
    .box({ w: 60, d: 50, h: 25 })
    .draft((b) => b.faces().vertical(), { angle: 5, pull: 'z' })
    .fillet((b) => b.edges().not(b.edges().horizontal()), { radius: 3 })
    .fillet((b) => b.edges().onFace(b.faces().top()), { radius: 2 });
  const shelled = solid.shell((b) => b.faces().bottom(), { t: 1.5 });

  const out = outputOf(evaluateCadPart(shelled.doc), shelled.doc.features.at(-1).id);
  const report = checkBrep(out.brep, { strict: true });
  assert.equal(report.valid, true, JSON.stringify(report.issues));
  assert.equal(out.brep.bodies.length, 1);
  assert.equal(report.counts.shells, 1);

  const solidVol = solid.mass({ density: 1 }).volume;
  const shellVol = shelled.mass({ density: 1 }).volume;
  assert.ok(shellVol > 0 && shellVol < 0.3 * solidVol, `expected hollowed shell volume ${shellVol} << solid volume ${solidVol}`);

  const mesh = tessellateBrep(out.brep);
  const validation = validateExportMesh(mesh, { format: 'stl' });
  assert.equal(validation.ok, true, JSON.stringify(validation.issues));
});

test('#4316 negative control: genuinely thin drafted solid still refuses with PARAMETER/WALL_TOO_THIN', () => {
  const thin = part('thin_draft_neg')
    .box({ w: 20, d: 20, h: 2 })
    .draft((b) => b.faces().vertical(), { angle: 5, pull: 'z' });
  assert.throws(
    () => thin.shell((b) => b.faces().bottom(), { t: 2.5 }),
    (err) => err instanceof BarocssError && err.code === 'PARAMETER',
  );
  // A drafted solid with a non-adjacent thin top face (h = 1.4 mm at top after cut, t = 2.0 mm) must still fail thinCheck.
  const thinRoof = part('thin_draft_roof')
    .box({ w: 40, d: 40, h: 1.4 })
    .draft((b) => b.faces().vertical(), { angle: 5, pull: 'z' });
  assert.throws(
    () => thinRoof.shell((b) => b.faces().bottom(), { t: 2.0 }),
    (err) => err instanceof BarocssError && err.code === 'PARAMETER',
  );
});
