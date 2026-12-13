import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brepMassProperties,
  carveSolidFromViews,
  checkBrep,
} from '../dist/index.js';

function slotLoop(length, height) {
  const r = height / 2;
  const half = length / 2 - r;
  return [
    { kind: 'line', start: [-half, -r] },
    { kind: 'arc', start: [half, -r], center: [half, 0], direction: 'ccw' },
    { kind: 'line', start: [half, r] },
    { kind: 'arc', start: [-half, r], center: [-half, 0], direction: 'ccw' },
  ];
}

function rectLoop(w, h) {
  return [
    { kind: 'line', start: [-w / 2, -h / 2] },
    { kind: 'line', start: [w / 2, -h / 2] },
    { kind: 'line', start: [w / 2, h / 2] },
    { kind: 'line', start: [-w / 2, h / 2] },
  ];
}

test('#3573 (1): equal-width 60 mm curved Slots (2-view & 3-view in any order) carve valid strict manifold solids without tangent crunode refusal', () => {
  const front = { plane: 'xz', outer: slotLoop(60, 24) };
  const side = { plane: 'yz', outer: slotLoop(30, 24) };
  const top = { plane: 'xy', outer: slotLoop(60, 30) };

  // 2-view Front XZ (60 mm) ∩ Top XY (60 mm): previously threw "the inputs touch at (30, 0, 0), where their curve crosses itself"
  const twoView = carveSolidFromViews([front, top], { id: 'eq_slot_2v' });
  assert.equal(twoView.check.valid, true, twoView.check.issues.join('; '));
  assert.equal(checkBrep(twoView.brep, { strict: true }).valid, true);
  assert.ok(twoView.volume > 30000, `expected substantial 2-view volume, got ${twoView.volume}`);
  assert.ok(Math.abs(twoView.bounds.max[0] - 30) < 1e-3, `expected xMax ~30, got ${twoView.bounds.max[0]}`);
  assert.ok(Math.abs(twoView.bounds.min[0] - (-30)) < 1e-3, `expected xMin ~-30, got ${twoView.bounds.min[0]}`);

  // 3-view equal-width curved Slots in EVERY input order
  const orders = [
    ['xz_yz_xy', [front, side, top]],
    ['xz_xy_yz', [front, top, side]],
    ['xy_xz_yz', [top, front, side]],
  ];
  const vols = [];
  for (const [label, views] of orders) {
    const res = carveSolidFromViews(views, { id: `eq_slot_${label}` });
    assert.equal(res.check.valid, true, `${label}: ${res.check.issues.join('; ')}`);
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true, `${label} strict check`);
    assert.ok(res.volume > 25000, `${label}: expected volume > 25000, got ${res.volume}`);
    vols.push(res.volume);
  }
  // All 3 view orderings agree on volume within 0.05%
  assert.ok(Math.abs(vols[0] - vols[1]) / vols[0] < 5e-4, `order volume drift: ${vols}`);
  assert.ok(Math.abs(vols[0] - vols[2]) / vols[0] < 5e-4, `order volume drift: ${vols}`);
});

test('#3573 (2): softFilletRadius (0.8, 1.5, 2.5 mm) genuinely fillets carved ridge edges, strictly reducing volume and increasing face count', () => {
  // (a) 2-view Front curved Slot × Side Rect across decimal radii
  const slotRectViews = [
    { plane: 'xz', outer: slotLoop(60, 24) },
    { plane: 'yz', outer: rectLoop(30, 24) },
  ];
  const crispSlot = carveSolidFromViews(slotRectViews, { id: 'sr_crisp' });
  assert.equal(crispSlot.check.valid, true);

  let prevVol = crispSlot.volume;
  for (const r of [0.8, 1.5, 2.5]) {
    const soft = carveSolidFromViews(slotRectViews, {
      id: `sr_r${String(r).replace('.', '_')}`,
      softFilletRadius: r,
    });
    assert.equal(soft.check.valid, true, `R=${r}: ${soft.check.issues.join('; ')}`);
    assert.equal(soft.softFillet?.applied, true, `R=${r} must report applied=true`);
    assert.ok((soft.softFillet?.appliedEdgeCount ?? 0) > 0, `R=${r} must apply > 0 edges`);
    assert.ok(soft.brep.faces.length > crispSlot.brep.faces.length, `R=${r} must increase face count (${soft.brep.faces.length} vs ${crispSlot.brep.faces.length})`);
    const vol = brepMassProperties(soft.brep, 1).volume;
    assert.ok(vol < prevVol - 1, `R=${r} must strictly reduce volume (${vol.toFixed(2)} < ${prevVol.toFixed(2)})`);
    prevVol = vol;
  }

  // (b) 3-view equal-width curved Slots: resilient per-chain waves fillet sharp ridges even when some seams are tangent
  const threeSlotViews = [
    { plane: 'xz', outer: slotLoop(60, 24) },
    { plane: 'yz', outer: slotLoop(30, 24) },
    { plane: 'xy', outer: slotLoop(60, 30) },
  ];
  const crisp3 = carveSolidFromViews(threeSlotViews, { id: 's3_crisp' });
  const soft3 = carveSolidFromViews(threeSlotViews, { id: 's3_soft', softFilletRadius: 1.5 });
  assert.equal(soft3.check.valid, true, soft3.check.issues.join('; '));
  assert.equal(soft3.softFillet?.applied, true, `3-view curved slots must fillet sharp ridges (${JSON.stringify(soft3.softFillet)})`);
  assert.ok((soft3.softFillet?.appliedEdgeCount ?? 0) > 0);
  assert.ok(soft3.brep.faces.length > crisp3.brep.faces.length, `expected more faces (${soft3.brep.faces.length} > ${crisp3.brep.faces.length})`);
  assert.ok(soft3.volume < crisp3.volume - 0.1, `expected lower volume (${soft3.volume.toFixed(2)} < ${crisp3.volume.toFixed(2)})`);
});
