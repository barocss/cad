import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  BAROCAD_SYSTEM_PROMPT,
  buildBarocadDownloadFilename,
  compileBarocad,
  evaluateBarocadExpr,
  extractBarocadBlock,
  stripBarocadBlock,
  updateBarocadParam,
} from '../src/index.ts';

const BUGATTI_MULTI_PART = `
param len = 180 [120..260]
param width = 84 [60..120]
param wheelbase = 104 [80..150]
param wheel_r = 16 [10..24]
param wheel_w = 12 [8..18]

material paint base="#0b3d91" metalness=0.82 roughness=0.22
material rubber base="#1f2937" metalness=0.05 roughness=0.78
material alloy base="#d1d5db" metalness=0.92 roughness=0.20

render:
  look dark-rim
  exposure 1.12
  rim 0.85
  roughness 0.25
  camera iso

part chassis material=paint:
  sketch side on xz:
    polygon [[-90,10], [-82,28], [-30,34], [15,48], [62,36], [90,18], [90,10]]
  extrude hull from side depth=width symmetric=true
  box rear_wing size=[14, width*0.92, 4] at=[-78, 0, 44] material=rubber

part wheel:
  cylinder tire r=wheel_r h=wheel_w axis=y material=rubber
  cylinder rim r=wheel_r*0.62 h=wheel_w+1 axis=y material=alloy

place wheel as wheel_fl at=[wheelbase/2, width/2-4, wheel_r]
place wheel as wheel_fr at=[wheelbase/2, -width/2+4, wheel_r]
place wheel as wheel_rl at=[-wheelbase/2, width/2-4, wheel_r]
place wheel as wheel_rr at=[-wheelbase/2, -width/2+4, wheel_r]
check wheel_r * 2 < len * 0.4
`;

test('compiles multi-part Bugatti script with material, render, part/place, and check into real B-Rep solids', () => {
  const res = compileBarocad(BUGATTI_MULTI_PART);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;

  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.params.length, 5);
  assert.deepEqual(res.parts, ['chassis', 'wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr']);
  assert.equal(res.materials.length, 3);
  assert.equal(res.checks.length, 1);
  assert.equal(res.checks[0].passed, true);
  assert.equal(res.evaluatedBodyCount, 10); // 2 chassis bodies + 4 * 2 wheel bodies

  assert.ok(res.render);
  assert.equal(res.render.look, 'dark-rim');
  assert.equal(res.render.exposure, 1.12);
  assert.equal(res.render.rim, 0.85);
  assert.equal(res.render.roughness, 0.25);
  assert.equal(res.render.camera, 'iso');
  assert.ok(res.render.bodyAppearances);
  assert.equal(Object.keys(res.render.bodyAppearances).length, 10);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  assert.equal(evalRes.bodies.length, 10);
  for (const body of evalRes.bodies) {
    assert.ok(body.mesh.positions.length > 0, `expected mesh for ${body.key}`);
    assert.ok(Number.isFinite(body.volume) && body.volume > 0, `expected positive volume for ${body.key}, got ${body.volume}`);
    assert.ok(res.doc.bodies?.[body.key], `expected doc.bodies entry for evaluated body key "${body.key}"`);
    assert.ok(res.render.bodyAppearances?.[body.key], `expected render.bodyAppearances entry for evaluated body key "${body.key}"`);
  }
});

test('updateBarocadParam round-trips wheel_r and increases evaluated B-Rep volume', () => {
  const baseRes = compileBarocad(BUGATTI_MULTI_PART);
  assert.equal(baseRes.ok, true);
  if (!baseRes.ok) return;
  const baseEval = evaluateDoc(baseRes.doc, 1);
  assert.equal(baseEval.ok, true);
  if (!baseEval.ok) return;
  const baseVol = baseEval.bodies.reduce((sum, b) => sum + (b.volume ?? 0), 0);

  const updatedSource = updateBarocadParam(BUGATTI_MULTI_PART, 'wheel_r', 22);
  assert.match(updatedSource, /param wheel_r = 22 \[10\.\.24\]/);

  const updatedRes = compileBarocad(updatedSource);
  assert.equal(updatedRes.ok, true);
  if (!updatedRes.ok) return;
  const wheelParam = updatedRes.params.find((p) => p.name === 'wheel_r');
  assert.equal(wheelParam?.value, 22);
  assert.equal(wheelParam?.min, 10);
  assert.equal(wheelParam?.max, 24);

  const updatedEval = evaluateDoc(updatedRes.doc, 1);
  assert.equal(updatedEval.ok, true);
  if (!updatedEval.ok) return;
  const updatedVol = updatedEval.bodies.reduce((sum, b) => sum + (b.volume ?? 0), 0);
  assert.ok(updatedVol > baseVol, `expected larger wheel_r volume (${updatedVol}) > base (${baseVol})`);

  // Non-finite parameter updates are ignored safely
  assert.equal(updateBarocadParam(BUGATTI_MULTI_PART, 'wheel_r', Number.NaN), BUGATTI_MULTI_PART);
  assert.equal(updateBarocadParam(BUGATTI_MULTI_PART, 'wheel_r', Number.POSITIVE_INFINITY), BUGATTI_MULTI_PART);

  // Preserves `//` comments, `#` comments, and `[min..max]` ranges
  assert.equal(
    updateBarocadParam('param offset = 10 // wheel offset\nbox b size=[10,10,10]', 'offset', 15),
    'param offset = 15 // wheel offset\nbox b size=[10,10,10]',
  );
  assert.equal(
    updateBarocadParam('param wall = 4 # min thickness\nbox b size=[10,10,10]', 'wall', 6.5),
    'param wall = 6.5 # min thickness\nbox b size=[10,10,10]',
  );
});

