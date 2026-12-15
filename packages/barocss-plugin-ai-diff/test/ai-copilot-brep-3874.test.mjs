import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { compileCopilotGraphToBrep, runCopilot30PromptBenchmark } from '../src/index.ts';

function makeGraph({
  family = 'flange',
  W = 60,
  D = 40,
  H = 18,
  profile = 'rectangle',
  features = [],
}) {
  return {
    prompt: 'synthetic-test',
    family,
    material: 'Al-6061',
    process: 'cnc',
    parameters: [
      { name: 'W', valueMM: W, unit: 'mm', source: 'test' },
      { name: 'D', valueMM: D, unit: 'mm', source: 'test' },
      { name: 'H', valueMM: H, unit: 'mm', source: 'test' },
    ],
    features: [
      { id: 'f_sketch', kind: 'sketch', params: { profile } },
      { id: 'f_extrude', kind: 'extrude', params: { heightMM: H } },
      ...features,
    ],
  };
}

test('#3874 small circular parts without bore never inject ghost bores and oversized bores never exceed outerR', () => {
  // 1. W = 6 mm (outerR = 3) and W = 3 mm (outerR = 1.5), NO bore feature -> 0 holes, exact cylinder volume!
  for (const W of [6, 3]) {
    const H = 10;
    const res = compileCopilotGraphToBrep(makeGraph({ family: 'pin', W, D: W, H, profile: 'circle' }));
    assert.equal(res.holeCountBuilt, 0, `W=${W} without boreNode must build 0 holes`);
    assert.equal(res.check.valid, true);
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
    const vol = brepMassProperties(res.brep, 1).volume;
    const expectedVol = Math.PI * (0.5 * W) ** 2 * H;
    assert.ok(Math.abs(vol - expectedVol) / expectedVol < 1e-3, `W=${W}: volume ${vol} vs expected ${expectedVol}`);
  }

  // 2. Small circular parts WITH oversized bore -> bore clamped strictly inside outerR (or omitted if too tiny)
  for (const [W, boreDia] of [[3, 2.5], [6, 5.8], [1.5, 1.0], [60, 58]]) {
    const res = compileCopilotGraphToBrep(makeGraph({
      family: 'bushing',
      W,
      D: W,
      H: 10,
      profile: 'circle',
      features: [{ id: 'f_bore', kind: 'bore', params: { diameterMM: boreDia } }],
    }));
    assert.equal(res.check.valid, true, `W=${W}, bore=${boreDia} must compile valid B-Rep`);
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true, `W=${W}, bore=${boreDia} must pass strict checkBrep`);
    assert.ok(res.recoveredGeometry, `W=${W}, bore=${boreDia} should record bore recovery note`);
  }
});

test('#3874 rectangular shell cavity interference uses exact built cavity dimensions and supports 7-8 mounting holes', () => {
  // 1. Clamped wallT = 8.5 on 60x40x20 enclosure -> actual cavity iw=18.9, id=8.9; holes must not intersect cavity
  const shelled = compileCopilotGraphToBrep(makeGraph({
    family: 'enclosure',
    W: 60,
    D: 40,
    H: 20,
    profile: 'rectangle',
    features: [
      { id: 'f_shell', kind: 'shell', params: { thicknessMM: 8.5 } },
      { id: 'f_holes', kind: 'hole-pattern', params: { count: 4, diameterMM: 5 } },
    ],
  }));
  assert.equal(shelled.check.valid, true);
  assert.equal(checkBrep(shelled.brep, { strict: true }).valid, true);
  assert.ok(shelled.holeCountBuilt >= 1, 'shelled cavity built cleanly');

  // 2. Rectangular plate with 7 and 8 mounting holes builds ALL 7 and ALL 8 holes cleanly
  for (const count of [7, 8]) {
    const plate = compileCopilotGraphToBrep(makeGraph({
      family: 'plate',
      W: 120,
      D: 80,
      H: 12,
      profile: 'rectangle',
      features: [
        { id: 'f_holes', kind: 'hole-pattern', params: { count, diameterMM: 6 } },
      ],
    }));
    assert.equal(plate.holeCountBuilt, count, `expected all ${count} mounting holes to be built`);
    assert.equal(plate.check.valid, true);
    assert.equal(checkBrep(plate.brep, { strict: true }).valid, true);
  }
});

