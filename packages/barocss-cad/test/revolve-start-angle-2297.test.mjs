import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { revolveProfile, revolveMassProperties, evaluateCadPart, emptyCadPart, checkBrep } from '../dist/index.js';

const rectProfile = [
  { kind: 'line', start: [10, 0] },
  { kind: 'line', start: [20, 0] },
  { kind: 'line', start: [20, 10] },
  { kind: 'line', start: [10, 10] },
];

describe('revolveProfile & revolveMassProperties startAngle (#2297)', () => {
  it('revolveProfile with startAngle=-90, angle=180 produces a symmetric half-ring centered on Z=0', () => {
    const input = {
      id: 'rev_sym',
      profile: rectProfile,
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 180,
      startAngle: -90,
    };
    const brep = revolveProfile(input);
    const check = checkBrep(brep);
    assert.equal(check.valid, true, `Expected valid B-rep, got ${JSON.stringify(check)}`);

    const mass = revolveMassProperties(input, 1);
    const oneSideMass = revolveMassProperties({ ...input, startAngle: 0 }, 1);
    assert.ok(Math.abs(mass.volume - oneSideMass.volume) < 1e-6, 'Volume must be invariant under startAngle');
    assert.ok(Math.abs(mass.centroid[2]) < 1e-9, `Symmetric revolve centroid Z should be 0, got ${mass.centroid[2]}`);
    assert.ok(mass.centroid[0] > 0, `Symmetric -90..+90 revolve centroid X should be > 0, got ${mass.centroid[0]}`);
  });

  it('revolveProfile with two-sided startAngle=-30, angle=120 sweeps from -30° to +90°', () => {
    const input = {
      id: 'rev_two',
      profile: rectProfile,
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 120,
      startAngle: -30,
    };
    const brep = revolveProfile(input);
    const check = checkBrep(brep);
    assert.equal(check.valid, true);

    const zs = brep.vertices.map(v => v.point[2]);
    const minZ = Math.min(...zs);
    const maxZ = Math.max(...zs);
    // At -30°, r=20 -> z = -20*sin(30°) = -10. At +90°, r=20 -> z = +20.
    assert.ok(Math.abs(minZ - (-10)) < 1e-6, `Expected minZ=-10, got ${minZ}`);
    assert.ok(Math.abs(maxZ - 20) < 1e-6, `Expected maxZ=20, got ${maxZ}`);

    const mass = revolveMassProperties(input, 1);
    const baseMass = revolveMassProperties({ ...input, startAngle: 0 }, 1);
    assert.ok(Math.abs(mass.volume - baseMass.volume) < 1e-6);
    assert.ok(mass.centroid[2] > 0, `Expected positive Z centroid for -30°..+90°, got ${mass.centroid[2]}`);
  });

  it('evaluateCadPart supports revolve feature with startAngle', () => {
    const res = evaluateCadPart({
      ...emptyCadPart(),
      features: [
        {
          id: 's1',
          kind: 'sketch',
          profile: 'rectangle',
          min: [10, 0],
          max: [20, 10],
        },
        {
          id: 'r1',
          kind: 'revolve',
          sketch: 's1',
          axis: { origin: [0, 0], direction: 'y' },
          angle: 120,
          startAngle: -60,
        },
      ],
    });
    assert.equal(res.outputs.length, 1);
    const out = res.outputs[0];
    assert.equal(checkBrep(out.brep).valid, true);
    const zs = out.brep.vertices.map(v => v.point[2]);
    assert.ok(Math.abs(Math.min(...zs) + Math.max(...zs)) < 1e-6, 'Symmetric revolve vertices must be symmetric in Z');
  });

  it('rejects out-of-range startAngle', () => {
    assert.throws(() => revolveProfile({
      id: 'bad',
      profile: rectProfile,
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 90,
      startAngle: 400,
    }));
  });
});
