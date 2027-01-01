import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeBarocadAssemblyClearance,
  compileBarocad,
  decompileStudioDocToBarocad,
} from '../src/index.ts';

test('Assembly broadphase connectivity preserves floating_parts, disconnected MST max_air_gap, and min_z-only fast path across 30+ bodies', () => {
  const lines: string[] = [
    'box base_plate size=[400, 300, 10] anchor=base at=[0, 0, 0]',
  ];
  for (let i = 0; i < 26; i++) {
    const x = -150 + (i % 6) * 55;
    const y = -100 + Math.floor(i / 6) * 45;
    lines.push(`box post_${i} size=[16, 16, 20] anchor=base at=[${x}, ${y}, 10]`);
  }
  lines.push('box hover_a1 size=[14, 14, 10] anchor=base at=[-150, -100, 34.5]');
  lines.push('box hover_a2 size=[14, 14, 10] anchor=base at=[-150, -100, 44.5]');
  lines.push('box hover_b1 size=[12, 12, 10] anchor=base at=[224, 0, 2]');

  const minZOnlyRes = compileBarocad([...lines, 'check min_z == 0'].join('\n'));
  assert.equal(minZOnlyRes.ok, true);
  if (!minZOnlyRes.ok) return;
  assert.equal(minZOnlyRes.checks.length, 1);
  assert.equal(minZOnlyRes.checks[0]?.expr, 'min_z == 0');
  assert.equal(minZOnlyRes.checks[0]?.passed, true);
  assert.equal(minZOnlyRes.checks[0]?.lhs, 0);

  const fullRes = compileBarocad([
    ...lines,
    'check min_z == 0',
    'check floating_parts == 3',
    'check max_air_gap > 17.9',
    'check max_air_gap < 18.1',
  ].join('\n'));
  assert.equal(fullRes.ok, true);
  if (!fullRes.ok) return;
  assert.equal(fullRes.checks.every((c) => c.passed), true);
});

test('Default analyzeBarocadAssemblyClearance broadphase and early-exit preserve interference volume, tight curved clearance, and all-clear minClearanceMm', () => {
  const lines: string[] = [
    'box bed size=[500, 360, 12] anchor=base at=[0, 0, 0]',
  ];
  for (let i = 0; i < 32; i++) {
    const x = -200 + (i % 8) * 52;
    const y = -120 + Math.floor(i / 8) * 70;
    lines.push(`cylinder pin_${i} r=7 h=18 anchor=base at=[${x}, ${y}, 12]`);
  }
  lines.push('cylinder sleeve_a r=8 h=16 anchor=base at=[-220, 150, 12]');
  lines.push('cylinder sleeve_b r=6 h=16 anchor=base at=[-205.85, 150, 12]');
  lines.push('box clash_1 size=[10, 10, 10] anchor=base at=[220, 150, 12]');
  lines.push('box clash_2 size=[10, 10, 10] anchor=base at=[225, 150, 12]');

  const res = compileBarocad(lines.join('\n'));
  assert.equal(res.ok, true);
  if (!res.ok) return;

  const clr = analyzeBarocadAssemblyClearance(res);
  assert.equal(clr.pairs.length, (37 * 36) / 2);
  assert.equal(clr.hasInterference, true);
  assert.equal(clr.overlappingPairs.length, 1);
  assert.ok(Math.abs((clr.overlappingPairs[0]?.interferenceVolumeMm3 ?? 0) - 500) <= 1e-2);
  assert.equal(clr.overlappingPairs[0]?.exactVolumeStatus, 'measured');
  assert.equal(clr.tightClearancePairs.length, 1);
  assert.ok(Math.abs((clr.tightClearancePairs[0]?.minClearanceMm ?? 0) - 0.15) <= 1e-2);
  assert.equal(clr.floatingCount, 0);
  assert.ok(clr.maxAirGapMm <= 1e-9);

  const sepLines: string[] = [];
  for (let i = 0; i < 34; i++) {
    const x = (i % 6) * 40;
    const y = Math.floor(i / 6) * 40;
    sepLines.push(`box cell_${i} size=[10, 10, 10] anchor=base at=[${x}, ${y}, 0]`);
  }
  sepLines.push('box near_x1 size=[10, 10, 10] anchor=base at=[0, -40, 0]');
  sepLines.push('box near_x2 size=[10, 10, 10] anchor=base at=[13.25, -40, 0]');
  const sepRes = compileBarocad(sepLines.join('\n'));
  assert.equal(sepRes.ok, true);
  if (!sepRes.ok) return;
  const sepClr = analyzeBarocadAssemblyClearance(sepRes);
  assert.equal(sepClr.hasInterference, false);
  assert.ok(sepClr.minClearanceMm !== null && Math.abs(sepClr.minClearanceMm - 3.25) <= 1e-3);
  assert.equal(sepClr.pairs.length, (36 * 35) / 2);
});

test('Slice evaluation cache: incremental tryExtraNodeSlice snapshot reuse preserves round-trip body counts and volumes on multi-modifier parts', () => {
  const dsl = [
    'material al base="#2c333d" metalness=0.8 roughness=0.3',
    'material ink base="#f59e0b" metalness=0.1 roughness=0.45',
    'part dial_turret:',
    '  cylinder hub r=28 h=32 anchor=base at=[0, 0, 0] material=al',
    '  box lug_l size=[14, 34, 20] anchor=base at=[-16, 0, 32] material=al',
    '  box lug_r size=[14, 34, 20] anchor=base at=[16, 0, 32] material=al',
    '  union hub lug_l as u1',
    '  union u1 lug_r as body',
    '  hole body d=10 axis=x at=[0, 0, 42] through=true',
    '  emboss body text="A1" face=top size=4.5 depth=0.6 at=[-16, 0]',
    '  engrave body text="Z0" face=top size=4.5 depth=0.5 at=[16, 0]',
    '  scale_ticks body face=curved count=12 major_every=3 h=6 width=0.7 depth=0.3 mode=engrave',
    '  fillet body r=1.0 edges=top',
    '  chamfer body d=0.6 edges=bottom',
    '  scale_ticks body face=curved count=12 major_every=3 h=5 width=0.4 depth=0.1 mode=decal material=ink',
    'place dial_turret as t0 at=[-45, 0, 0]',
    'place dial_turret as t1 at=[45, 0, 0]',
  ].join('\n');

  const res = compileBarocad(dsl);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const dec = decompileStudioDocToBarocad(res.doc);
  const rt = compileBarocad(dec);
  assert.equal(rt.ok, true);
  if (!rt.ok) return;

  assert.equal(rt.evalResult?.ok, true);
  assert.equal(res.evalResult?.ok, true);
  if (!rt.evalResult?.ok || !res.evalResult?.ok) return;
  assert.equal(rt.evalResult.bodies.length, res.evalResult.bodies.length);
  const origVol = res.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  const rtVol = rt.evalResult.bodies.reduce((s, b) => s + (b.volume ?? 0), 0);
  assert.ok(origVol > 1000);
  assert.ok(Math.abs(origVol - rtVol) < 1e-2);
});
