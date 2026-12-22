import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { part, BarocssError } from '../src/api';
import { emptyDoc, withNode } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { commandById, type Ctx } from '../src/app/commands';
import {
  FEATURE_PATTERN_TARGET_KINDS,
  isEarlierFeaturePatternSource,
  isEarlierHoleFeaturePatternSource,
  resolveFeaturePatternSourceFromNames,
  resolvePickedFeaturePatternSource,
} from '../src/doc/validate';
import { resolvedFeaturePatternSource } from '../src/app/commandsFaceAndBlendBuilders';
import { runTool } from '../src/chat/tools';
import type { DocPlane } from '../src/doc/types';

const close = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) <= 1e-6 * Math.max(1, Math.abs(expected)), `${actual} vs ${expected}`);

function assertStrictValidSingleBody(doc: ReturnType<typeof emptyDoc>, expectedVolume: number, expectWarning = false) {
  const result = evaluateDoc(doc, 1);
  assert.ok(result.ok, result.ok ? '' : result.error.detail);
  assert.equal(result.bodies.length, 1);
  close(result.bodies[0].volume!, expectedVolume);
  const warnings = (result.bodies[0].notes ?? []).filter(n => n.warning);
  if (expectWarning) {
    assert.ok(warnings.length >= 1, 'expected a warning note on BodyResult.notes');
  } else {
    assert.equal(warnings.length, 0, `unexpected warnings: ${JSON.stringify(warnings)}`);
  }
  const breps = partBreps(doc);
  assert.equal(breps.length, 1);
  const report = checkBrep(breps[0].brep, { strict: true });
  assert.ok(report.valid, `strict checkBrep failed: ${report.issues.join('; ')}`);
  return result;
}

test('Issue #1177 repro 1: linear, fill, curve, and rectangular feature patterns admit native hole features', async () => {
  // Exact reproduction from Issue #1177
  let d1 = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 30] });
  d1 = withNode(d1, { kind: 'extrude', sketch: 0, height: 10 });
  d1 = withNode(d1, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [12, 15], radius: 3 });
  const baseHoleDoc = d1;
  const linearDoc = withNode(baseHoleDoc, {
    kind: 'linear-feature-pattern',
    parent: { node: 2, side: 'solid' },
    axis: 'x',
    spacing: 18,
    count: 4,
  });

  const holeVol = Math.PI * 9 * 10;
  assertStrictValidSingleBody(linearDoc, 24000 - 4 * holeVol, false);

  // Fill feature pattern on native hole
  const fillDoc = withNode(baseHoleDoc, {
    kind: 'fill-feature-pattern',
    parent: { node: 2, side: 'solid' },
    region: { points: [[5, 5], [75, 5], [75, 25], [5, 25]] },
    anchor: [12, 15],
    spacing: 18,
    count: 4,
    spacing2: 10,
    count2: 1,
  });
  assertStrictValidSingleBody(fillDoc, 24000 - 4 * holeVol, false);

  // Curve feature pattern on native hole
  const curveDoc = withNode(baseHoleDoc, {
    kind: 'curve-feature-pattern',
    parent: { node: 2, side: 'solid' },
    path: { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [54, 0, 0]], weights: [1, 1] },
    spacing: 18,
    count: 4,
  });
  assertStrictValidSingleBody(curveDoc, 24000 - 4 * holeVol, false);

  // Rectangular feature pattern on native hole + .bcad save/open round-trip
  let dRect = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] });
  dRect = withNode(dRect, { kind: 'extrude', sketch: 0, height: 10 });
  dRect = withNode(dRect, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [12, 12], radius: 3 });
  dRect = withNode(dRect, {
    kind: 'rectangular-feature-pattern',
    parent: { node: 2, side: 'solid' },
    axis: 'x',
    spacing: 18,
    count: 3,
    axis2: 'y',
    spacing2: 16,
    count2: 2,
  });
  assertStrictValidSingleBody(dRect, 32000 - 6 * holeVol, false);
  const reopened = await readStudioFile(encodeStudioFile(linearDoc));
  assert.ok('doc' in reopened, JSON.stringify(reopened));
  assertStrictValidSingleBody(reopened.doc, 24000 - 4 * holeVol, false);
});