test('#3874 rejects non-finite dimensions and negative/non-finite feature params with RangeError and preserves 30-prompt benchmark', () => {
  for (const bad of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, 0, -10]) {
    assert.throws(() => compileCopilotGraphToBrep(makeGraph({ W: bad })), RangeError);
    assert.throws(() => compileCopilotGraphToBrep(makeGraph({ D: bad })), RangeError);
    assert.throws(() => compileCopilotGraphToBrep(makeGraph({ H: bad })), RangeError);
  }
  for (const bad of [Number.POSITIVE_INFINITY, Number.NaN, -2]) {
    assert.throws(
      () => compileCopilotGraphToBrep(makeGraph({
        profile: 'circle',
        features: [{ id: 'f_bore', kind: 'bore', params: { diameterMM: bad } }],
      })),
      RangeError,
    );
    assert.throws(
      () => compileCopilotGraphToBrep(makeGraph({
        features: [{ id: 'f_shell', kind: 'shell', params: { thicknessMM: bad } }],
      })),
      RangeError,
    );
    assert.throws(
      () => compileCopilotGraphToBrep(makeGraph({
        features: [{ id: 'f_holes', kind: 'hole-pattern', params: { count: 4, diameterMM: bad } }],
      })),
      RangeError,
    );
    assert.throws(
      () => compileCopilotGraphToBrep(makeGraph({
        features: [{ id: 'f_holes', kind: 'hole-pattern', params: { count: bad, diameterMM: 4 } }],
      })),
      RangeError,
    );
  }

  // Full 30-prompt standard mechanical parts benchmark remains 100% qualified
  const bench = runCopilot30PromptBenchmark();
  assert.equal(bench.qualified, true);
  assert.equal(bench.firstPassBrepValidRatePct, 100);
});

test('#4114 omits overlapping bolt-circle holes on small circular flanges while preserving valid larger flanges', () => {
  // Small circular flanges where 12 bolt-circle holes cannot fit without overlapping
  for (const W of [5, 6]) {
    const res = compileCopilotGraphToBrep(makeGraph({
      family: 'flange',
      W,
      D: W,
      H: 10,
      profile: 'circle',
      features: [{ id: 'f_holes', kind: 'hole-pattern', params: { count: 12, diameterMM: 1.0 } }],
    }));
    assert.equal(res.holeCountBuilt, 0, `W=${W} flange must omit overlapping 12-hole bolt circle`);
    assert.equal(res.recoveredGeometry, true, `W=${W} must flag recoveredGeometry`);
    assert.ok(
      res.recoveryNotes.some(note => note.toLowerCase().includes('omitted bolt-circle')),
      `W=${W} should record omitted bolt-circle recovery note, got: ${JSON.stringify(res.recoveryNotes)}`,
    );
    assert.equal(res.check.valid, true);
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  }

  // Tight bored flange where chord spacing is insufficient for 12 holes -> keeps bore, omits overlapping bolt holes
  const tightBored = compileCopilotGraphToBrep(makeGraph({
    family: 'flange',
    W: 12,
    D: 12,
    H: 10,
    profile: 'circle',
    features: [
      { id: 'f_bore', kind: 'bore', params: { diameterMM: 4 } },
      { id: 'f_holes', kind: 'hole-pattern', params: { count: 12, diameterMM: 2.0 } },
    ],
  }));
  assert.equal(tightBored.holeCountBuilt, 1, 'tight bored flange must keep center bore and omit overlapping bolt holes');
  assert.equal(tightBored.check.valid, true);
  assert.equal(checkBrep(tightBored.brep, { strict: true }).valid, true);

  // Normal flange preserves center bore + all 6 bolt-circle holes cleanly
  const normalFlange = compileCopilotGraphToBrep(makeGraph({
    family: 'flange',
    W: 60,
    D: 60,
    H: 12,
    profile: 'circle',
    features: [
      { id: 'f_bore', kind: 'bore', params: { diameterMM: 20 } },
      { id: 'f_holes', kind: 'hole-pattern', params: { count: 6, diameterMM: 6 } },
    ],
  }));
  assert.equal(normalFlange.holeCountBuilt, 7, 'normal flange should build 1 bore + 6 bolt holes');
  assert.equal(normalFlange.check.valid, true);
  assert.equal(checkBrep(normalFlange.brep, { strict: true }).valid, true);
});
