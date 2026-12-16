import test from 'node:test';
import assert from 'node:assert/strict';
import { solveLbmCfd2D } from '../src/index.ts';

test('#4574: solveLbmCfd2D remains finite and stable in low-viscosity laminar range (viscosityLU = 0.004..0.006, Re ~ 224..280)', () => {
  // 1) Channel laminar flow at nu = 0.005 (Re = 224) and nu = 0.004 (Re = 280)
  for (const viscosityLU of [0.004, 0.005, 0.006]) {
    const ch = solveLbmCfd2D({
      nx: 40,
      ny: 16,
      inletVelocityLU: 0.08,
      viscosityLU,
      steps: 400,
      channelWalls: true,
    });
    const nanCount = ch.speed.filter((v) => !Number.isFinite(v)).length;
    assert.equal(nanCount, 0, `channel nu=${viscosityLU} must have 0 NaN cells`);
    assert.ok(Number.isFinite(ch.maxSpeedLU) && ch.maxSpeedLU > 0.05 && ch.maxSpeedLU < 0.4, `maxSpeedLU=${ch.maxSpeedLU}`);
    assert.ok(Number.isFinite(ch.pressureDropLU) && ch.pressureDropLU > 0, `pressureDropLU=${ch.pressureDropLU}`);
  }

  // 2) Cylinder obstacle flow at nu = 0.006 (Re = 240)
  const nx = 40, ny = 20;
  const mask = new Uint8Array(nx * ny);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      if (Math.hypot(x - 10, y - 10) <= 3) mask[y * nx + x] = 1;
    }
  }
  const obs = solveLbmCfd2D({
    nx,
    ny,
    inletVelocityLU: 0.08,
    viscosityLU: 0.006,
    steps: 400,
    channelWalls: true,
    solidMask: mask,
  });
  assert.equal(obs.speed.filter((v) => !Number.isFinite(v)).length, 0, 'obstacle flow must have 0 NaN cells');
  assert.ok(Number.isFinite(obs.maxSpeedLU) && obs.maxSpeedLU > 0.05, `obs maxSpeedLU=${obs.maxSpeedLU}`);
  assert.ok(Number.isFinite(obs.obstacleDragLU) && obs.obstacleDragLU > 0, `obstacleDragLU=${obs.obstacleDragLU}`);
  assert.ok(Number.isFinite(obs.pressureDropLU), `obs pressureDropLU=${obs.pressureDropLU}`);
});
