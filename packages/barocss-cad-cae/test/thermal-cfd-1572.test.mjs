// #1572: 3D Steady/Transient Thermal Conduction & 2D D2Q9 LBM Fluid CFD verification tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  THERMAL_MATERIALS,
  solveThermalConduction3D,
  solveLbmCfd2D,
  buildLbmCollideStreamWgsl,
} from '../src/index.ts';

test('#1572 3D steady-state thermal conduction reproduces exact 1D linear temperature gradient and Fourier heat flux', () => {
  // Aluminum bar: L = 100 mm (0.1 m) along X, T(x=0) = 100°C, T(x=100) = 20°C, insulated sides
  // Exact Fourier heat flux: q = k * dT/dx = 167 * 80 / 0.1 = 133,600 W/m^2
  const res = solveThermalConduction3D({
    boundsMM: [[0, 0, 0], [100, 20, 20]],
    resolution: [10, 2, 2],
    material: 'aluminum-6061',
    boundaries: {
      minX: { kind: 'fixed-temp', tempC: 100 },
      maxX: { kind: 'fixed-temp', tempC: 20 },
    },
    mode: 'steady',
    toleranceC: 1e-6,
  });

  assert.equal(res.converged, true);
  assert.ok(Math.abs(res.meanTempC - 60) < 1e-3, `mean temp=${res.meanTempC} vs 60°C`);
  // Centerline cells (ix = 0..9) should follow T(x) = 100 - 80 * (ix + 0.5) / 10
  for (let ix = 0; ix < 10; ix++) {
    const expected = 100 - 80 * ((ix + 0.5) / 10);
    const actual = res.temperaturesC[ix];
    assert.ok(Math.abs(actual - expected) < 1e-3, `cell ${ix}: ${actual} vs ${expected}`);
  }
  const exactFlux = THERMAL_MATERIALS['aluminum-6061'].conductivityWPerMK * (80 / 0.1);
  assert.ok(Math.abs(res.maxHeatFluxWPerM2 - exactFlux) / exactFlux < 1e-3);
});

test('#1572 convective heat sink with localized IC heat source reaches steady thermal balance', () => {
  const res = solveThermalConduction3D({
    boundsMM: [[0, 0, 0], [60, 60, 10]],
    resolution: [6, 6, 3],
    material: 'aluminum-6061',
    boundaries: {
      maxZ: { kind: 'convection', hWPerM2K: 50, ambientTempC: 25 },
    },
    heatSources: [
      { boundsMM: [[20, 20, 0], [40, 40, 4]], powerW: 10 },
    ],
    mode: 'steady',
    toleranceC: 1e-5,
  });

  assert.equal(res.converged, true);
  assert.ok(Math.abs(res.totalHeatGenerationW - 10) < 1e-6);
  // Area of top face = 0.06 * 0.06 = 0.0036 m^2; 10 W / (50 * 0.0036) ≈ 55.6°C rise above 25°C -> ~80.6°C
  assert.ok(res.meanTempC > 75 && res.meanTempC < 88, `meanTempC=${res.meanTempC}`);
  assert.ok(res.maxTempC > res.minTempC);
});

test('#1572 transient thermal conduction heats up smoothly from initial ambient temperature', () => {
  const res = solveThermalConduction3D({
    boundsMM: [[0, 0, 0], [40, 10, 10]],
    resolution: [8, 2, 2],
    material: 'steel-a36',
    boundaries: {
      minX: { kind: 'fixed-temp', tempC: 200 },
      maxX: { kind: 'fixed-temp', tempC: 25 },
    },
    mode: 'transient',
    initialTempC: 25,
    durationSec: 2.0,
  });

  assert.equal(res.converged, true);
  assert.equal(res.simulatedTimeSec, 2.0);
  assert.ok(res.temperaturesC[0] > 140, 'hot end heats rapidly');
  assert.ok(res.temperaturesC[0] > res.temperaturesC[7], 'monotonic thermal wave along X');
});