test('union boss feature qualifies across Studio commands, agent add_features, and linear/fill/curve/rectangular patterns', async () => {
  let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 30] });
  d = withNode(d, { kind: 'extrude', sketch: 0, height: 10 });
  d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [8, 10], max: [16, 20] });
  d = withNode(d, { kind: 'extrude', sketch: 2, height: 8, from: 10 });
  d = withNode(d, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } });

  const plateVol = 80 * 30 * 10;
  const bossVol = 8 * 10 * 8;
  const linDoc = withNode(d, {
    kind: 'linear-feature-pattern',
    parent: { node: 4, side: 'solid' },
    axis: 'x',
    spacing: 18,
    count: 4,
  });
  assertStrictValidSingleBody(linDoc, plateVol + 4 * bossVol, false);

  const fillDoc = withNode(d, {
    kind: 'fill-feature-pattern',
    parent: { node: 4, side: 'solid' },
    region: { points: [[5, 5], [75, 5], [75, 25], [5, 25]] },
    anchor: [12, 15],
    spacing: 18,
    count: 3,
    spacing2: 10,
    count2: 1,
  });
  assertStrictValidSingleBody(fillDoc, plateVol + 3 * bossVol, false);

  const curveDoc = withNode(d, {
    kind: 'curve-feature-pattern',
    parent: { node: 4, side: 'solid' },
    path: { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [36, 0, 0]], weights: [1, 1] },
    spacing: 18,
    count: 3,
  });
  assertStrictValidSingleBody(curveDoc, plateVol + 3 * bossVol, false);

  // Studio command UI path on a union boss body
  const evalBoss = evaluateDoc(d, 1);
  assert.ok(evalBoss.ok);
  const ctx: Ctx = { doc: d, bodies: evalBoss.bodies, selection: { faces: [], edges: [], bodies: [0] } };
  const cmd = commandById('linear-feature-pattern')!;
  assert.equal(cmd.available(ctx).ok, true);
  const built = cmd.build!(ctx, { axis: 'x', spacing: 18, count: 4 });
  assertStrictValidSingleBody(built, plateVol + 4 * bossVol, false);

  // Agent tool path on a hole body (both run_command and add_features), plus refusal on standalone extrude
  let holeSeed = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 30] });
  holeSeed = withNode(holeSeed, { kind: 'extrude', sketch: 0, height: 10 });
  holeSeed = withNode(holeSeed, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [12, 15], radius: 3 });
  const evalHole = evaluateDoc(holeSeed, 1);
  assert.ok(evalHole.ok);
  const evaluate = async (candidate: typeof holeSeed) => evaluateDoc(candidate, 1);
  const cmdRes = await runTool(
    { doc: holeSeed, bodies: evalHole.bodies },
    'run_command',
    { command: 'linear-feature-pattern', bodies: [evalHole.bodies[0].key], values: { axis: 'x', spacing: 18, count: 4 } },
    evaluate,
  );
  assert.ok(!cmdRes.isError, cmdRes.content);
  assertStrictValidSingleBody(cmdRes.state.doc, plateVol - 4 * (Math.PI * 9 * 10), false);

  const addRes = await runTool(
    { doc: holeSeed, bodies: evalHole.bodies },
    'add_features',
    { features: [{ kind: 'linear-feature-pattern', parent: { node: 2, side: 'solid' }, axis: 'x', spacing: 18, count: 4 }] },
    evaluate,
  );
  assert.ok(!addRes.isError, addRes.content);
  assertStrictValidSingleBody(addRes.state.doc, plateVol - 4 * (Math.PI * 9 * 10), false);

  // Standalone box / extrude remains refused
  const standalone = part('box only').box({ w: 60, d: 30, h: 10 });
  assert.throws(
    () => standalone.linearFeaturePattern({ axis: 'x', spacing: 15, count: 3 }),
    e => e instanceof BarocssError && e.code === 'BAD_REFERENCE',
  );
});

test('Issue #1177 repro 2: off-plane axis patterns on YZ plate warn cleanly while maintaining strict B-rep', () => {
  const yz: DocPlane = { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] };
  let d2 = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30], plane: yz });
  d2 = withNode(d2, { kind: 'extrude', sketch: 0, height: 15 });
  d2 = withNode(d2, { kind: 'sketch', profile: 'rectangle', min: [8, 10], max: [14, 20], plane: yz });
  d2 = withNode(d2, { kind: 'extrude', sketch: 2, height: 20, from: -2 });
  d2 = withNode(d2, { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } });

  const offPlaneLinear = withNode(d2, {
    kind: 'linear-feature-pattern',
    parent: { node: 4, side: 'solid' },
    axis: 'x',
    spacing: 14,
    count: 3,
  });
  const offRes = assertStrictValidSingleBody(offPlaneLinear, 21600, true);
  assert.match(offRes.bodies[0].notes!.find(n => n.warning)!.text, /zero volume change/i);

  const inPlaneLinear = withNode(d2, {
    kind: 'linear-feature-pattern',
    parent: { node: 4, side: 'solid' },
    axis: 'y',
    spacing: 14,
    count: 3,
  });
  assertStrictValidSingleBody(inPlaneLinear, 22500 - 3 * 900, false);

  const offPlaneCurve = withNode(d2, {
    kind: 'curve-feature-pattern',
    parent: { node: 4, side: 'solid' },
    path: { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [40, 0, 0]], weights: [1, 1] },
    spacing: 14,
    count: 3,
  });
  const curveRes = assertStrictValidSingleBody(offPlaneCurve, 21600, true);
  assert.match(curveRes.bodies[0].notes!.find(n => n.warning)!.text, /zero volume change/i);

  const offPlaneFill = withNode(d2, {
    kind: 'fill-feature-pattern',
    parent: { node: 4, side: 'solid' },
    region: { points: [[100, 100], [130, 100], [130, 130], [100, 130]] },
    anchor: [0, 0],
    spacing: 14,
    count: 3,
    spacing2: 14,
    count2: 2,
  });
  assertStrictValidSingleBody(offPlaneFill, 21600, true);
});

