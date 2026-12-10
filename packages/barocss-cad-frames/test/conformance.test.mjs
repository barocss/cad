import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  evaluateCadPart,
  exportStep,
  importStep,
  checkBrep,
  brepMassProperties,
  brepSurfaceArea,
  massPropertiesOf,
  checkOutput,
  surfaceAreaOf,
} from '@barocss/cad';
import { cutPiece, cutList, registerCadFramesOperations } from '../src/index.ts';

registerCadFramesOperations();

const root = resolve(process.cwd(), 'conformance');
const cases = readdirSync(root, { withFileTypes: true })
  .filter(d => d.isDirectory())
  .flatMap(d =>
    readdirSync(join(root, d.name))
      .filter(f => f.endsWith('.json'))
      .map(f => join(root, d.name, f)),
  )
  .sort();
const base = name => name.replace(/#\d+$/, '');

for (const file of cases) {
  const c = JSON.parse(readFileSync(file, 'utf8'));
  if (c.supersededBy) continue;
  test(`frame conformance ${c.id}: ${c.about}`, () => {
    assert.equal(`${c.step.toLowerCase()}-${file.split('/').pop().replace(/\.json$/, '')}`, c.id, 'id matches the file');
    if (c.expect.error) {
      assert.throws(
        () => evaluateCadPart(c.input.partDocument),
        e =>
          e.code === c.expect.error.code
          && (c.expect.error.category === undefined || e.details?.category === c.expect.error.category)
          && e.message.includes(c.expect.error.messageIncludes),
      );
      return;
    }
    const outputs = evaluateCadPart(c.input.partDocument).outputs;
    assert.equal(outputs.length, c.expect.outputs.length, 'outputs');
    c.expect.outputs.forEach((want, k) => {
      const o = outputs[k], m = massPropertiesOf(o), report = checkOutput(o);
      assert.equal(report.valid, true, report.issues[0]);
      assert.ok(
        Math.abs(m.volume - want.volume.value) <= Math.max(want.volume.relTol * Math.abs(want.volume.value), want.volume.absTol ?? 0),
        `output ${k} volume ${m.volume} vs ${want.volume.value}`,
      );
      m.centroid.forEach((x, i) => assert.ok(Math.abs(x - want.centroid.value[i]) <= want.centroid.absTol, `output ${k} centroid ${m.centroid} vs ${want.centroid.value}`));
      assert.equal(o.bodyCount, want.bodies, `output ${k} bodies`);
      assert.deepEqual(report.topology.map(t => ({ shells: t.shells, genus: t.genus })), want.topology, `output ${k} topology`);
      const names = o.brep.faces.map(f => base(f.name ?? f.id));
      if (want.faceNames) assert.deepEqual([...new Set(names)].sort(), want.faceNames, `output ${k} face names`);
      if (want.faceNamePattern) assert.ok(names.every(n => new RegExp(want.faceNamePattern).test(n)), `output ${k} face names match ${want.faceNamePattern}`);
      if (want.area) assert.ok(Math.abs(surfaceAreaOf(o) - want.area.value) <= want.area.relTol * want.area.value, `output ${k} area ${surfaceAreaOf(o)} vs ${want.area.value}`);
    });
    if (c.expect.cutList) {
      const w = c.expect.cutList;
      const list = cutList(outputs.filter(o => o.member).map(o => cutPiece(o)), { density: w.density });
      const close = (x, y, what) => assert.ok(Math.abs(x - y) <= w.absTol * Math.max(1, Math.abs(y)), `cut list ${what}: ${x} vs ${y}`);
      assert.equal(list.rows.length, w.rows.length, 'cut list rows');
      w.rows.forEach((r, i) => {
        const g = list.rows[i];
        assert.deepEqual([g.quantity, g.pieces, g.fromVolume], [r.quantity, r.pieces, r.fromVolume], `row ${i}`);
        close(g.axisLength, r.axisLength, `row ${i} axis`);
        close(g.longPoint, r.longPoint, `row ${i} long point`);
        close(g.mass, r.mass, `row ${i} mass`);
        r.ends.forEach((e, k) => {
          assert.equal(g.ends[k].kind, e.kind, `row ${i} end ${k}`);
          close(g.ends[k].mitre, e.mitre, `row ${i} end ${k} mitre`);
          close(g.ends[k].bevel, e.bevel, `row ${i} end ${k} bevel`);
        });
      });
      assert.equal(list.totals.quantity, w.totals.quantity);
      close(list.totals.axisLength, w.totals.axisLength, 'total length');
      close(list.totals.mass, w.totals.mass, 'total mass');
    }
    if (c.expect.stepRoundTrip) {
      const back = importStep(exportStep(outputs.map(o => o.brep), { name: c.id })), r = checkBrep(back, { strict: true }), tol = c.expect.stepRoundTrip.relTol;
      assert.equal(r.valid, true, `round trip: ${r.issues[0]}`);
      const v0 = outputs.reduce((s, o) => s + massPropertiesOf(o).volume, 0), a0 = outputs.reduce((s, o) => s + surfaceAreaOf(o), 0);
      assert.ok(Math.abs(brepMassProperties(back, 1).volume - v0) <= tol * v0, 'round-trip volume');
      assert.ok(Math.abs(brepSurfaceArea(back) - a0) <= tol * a0, 'round-trip area');
    }
  });
}