test('compiles smooth loft and mirror across xz into valid B-Rep solids', () => {
  const src = `
material carbon base="#111827" metalness=0.25 roughness=0.45

sketch s1 on xy at=[0, 20, 0]:
  rect w=30 h=16
sketch s2 on xy at=[0, 20, 25]:
  rect w=20 h=12
sketch s3 on xy at=[0, 20, 50]:
  rect w=10 h=8

loft half_pod from [s1, s2, s3] smooth=true material=carbon
mirror full_pod from half_pod across xz
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.ok(res.evaluatedBodyCount >= 1);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  assert.ok(evalRes.bodies.length >= 1);
  const totalVol = evalRes.bodies.reduce((acc, b) => acc + (b.volume ?? 0), 0);
  assert.ok(totalVol > 1000, `expected mirrored loft total volume > 1000, got ${totalVol}`);
  for (const body of evalRes.bodies) {
    assert.ok(res.doc.bodies?.[body.key], `expected doc.bodies entry for mirrored loft key "${body.key}"`);
    assert.ok(res.render?.bodyAppearances?.[body.key], `expected render.bodyAppearances entry for mirrored loft key "${body.key}"`);
  }
});

test('compiles revolve and all solid primitives (box, cylinder, sphere, cone, torus)', () => {
  const src = `
sketch profile on xz:
  polygon [[10, 0], [20, 0], [16, 15], [10, 15]]
revolve vase from profile axis=y angle=360 at=[-60, 0, 0]

box b size=[20, 10, 8] at=[0, 0, 0]
cylinder c r=6 h=15 axis=z at=[30, 0, 0]
sphere s r=8 at=[60, 0, 0]
cone k1 r1=8 r2=3 h=14 axis=z at=[90, 0, 0]
cone k2 r1=7 h=14 axis=z at=[120, 0, 0]
torus t R=14 r=4 axis=z at=[160, 0, 0]
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.evaluatedBodyCount, 7);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  assert.equal(evalRes.bodies.length, 7);
  for (const body of evalRes.bodies) {
    assert.ok(body.volume > 0, `expected positive volume for ${body.key}`);
  }
});

test('compiles booleans (union, subtract, intersect) and edge ops (fillet, chamfer) with expected volume deltas', () => {
  const subtractSrc = `
box block size=[40, 40, 20]
cylinder hole r=10 h=30 axis=z
subtract block hole
fillet block r=1.5
`;
  const subRes = compileBarocad(subtractSrc);
  assert.equal(subRes.ok, true, subRes.ok ? '' : subRes.errors.join('; '));
  if (!subRes.ok) return;
  const subEval = evaluateDoc(subRes.doc, 1);
  assert.equal(subEval.ok, true);
  if (!subEval.ok) return;
  assert.equal(subEval.bodies.length, 1);
  const blockVol = 40 * 40 * 20;
  const holeVol = Math.PI * 10 * 10 * 20;
  assert.ok(subEval.bodies[0].volume < blockVol - holeVol * 0.8, `expected subtracted volume < ${blockVol - holeVol * 0.8}, got ${subEval.bodies[0].volume}`);

  const unionIntersectSrc = `
box a size=[20, 20, 20] at=[0, 0, 0]
box b size=[20, 20, 20] at=[10, 0, 0]
union a b as joined
chamfer joined d=1
`;
  const uiRes = compileBarocad(unionIntersectSrc);
  assert.equal(uiRes.ok, true, uiRes.ok ? '' : uiRes.errors.join('; '));
  if (!uiRes.ok) return;
  const uiEval = evaluateDoc(uiRes.doc, 1);
  assert.equal(uiEval.ok, true);
  if (!uiEval.ok) return;
  assert.equal(uiEval.bodies.length, 1);
  assert.ok(uiEval.bodies[0].volume > 20 * 20 * 20, 'union volume must exceed single box');

  const interSrc = `
box a size=[20, 20, 20] at=[0, 0, 0]
box b size=[20, 20, 20] at=[10, 0, 0]
intersect a b as overlap
`;
  const interRes = compileBarocad(interSrc);
  assert.equal(interRes.ok, true, interRes.ok ? '' : interRes.errors.join('; '));
  if (!interRes.ok) return;
  const interEval = evaluateDoc(interRes.doc, 1);
  assert.equal(interEval.ok, true);
  if (!interEval.ok) return;
  assert.equal(interEval.bodies.length, 1);
  assert.ok(Math.abs(interEval.bodies[0].volume - 10 * 20 * 20) < 50, `expected overlap volume ~4000, got ${interEval.bodies[0].volume}`);
});

