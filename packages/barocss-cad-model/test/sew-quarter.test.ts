import test from 'node:test';
import assert from 'node:assert/strict';
import { brepSurfaceArea, checkBrep, evaluateSurface } from '@barocss/cad';
import { part } from '../src/api';
import { partBreps } from '../src/engine/evaluate';
import { sewSnapshot } from '../src/engine/sew';
import { loadDirect } from '../src/engine/directModule';
import { quarterHousing } from './sew-quarter-fixture';

test('a quarter-cylinder housing closes on the inside rectangle of its rational wall', async () => {
  await loadDirect();
  const doc = quarterHousing(), direct = doc.direct!.objects.map(o => o.id), before = structuredClone(doc);
  const snap = sewSnapshot({ doc, direct });
  const body = part().sew(snap.surfaces, { tol: .00001 });
  const brep = partBreps(body.doc)[0].brep;
  const check = checkBrep(brep, { strict: true });
  assert.ok(check.valid, JSON.stringify(check.issues));
  assert.equal(brep.bodies[0].kind, 'solid');
  assert.ok(brep.shells[0].closed);
  assert.equal(brep.faces.length, 5);
  const wall = brep.faces[0].surface;
  assert.ok(wall.kind === 'surface');
  for (const edge of brep.edges) {
    const uses = brep.coedges.filter(c => c.edge === edge.id);
    assert.equal(uses.length, 2);
    assert.notEqual(uses[0].sense, uses[1].sense);
    assert.notEqual(uses[0].loop, uses[1].loop);
    assert.equal(uses[0].twin, uses[1].id);
  }
  assert.deepEqual(wall.knotsV, [.25, .25, .75, .75]);
  for (const v of [.25, .5, .75]) for (let i = 0; i <= 40; i++) {
    const [x,y,z] = evaluateSurface(wall, i / 40, v);
    assert.ok(Math.abs(Math.hypot(x,y) - 5) < 1e-8 && Math.abs(z - (16*v - 4)) < 1e-10);
  }
  const volume = body.mass({ density: 1 }).volume;
  // Face-selection areas use display triangles, not the native rational surface.
  const area = brepSurfaceArea(brep);
  assert.ok(Math.abs(volume - 50*Math.PI) < .05, String(volume));
  assert.ok(Math.abs(area - (80 + 32.5*Math.PI)) < .15, String(area));
  assert.throws(() => part().sew(snap.surfaces.slice(0, 4), { tol: .00001 }), /do not close/);
  const gap = structuredClone(doc);
  gap.direct!.objects[0].trims![0].uv.forEach(p => { if (p[1] === .75) p[1] -= .001 / 16; });
  assert.throws(() => part().sew(sewSnapshot({ doc: gap, direct }).surfaces, { tol: .00001 }), /do not close/);
  const triangle = structuredClone(doc);
  triangle.direct!.objects[0].trims![0].uv.pop();
  assert.throws(() => sewSnapshot({ doc: triangle, direct }), /single rectangular inside trims/);
  const outside = structuredClone(doc);
  outside.direct!.objects[0].trims![0].keep = 'outside';
  assert.throws(() => sewSnapshot({ doc: outside, direct }), /single rectangular inside trims/);
  assert.deepEqual(doc, before);
});