test('#1572 2D D2Q9 LBM channel flow develops Poiseuille parabolic profile, obstacle drag, and WGSL kernel', () => {
  // 1. Clean Poiseuille channel flow: centerline speed > inlet mean speed (~1.5x at full development)
  const channel = solveLbmCfd2D({
    nx: 40,
    ny: 16,
    inletVelocityLU: 0.06,
    viscosityLU: 0.05,
    steps: 250,
  });
  const midX = 25;
  const centerU = channel.ux[Math.floor(16 / 2) * 40 + midX];
  const nearWallU = channel.ux[1 * 40 + midX];
  assert.ok(centerU > nearWallU * 1.5, `parabolic profile: center=${centerU} > nearWall=${nearWallU}`);
  assert.ok(channel.pressureDropLU > 0, `positive pressure drop along channel (got ${channel.pressureDropLU})`);
  assert.ok(channel.reynoldsNumber > 10);

  // 2. Flow past a circular cylinder obstacle produces positive drag force
  const nx = 44, ny = 20;
  const mask = new Uint8Array(nx * ny);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      if (Math.hypot(x - 14, y - 10) <= 3.2) mask[y * nx + x] = 1;
    }
  }
  const cylFlow = solveLbmCfd2D({
    nx,
    ny,
    inletVelocityLU: 0.06,
    viscosityLU: 0.04,
    steps: 180,
    solidMask: mask,
  });
  assert.ok(cylFlow.obstacleDragLU > 0, `expected positive drag on cylinder (got ${cylFlow.obstacleDragLU})`);
  assert.ok(cylFlow.maxSpeedLU > 0.06, 'flow accelerates around cylinder');

  // 3. WebGPU WGSL LBM kernel
  const wgsl = buildLbmCollideStreamWgsl(8, 8);
  assert.ok(wgsl.includes('@compute @workgroup_size(8, 8)'));
  assert.ok(wgsl.includes('fn lbm_d2q9_step'));
});

test('#1572 a contained sub-cell source deposits all prescribed power at both resolutions', () => {
  const input = {
    boundsMM: [[0, 0, 0], [20, 20, 20]], material: 'aluminum-6061',
    boundaries: { minZ: { kind: 'fixed-temp', tempC: 25 } },
    heatSources: [{ boundsMM: [[9.5, 9.5, 11], [10.5, 10.5, 12]], powerW: 10 }],
  };
  for (const n of [4, 8]) {
    const r = solveThermalConduction3D({ ...input, resolution: [n, n, n] });
    assert.ok(r.converged);
    assert.ok(Math.abs(r.totalHeatGenerationW - 10) < 1e-10);
    assert.ok(r.maxTempC > 25);
  }
  assert.throws(() => solveThermalConduction3D({
    ...input, resolution: [4, 4, 4], heatSources: [{ boundsMM: [[19, 1, 1], [21, 2, 2]], powerW: 10 }],
  }), /heatSources\[0\].*inside/);
  assert.throws(() => solveThermalConduction3D({
    ...input, resolution: [4, 4, 4], boundaries: {},
  }), /steady.*temperature reference/);
});

test('#1572 a transient straddling source distributes energy in proportion to overlap', () => {
  const r = solveThermalConduction3D({
    boundsMM: [[0, 0, 0], [20, 20, 20]], resolution: [4, 4, 4],
    material: 'aluminum-6061', boundaries: {}, mode: 'transient', initialTempC: 0,
    durationSec: 1e-8, heatSources: [{ boundsMM: [[9, 1, 1], [10.5, 2, 2]], powerW: 10 }],
  });
  assert.equal(r.iterations, 1);
  assert.ok(Math.abs(r.totalHeatGenerationW - 10) < 1e-10);
  assert.ok(r.temperaturesC[2] > 0);
  assert.ok(Math.abs(r.temperaturesC[1] / r.temperaturesC[2] - 2) < 1e-9);
  assert.equal(r.temperaturesC.filter(t => t > 0).length, 2);
});

test('#1572 open channel with periodic transverse boundaries preserves row symmetry', () => {
  const nx = 24, ny = 9;
  const r = solveLbmCfd2D({
    nx, ny, channelWalls: false, inletVelocityLU: 0.05, viscosityLU: 0.04, steps: 200,
  });
  assert.ok(r.ux.every(Number.isFinite) && r.density.every(x => x > 0));
  assert.ok(r.ux[12] > 0);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const i = y * nx + x;
      assert.ok(Math.abs(r.ux[i] - r.ux[x]) < 1e-12 && Math.abs(r.uy[i]) < 1e-12);
    }
  }
});