test('evaluateBarocadExpr is safe (zero eval) and rejects invalid/malicious expressions', () => {
  assert.equal(evaluateBarocadExpr('2 + 3 * 4', {}), 14);
  assert.equal(evaluateBarocadExpr('-(10 - 4) / 2', {}), -3);
  assert.ok(Math.abs(evaluateBarocadExpr('sin(pi / 2) + sqrt(16) + abs(-3) + min(5, 2) + max(1, 9)', {}) - 19) < 1e-9);
  assert.equal(evaluateBarocadExpr('w * 2 + h', { w: 12, h: 5 }), 29);

  assert.throws(() => evaluateBarocadExpr('10 / 0', {}), /Division by zero/);
  assert.throws(() => evaluateBarocadExpr('unknown_param + 1', {}), /Unknown parameter/);
  assert.throws(() => evaluateBarocadExpr('evil(1)', {}), /Unknown function/);
  assert.throws(() => evaluateBarocadExpr('process.exit(1)', {}), /Unexpected character|Unknown/);
  assert.throws(() => evaluateBarocadExpr('constructor', {}), /Unknown parameter/);
  assert.throws(() => evaluateBarocadExpr('constructor(1)', {}), /Unknown function "constructor"/);
  assert.throws(() => evaluateBarocadExpr('toString(1)', {}), /Unknown function "toString"/);
  assert.throws(() => evaluateBarocadExpr('1; 2', {}), /Unexpected character/);
  assert.throws(() => evaluateBarocadExpr('('.repeat(70) + '1' + ')'.repeat(70), {}), /nesting too deep/);
  assert.throws(() => evaluateBarocadExpr('-'.repeat(20000) + '1', {}), /nesting too deep/);
});

test('extractBarocadBlock, stripBarocadBlock, buildBarocadDownloadFilename, and BAROCAD_SYSTEM_PROMPT work cleanly', () => {
  const md = 'Here is your bracket:\n```barocad\nbox b size=[10,10,10]\n```\nDone.';
  assert.equal(extractBarocadBlock(md), 'box b size=[10,10,10]');
  assert.equal(stripBarocadBlock(md), 'Here is your bracket:\n\nDone.');
  assert.equal(extractBarocadBlock('No code fence here'), null);

  assert.equal(buildBarocadDownloadFilename('My Bugatti.step'), 'My-Bugatti.barocad');
  assert.equal(buildBarocadDownloadFilename('   '), 'model.barocad');
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('BaroCAD v2 DSL Grammar'));
});

test('refuses invalid syntax, unknown references, and degenerate geometry cleanly', () => {
  const emptyRes = compileBarocad('# just a comment');
  assert.equal(emptyRes.ok, false);

  const badSyntax = compileBarocad('frobnicate x y z');
  assert.equal(badSyntax.ok, false);
  if (!badSyntax.ok) assert.match(badSyntax.errors[0], /Unrecognized statement/);

  const badMaterial = compileBarocad('box b size=[10,10,10] material=ghost');
  assert.equal(badMaterial.ok, false);
  if (!badMaterial.ok) assert.match(badMaterial.errors[0], /Unknown material "ghost"/);

  const badPlace = compileBarocad('place missing_part at=[0,0,0]');
  assert.equal(badPlace.ok, false);
  if (!badPlace.ok) assert.match(badPlace.errors[0], /Unknown part "missing_part"/);

  const badTorus = compileBarocad('torus t R=10 r=12');
  assert.equal(badTorus.ok, false);
  if (!badTorus.ok) assert.match(badTorus.errors[0], /torus requires 0 < r < R/);

  const badRender = compileBarocad('render:\n  look neon-disco\nbox b size=[10,10,10]');
  assert.equal(badRender.ok, false);
  if (!badRender.ok) assert.match(badRender.errors[0], /Unknown render look/);
});