test('#1211: earlier raised-boss union, union.left lineage traversal, 3D boss-face picking, and profile-relief target admission', () => {
  assert.equal(FEATURE_PATTERN_TARGET_KINDS.has('profile-relief'), true);

  // Build: n0/n1 base plate -> n2 hole -> n3/n4 raised boss -> n5 union(left: n2, right: n4) -> n6 second hole
  let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-50, -40], max: [50, 40] });
  d = withNode(d, { kind: 'extrude', sketch: 0, height: 10 }); // n1
  d = withNode(d, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [-38, 28], radius: 3 }); // n2
  d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [-40, -30], max: [-32, -22] }); // n3
  d = withNode(d, { kind: 'extrude', sketch: 3, height: 6, from: 10 }); // n4 (boss tool)
  d = withNode(d, { kind: 'union', left: { node: 2, side: 'solid' }, right: { node: 4, side: 'solid' } }); // n5 (raised boss union)
  d = withNode(d, { kind: 'hole', parent: { node: 5, side: 'solid' }, center: [38, 28], radius: 3 }); // n6 (downstream hole)

  const parentRef = { node: 6, side: 'solid' as const };
  // 1. Lineage traversal crosses union.left to reach earlier hole n2 AND reaches earlier union boss n5
  assert.equal(isEarlierHoleFeaturePatternSource({ node: 2, side: 'solid' }, parentRef, d.nodes), true);
  assert.equal(isEarlierFeaturePatternSource({ node: 5, side: 'solid' }, parentRef, d.nodes), true);

  // 2. 3D boss-tool face/edge picking (n4.top, n4.side0, n6.face|n4.side0) resolves to consuming union n5
  assert.deepEqual(resolvePickedFeaturePatternSource(4, parentRef, d.nodes), { node: 5, side: 'solid' });
  assert.deepEqual(resolveFeaturePatternSourceFromNames(['n4.top'], parentRef, d.nodes), { node: 5, side: 'solid' });
  assert.deepEqual(resolveFeaturePatternSourceFromNames(['n6.side0', 'n4.side0'], parentRef, d.nodes), { node: 5, side: 'solid' });

  // 3. Command availability & build via 3D boss-face pick across Linear, Rectangular, and Circular Feature Patterns
  const evaluated = evaluateDoc(d, 1);
  assert.ok(evaluated.ok, evaluated.ok ? '' : evaluated.error.detail);
  const body = evaluated.bodies[0];
  const bossFaceIdx = body.mesh.faces.findIndex(f => f.name.startsWith('n4.'));
  assert.ok(bossFaceIdx >= 0, 'expected a 3D face prefixed with boss tool n4.');
  const ctx: Ctx = {
    doc: d,
    bodies: evaluated.bodies,
    selection: { bodies: [0], faces: [{ body: 0, face: bossFaceIdx }], edges: [], vertices: [] },
  };
  assert.deepEqual(resolvedFeaturePatternSource(ctx, parentRef, true), { node: 5, side: 'solid' });

  const linCmd = commandById('linear-feature-pattern')!;
  const rectCmd = commandById('rectangular-feature-pattern')!;
  const circCmd = commandById('circular-feature-pattern')!;
  assert.equal(linCmd.available(ctx).ok, true);
  assert.equal(rectCmd.available(ctx).ok, true);
  assert.equal(circCmd.available(ctx).ok, true);

  const plateVol = 100 * 80 * 10;
  const bossVol = 8 * 8 * 6;
  const twoHolesVol = 2 * Math.PI * 9 * 10;

  const linDoc = linCmd.build(ctx, { axis: 'x', spacing: 18, count: 3 });
  assertStrictValidSingleBody(linDoc, plateVol + 3 * bossVol - twoHolesVol, false);

  const rectDoc = rectCmd.build(ctx, { axis: 'x', spacing: 18, count: 2, axis2: 'y', spacing2: 20, count2: 2 });
  assertStrictValidSingleBody(rectDoc, plateVol + 4 * bossVol - twoHolesVol, false);

  const circDoc = circCmd.build(ctx, { axis: 'z', count: 2, span: 180, px: 0, py: 0, pz: 0 });
  assertStrictValidSingleBody(circDoc, plateVol + 2 * bossVol - twoHolesVol, false);
});
