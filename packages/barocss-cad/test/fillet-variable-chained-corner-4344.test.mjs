import test from 'node:test';
import assert from 'node:assert/strict';
import { part } from '../dist/api/index.js';
import { checkBrep, evaluateCadPart, outputOf, tessellateBrep, validateExportMesh } from '../dist/index.js';

test('#4344: chained adjacent variable-radius fillets (1->4 then 1->3) converge cleanly at arc-to-line spine junction', () => {
  const b = part('repro_chained_var_fillet').box({ w: 30, d: 30, h: 20 });
  const eX = b.edges().atZ(20).along('x').first().list()[0].names[0];
  const eY = b.edges().atZ(20).along('y').first().list()[0].names[0];

  const p1 = b.fillet((q) => q.edges().where((e) => e.names[0] === eX), { radius: 1, endRadius: 4 });
  const p2 = p1.fillet((q) => q.edges().where((e) => e.names[0] === eY), { radius: 1, endRadius: 3 });

  const out = outputOf(evaluateCadPart(p2.doc), p2.doc.features.at(-1).id);
  const report = checkBrep(out.brep, { strict: true });
  assert.equal(report.valid, true, JSON.stringify(report.issues));
  assert.equal(out.brep.bodies.length, 1);
  assert.equal(report.counts.shells, 1);

  const vol0 = b.mass({ density: 1 }).volume;
  const vol1 = p1.mass({ density: 1 }).volume;
  const vol2 = p2.mass({ density: 1 }).volume;
  assert.ok(vol2 > 0 && vol2 < vol1 && vol1 < vol0, `expected monotone volume decrease: ${vol0} > ${vol1} > ${vol2}`);

  const mesh = tessellateBrep(out.brep);
  const validation = validateExportMesh(mesh, { format: 'stl' });
  assert.equal(validation.ok, true, JSON.stringify(validation.issues));
});
