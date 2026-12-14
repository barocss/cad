import assert from 'node:assert/strict';
import test from 'node:test';
import { pickViewRay, type ViewPickPreset } from '../src/app/viewPick';
import { rectanglePart } from '../src/engine/doc';

test('#3823 pickViewRay builds non-degenerate orthonormal basis when custom camera forward is collinear with ±Y up', () => {
  const box = rectanglePart(60, 40, 20); // [0..60] x [0..40] x [0..20]

  // 1. forward = [0, +1, 0] with collinear up = [0, 1, 0] and anti-parallel up = [0, -1, 0]
  for (const up of [[0, 1, 0], [0, -1, 0]] as const) {
    const centerPick = pickViewRay(box, {
      camera: { origin: [30, -100, 10], target: [30, 20, 10], up, fovDeg: 45, aspect: 1 },
      u: 0.5,
      v: 0.5,
    });
    const offPickA = pickViewRay(box, {
      camera: { origin: [30, -100, 10], target: [30, 20, 10], up, fovDeg: 45, aspect: 1 },
      u: 0.25,
      v: 0.75,
    });
    const offPickB = pickViewRay(box, {
      camera: { origin: [30, -100, 10], target: [30, 20, 10], up, fovDeg: 45, aspect: 1 },
      u: 0.75,
      v: 0.25,
    });

    for (const res of [centerPick, offPickA, offPickB]) {
      assert.equal(res.ok, true);
      if (!res.ok) continue;
      const d = res.ray.direction;
      assert.ok(d.every(Number.isFinite), `non-finite ray direction: ${JSON.stringify(d)}`);
      const norm = Math.hypot(d[0], d[1], d[2]);
      assert.ok(Math.abs(norm - 1) < 1e-4, `expected unit ray direction, got |d|=${norm}`);
    }

    if (centerPick.ok && offPickA.ok && offPickB.ok) {
      assert.equal(centerPick.hit, true);
      // Off-center rays MUST diverge symmetrically from the center ray (not collapse to [0, 1, 0]!)
      const diffA = Math.hypot(
        offPickA.ray.direction[0] - centerPick.ray.direction[0],
        offPickA.ray.direction[1] - centerPick.ray.direction[1],
        offPickA.ray.direction[2] - centerPick.ray.direction[2],
      );
      const diffB = Math.hypot(
        offPickB.ray.direction[0] - centerPick.ray.direction[0],
        offPickB.ray.direction[1] - centerPick.ray.direction[1],
        offPickB.ray.direction[2] - centerPick.ray.direction[2],
      );
      assert.ok(diffA > 0.1, `off-center ray A collapsed onto center ray: diff=${diffA}`);
      assert.ok(diffB > 0.1, `off-center ray B collapsed onto center ray: diff=${diffB}`);
      assert.notDeepEqual(offPickA.ray.direction, offPickB.ray.direction);
    }
  }

  // 2. forward = [0, -1, 0] with up = [0, 1, 0] AND forward = [0, 0, -1] with default up = [0, 0, 1]
  const negY = pickViewRay(box, {
    camera: { origin: [30, 140, 10], target: [30, 20, 10], up: [0, 1, 0] },
    u: 0.35,
    v: 0.65,
  });
  assert.equal(negY.ok, true);
  if (negY.ok) {
    assert.ok(Math.abs(Math.hypot(...negY.ray.direction) - 1) < 1e-4);
    assert.ok(Math.hypot(negY.ray.direction[0], negY.ray.direction[2]) > 0.05);
  }

  const negZ = pickViewRay(box, {
    camera: { origin: [30, 20, 120], target: [30, 20, 10] },
    u: 0.3,
    v: 0.7,
  });
  assert.equal(negZ.ok, true);
  if (negZ.ok) {
    assert.ok(Math.abs(Math.hypot(...negZ.ray.direction) - 1) < 1e-4);
    assert.ok(Math.hypot(negZ.ray.direction[0], negZ.ray.direction[1]) > 0.05);
  }
});

test('#3823 pickViewRay refuses zero/invalid cam.up and unknown view presets with structured VALUE refusal', () => {
  const box = rectanglePart(40, 30, 20);

  // Zero, near-zero, non-finite, and malformed cam.up
  for (const badUp of [
    [0, 0, 0],
    [1e-15, 0, 0],
    [Number.NaN, 0, 1],
    [0, Number.POSITIVE_INFINITY, 0],
    [0, 1],
    null,
  ]) {
    const res = pickViewRay(box, {
      camera: {
        origin: [20, -80, 10],
        target: [20, 15, 10],
        up: badUp as unknown as readonly [number, number, number],
      },
    });
    assert.equal(res.ok, false, `expected refusal for cam.up=${JSON.stringify(badUp)}`);
    assert.equal(res.hit, false);
    if (!res.ok) {
      assert.equal(res.refusal.code, 'VALUE');
    }
  }

  // Unsupported runtime view strings must refuse with VALUE instead of throwing TypeError
  for (const badView of ['isometric', '', 'TOP', 'perspective', 123]) {
    const res = pickViewRay(box, { view: badView as unknown as ViewPickPreset });
    assert.equal(res.ok, false, `expected VALUE refusal for view=${JSON.stringify(badView)}`);
    assert.equal(res.hit, false);
    if (!res.ok) {
      assert.equal(res.refusal.code, 'VALUE');
      assert.match(res.refusal.message, /unsupported view preset/i);
    }
  }

  // All 8 documented presets remain accepted
  const validPresets: readonly ViewPickPreset[] = [
    'front', 'back', 'top', 'bottom', 'right', 'left', 'iso', 'iso-opposite',
  ];
  for (const preset of validPresets) {
    const res = pickViewRay(box, { view: preset, u: 0.5, v: 0.5 });
    assert.equal(res.ok, true, `valid preset "${preset}" failed`);
    assert.equal(res.hit, true, `valid preset "${preset}" center should hit box`);
  }
});