test('#5299 3D thermal conduction recovers exact half-cell wall heat flux on symmetric heated slab (nx=2 and nx=10)', () => {
  // L = 20 mm = 0.02 m, k = 50 W/(m*K), qDot = 1e6 W/m^3, minX & maxX fixed at 25 C -> q_wall = qDot * L / 2 = 10,000 W/m^2
  for (const nx of [2, 10]) {
    const res = solveThermalConduction3D({
      boundsMM: [[0, 0, 0], [20, 10, 10]],
      resolution: [nx, 2, 2],
      material: { name: 'SlabSteel', conductivityWPerMK: 50, densityKgPerM3: 7850, specificHeatJPerKgK: 500 },
      volumetricHeatWPerM3: 1e6,
      boundaries: {
        minX: { kind: 'fixed-temp', tempC: 25 },
        maxX: { kind: 'fixed-temp', tempC: 25 },
      },
      mode: 'steady',
    });
    assert.equal(res.converged, true);
    assert.ok(
      Math.abs(res.maxHeatFluxWPerM2 - 10_000) < 1e-2,
      `nx=${nx}: expected exact wall heat flux 10,000 W/m^2, got ${res.maxHeatFluxWPerM2}`,
    );
  }
});

test('#5299 solveLbmCfd2D refuses 100% blocked channel instead of accumulating unbounded mass', () => {
  const nx = 24;
  const ny = 12;
  const solidMask = new Uint8Array(nx * ny);
  const blockX = Math.floor(nx / 2);
  for (let y = 0; y < ny; y++) {
    solidMask[y * nx + blockX] = 1;
  }
  assert.throws(
    () => solveLbmCfd2D({ nx, ny, steps: 200, solidMask }),
    RangeError,
  );
});

test('#5173 symmetric heated slab heat flux (nx=2 & nx=20) and LBM cylinder wake mass conservation', () => {
  // 1) 10 x 100 x 100 mm slab (k=200), 100 W uniform heat source, minX=maxX=20 C -> exact wall flux = 5000 W/m^2
  for (const nx of [2, 20]) {
    const th = solveThermalConduction3D({
      material: { name: 'Al', conductivityWPerMK: 200, densityKgPerM3: 2700, specificHeatJPerKgK: 900 },
      boundsMM: [[0, 0, 0], [10, 100, 100]],
      resolution: [nx, 2, 2],
      heatSources: [{ id: 'chip', boundsMM: [[0, 0, 0], [10, 100, 100]], powerW: 100 }],
      boundaries: { minX: { kind: 'fixed-temp', tempC: 20 }, maxX: { kind: 'fixed-temp', tempC: 20 } },
    });
    assert.equal(th.converged, true);
    assert.ok(
      Math.abs(th.maxHeatFluxWPerM2 - 5000) < 1e-2,
      `nx=${nx}: expected exact 5000 W/m^2 wall heat flux, got ${th.maxHeatFluxWPerM2}`,
    );
  }

  // 2) LBM 2D cylinder wake mass conservation at steps=300 and steady steps=600
  const nx = 60, ny = 20;
  const mask = new Uint8Array(nx * ny);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      if (Math.hypot(x - 18, y - 10) <= 3.2) mask[y * nx + x] = 1;
    }
  }
  const checkFlux = (steps, maxRelErr) => {
    const lbm = solveLbmCfd2D({ nx, ny, steps, inletVelocityLU: 0.08, viscosityLU: 0.02, solidMask: mask });
    let fluxIn = 0, fluxOut = 0;
    for (let y = 1; y < ny - 1; y++) {
      fluxIn += lbm.density[y * nx + 2] * lbm.ux[y * nx + 2];
      fluxOut += lbm.density[y * nx + (nx - 3)] * lbm.ux[y * nx + (nx - 3)];
    }
    const relErr = Math.abs(fluxOut - fluxIn) / fluxIn;
    assert.ok(
      relErr < maxRelErr,
      `steps=${steps}: mass flux error ${(relErr * 100).toFixed(2)}% >= ${(maxRelErr * 100).toFixed(1)}% (fluxIn=${fluxIn.toFixed(4)}, fluxOut=${fluxOut.toFixed(4)})`,
    );
    assert.ok(lbm.pressureDropLU > 0, `steps=${steps}: expected positive pressure drop, got ${lbm.pressureDropLU}`);
    assert.ok(lbm.obstacleDragLU > 0, `steps=${steps}: expected positive cylinder drag, got ${lbm.obstacleDragLU}`);
  };
  checkFlux(300, 0.035);
  checkFlux(600, 0.005);
});
