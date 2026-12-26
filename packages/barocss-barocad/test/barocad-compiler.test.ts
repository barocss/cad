import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  BAROCAD_SYSTEM_PROMPT,
  buildBarocadDownloadFilename,
  compileBarocad,
  decompileStudioDocToBarocad,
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

test('compiles shell enclosure with open=top to exact hollow B-Rep volume', () => {
  const src = `
material abs base="#e5e7eb" metalness=0.05 roughness=0.4
box enclosure size=[60, 40, 30] material=abs
shell enclosure t=2 open=top
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.evaluatedBodyCount, 1);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  assert.equal(evalRes.bodies.length, 1);
  const expectedVol = 60 * 40 * 30 - 56 * 36 * 28; // 72000 - 56448 = 15552 mm^3
  assert.ok(
    Math.abs(evalRes.bodies[0].volume - expectedVol) < 1e-1,
    `expected hollow shell volume ${expectedVol}, got ${evalRes.bodies[0].volume}`,
  );
  assert.ok(res.doc.bodies?.[evalRes.bodies[0].key], 'doc.bodies must key shelled body');
  assert.ok(res.render?.bodyAppearances?.[evalRes.bodies[0].key], 'render.bodyAppearances must key shelled body');

  // Open top & bottom (hollow rectangular tube)
  const tubeRes = compileBarocad(`
box tube size=[60, 40, 30]
shell tube t=2 open=top,bottom
`);
  assert.equal(tubeRes.ok, true, tubeRes.ok ? '' : tubeRes.errors.join('; '));
  if (tubeRes.ok) {
    const tubeEval = evaluateDoc(tubeRes.doc, 1);
    assert.equal(tubeEval.ok, true);
    if (tubeEval.ok) {
      const expectedTube = 60 * 40 * 30 - 56 * 36 * 30; // 11520 mm^3
      assert.ok(
        Math.abs(tubeEval.bodies[0].volume - expectedTube) < 1e-1,
        `expected open top+bottom shell volume ${expectedTube}, got ${tubeEval.bodies[0].volume}`,
      );
    }
  }

  // Invalid shell inputs are refused cleanly
  const badShellOpen = compileBarocad('box b size=[20,20,20]\nshell b t=2 open=diagonal');
  assert.equal(badShellOpen.ok, false);
  const badShellT = compileBarocad('box b size=[20,20,20]\nshell b t=0 open=top');
  assert.equal(badShellT.ok, false);
});

test('compiles hole (through, blind, and counterbore) with exact B-Rep volume', () => {
  const throughSrc = `
box plate size=[40, 40, 10]
hole plate d=10 through=true at=[0, 0, 0] axis=z
`;
  const throughRes = compileBarocad(throughSrc);
  assert.equal(throughRes.ok, true, throughRes.ok ? '' : throughRes.errors.join('; '));
  if (!throughRes.ok) return;
  assert.equal(throughRes.kernelErrors.length, 0);
  const throughEval = evaluateDoc(throughRes.doc, 1);
  assert.equal(throughEval.ok, true);
  if (!throughEval.ok) return;
  assert.equal(throughEval.bodies.length, 1);
  const expectedThrough = 40 * 40 * 10 - Math.PI * 25 * 10;
  assert.ok(
    Math.abs(throughEval.bodies[0].volume - expectedThrough) < 15,
    `expected through-hole volume ~${expectedThrough.toFixed(2)}, got ${throughEval.bodies[0].volume.toFixed(2)}`,
  );

  const cbSrc = `
box plate size=[40, 40, 12]
hole plate d=8 through=true at=[0, 0, 0] axis=z cb_d=14 cb_depth=4
`;
  const cbRes = compileBarocad(cbSrc);
  assert.equal(cbRes.ok, true, cbRes.ok ? '' : cbRes.errors.join('; '));
  if (!cbRes.ok) return;
  const cbEval = evaluateDoc(cbRes.doc, 1);
  assert.equal(cbEval.ok, true);
  if (!cbEval.ok) return;
  const expectedCb = 40 * 40 * 12 - Math.PI * 16 * 8 - Math.PI * 49 * 4;
  assert.ok(
    Math.abs(cbEval.bodies[0].volume - expectedCb) < 25,
    `expected counterbore plate volume ~${expectedCb.toFixed(2)}, got ${cbEval.bodies[0].volume.toFixed(2)}`,
  );

  // Blind hole
  const blindRes = compileBarocad(`
box plate size=[40, 40, 10]
hole plate d=10 depth=5 at=[0, 0, 0] axis=z
`);
  assert.equal(blindRes.ok, true, blindRes.ok ? '' : blindRes.errors.join('; '));
  if (blindRes.ok) {
    const blindEval = evaluateDoc(blindRes.doc, 1);
    assert.equal(blindEval.ok, true);
    if (blindEval.ok) {
      const expectedBlind = 40 * 40 * 10 - Math.PI * 25 * 5;
      assert.ok(
        Math.abs(blindEval.bodies[0].volume - expectedBlind) < 15,
        `expected blind hole volume ~${expectedBlind.toFixed(2)}, got ${blindEval.bodies[0].volume.toFixed(2)}`,
      );
    }
  }

  // Invalid hole inputs
  assert.equal(compileBarocad('box p size=[20,20,10]\nhole p d=0 through=true at=[0,0,0]').ok, false);
  assert.equal(compileBarocad('box p size=[20,20,10]\nhole p d=10 through=true at=[0,0,0] cb_d=8 cb_depth=2').ok, false);
});

test('compiles pattern linear (count=4) and pattern circular (count=5 wheel spokes) with 1:1 body key matching', () => {
  const linearSrc = `
material steel base="#94a3b8" metalness=0.85 roughness=0.25
box fin size=[6, 20, 15] material=steel
pattern fins from fin linear count=4 step=[12, 0, 0]
`;
  const linRes = compileBarocad(linearSrc);
  assert.equal(linRes.ok, true, linRes.ok ? '' : linRes.errors.join('; '));
  if (!linRes.ok) return;
  assert.equal(linRes.kernelErrors.length, 0);
  const linEval = evaluateDoc(linRes.doc, 1);
  assert.equal(linEval.ok, true);
  if (!linEval.ok) return;
  assert.ok(linEval.bodies.length >= 1);
  const linTotalVol = linEval.bodies.reduce((acc, b) => acc + (b.volume ?? 0), 0);
  const expectedLinVol = 4 * 6 * 20 * 15;
  assert.ok(
    Math.abs(linTotalVol - expectedLinVol) < 1e-1,
    `expected linear pattern volume ${expectedLinVol}, got ${linTotalVol}`,
  );
  for (const body of linEval.bodies) {
    assert.ok(linRes.doc.bodies?.[body.key], `expected doc.bodies key "${body.key}" for linear pattern`);
    assert.ok(linRes.render?.bodyAppearances?.[body.key], `expected render.bodyAppearances key "${body.key}" for linear pattern`);
  }

  const linearSepSrc = `
material steel base="#94a3b8" metalness=0.85 roughness=0.25
box fin size=[6, 20, 15] material=steel
pattern fins from fin linear count=4 step=[12, 0, 0] separate=true
`;
  const sepRes = compileBarocad(linearSepSrc);
  assert.equal(sepRes.ok, true, sepRes.ok ? '' : sepRes.errors.join('; '));
  if (!sepRes.ok) return;
  assert.equal(sepRes.kernelErrors.length, 0);
  assert.equal(sepRes.evaluatedBodyCount, 4);
  const sepEval = evaluateDoc(sepRes.doc, 1);
  assert.equal(sepEval.ok, true);
  if (!sepEval.ok) return;
  assert.equal(sepEval.bodies.length, 4);
  for (const body of sepEval.bodies) {
    assert.ok(sepRes.doc.bodies?.[body.key], `expected doc.bodies key "${body.key}" for separate linear pattern`);
    assert.ok(sepRes.render?.bodyAppearances?.[body.key], `expected render.bodyAppearances key "${body.key}" for separate linear pattern`);
  }

  // `separate=true` preserves explicit `at=` AND enclosing `place` transforms
  const sepAtRes = compileBarocad(`
box fin size=[5, 10, 10]
pattern fins from fin linear count=2 step=[10, 0, 0] separate=true at=[100, 0, 0]
`);
  assert.equal(sepAtRes.ok, true, sepAtRes.ok ? '' : sepAtRes.errors.join('; '));
  if (sepAtRes.ok) {
    const sepAtEval = evaluateDoc(sepAtRes.doc, 1);
    assert.equal(sepAtEval.ok, true);
    if (sepAtEval.ok) {
      assert.equal(sepAtEval.bodies.length, 2);
      const mins = sepAtEval.bodies.map((b) => Math.round(b.mesh.bounds.min[0] * 100) / 100).sort((a, b) => a - b);
      assert.deepEqual(mins, [97.5, 107.5]);
    }
  }

  const sepPlaceRes = compileBarocad(`
part row:
  box fin size=[5, 10, 10]
  pattern fins from fin linear count=2 step=[10, 0, 0] separate=true
place row at=[100, 0, 0]
`);
  assert.equal(sepPlaceRes.ok, true, sepPlaceRes.ok ? '' : sepPlaceRes.errors.join('; '));
  if (sepPlaceRes.ok) {
    const sepPlaceEval = evaluateDoc(sepPlaceRes.doc, 1);
    assert.equal(sepPlaceEval.ok, true);
    if (sepPlaceEval.ok) {
      assert.equal(sepPlaceEval.bodies.length, 2);
      const mins = sepPlaceEval.bodies.map((b) => Math.round(b.mesh.bounds.min[0] * 100) / 100).sort((a, b) => a - b);
      assert.deepEqual(mins, [97.5, 107.5]);
    }
  }

  const circularSrc = `
material alloy base="#d1d5db" metalness=0.92 roughness=0.18
box spoke size=[24, 4, 5] at=[16, 0, 0] material=alloy
pattern spokes from spoke circular count=5 axis=z angle=360 center=[0, 0, 0]
`;
  const circRes = compileBarocad(circularSrc);
  assert.equal(circRes.ok, true, circRes.ok ? '' : circRes.errors.join('; '));
  if (!circRes.ok) return;
  assert.equal(circRes.kernelErrors.length, 0);
  const circEval = evaluateDoc(circRes.doc, 1);
  assert.equal(circEval.ok, true);
  if (!circEval.ok) return;
  assert.ok(circEval.bodies.length >= 1);
  const circTotalVol = circEval.bodies.reduce((acc, b) => acc + (b.volume ?? 0), 0);
  const expectedCircVol = 5 * 24 * 4 * 5;
  assert.ok(
    Math.abs(circTotalVol - expectedCircVol) < 1e-1,
    `expected 5-spoke circular pattern volume ${expectedCircVol}, got ${circTotalVol}`,
  );
  for (const body of circEval.bodies) {
    assert.ok(circRes.doc.bodies?.[body.key], `expected doc.bodies key "${body.key}" for circular pattern`);
    assert.ok(circRes.render?.bodyAppearances?.[body.key], `expected render.bodyAppearances key "${body.key}" for circular pattern`);
  }
});

test('compiles sketch slot primitive and extrude into exact analytic B-Rep volume', () => {
  const src = `
sketch s_h on xy:
  slot w=40 h=14 cx=0 cy=0
extrude link_h from s_h depth=6

sketch s_v on xy at=[0, 30, 0]:
  slot w=12 h=30 cx=0 cy=0
extrude link_v from s_v depth=6
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.evaluatedBodyCount, 2);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  const expectedH = ((40 - 14) * 14 + Math.PI * 7 * 7) * 6;
  const expectedV = ((30 - 12) * 12 + Math.PI * 6 * 6) * 6;
  const totalVol = evalRes.bodies.reduce((acc, b) => acc + (b.volume ?? 0), 0);
  assert.ok(
    Math.abs(totalVol - (expectedH + expectedV)) < 20,
    `expected slot extrude volume ~${(expectedH + expectedV).toFixed(2)}, got ${totalVol.toFixed(2)}`,
  );
});

test('compiles extended render keys (background, fov, ground_shadow)', () => {
  const src = `
render:
  look studio-white
  exposure 1.2
  rim 0.75
  roughness 0.3
  camera front
  background="#f8fafc"
  fov=38
  ground_shadow=false

box b size=[20, 20, 20]
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.ok(res.render);
  assert.equal(res.render.look, 'studio-white');
  assert.equal(res.render.exposure, 1.2);
  assert.equal(res.render.rim, 0.75);
  assert.equal(res.render.roughness, 0.3);
  assert.equal(res.render.camera, 'front');
  assert.equal(res.render.background, '#f8fafc');
  assert.equal(res.render.fov, 38);
  assert.equal(res.render.groundShadow, false);

  const badBg = compileBarocad('render:\n  background="not-a-hex"\nbox b size=[10,10,10]');
  assert.equal(badBg.ok, false);
  const badShadow = compileBarocad('render:\n  ground_shadow maybe\nbox b size=[10,10,10]');
  assert.equal(badShadow.ok, false);
  const badFovLow = compileBarocad('render:\n  fov 5\nbox b size=[10,10,10]');
  assert.equal(badFovLow.ok, false);
  if (!badFovLow.ok) assert.match(badFovLow.errors[0], /Invalid render fov/);
  const badFovHigh = compileBarocad('render:\n  fov 150\nbox b size=[10,10,10]');
  assert.equal(badFovHigh.ok, false);
  if (!badFovHigh.ok) assert.match(badFovHigh.errors[0], /Invalid render fov/);
});

test('decompileStudioDocToBarocad round-trips compile -> decompile -> compile -> evaluateDoc with volume parity', () => {
  const cases = [
    {
      name: 'shell + hole + slot + pattern',
      src: `
param wall = 2
box enclosure size=[60, 40, 30] color="#3b82f6"
shell enclosure t=wall open=top

box plate size=[40, 40, 10] at=[80, 0, 0] color="#64748b"
hole plate d=10 through=true at=[80, 0, 0] axis=z

sketch sl on xy at=[-80, 0, 0]:
  slot w=36 h=12
extrude bracket from sl depth=8 color="#f59e0b"

box spoke size=[20, 4, 4] at=[15, 60, 0] color="#d1d5db"
pattern wheel_spokes from spoke circular count=5 axis=z angle=360 center=[0, 60, 0]
`,
    },
    {
      name: 'multi-part Bugatti',
      src: BUGATTI_MULTI_PART,
    },
    {
      name: 'loft + mirror',
      src: `
sketch s1 on xy at=[0, 20, 0]:
  rect w=30 h=16
sketch s2 on xy at=[0, 20, 25]:
  rect w=20 h=12
loft pod from [s1, s2] smooth=true color="#111827"
mirror full_pod from pod across xz
`,
    },
  ];

  for (const tc of cases) {
    const first = compileBarocad(tc.src);
    assert.equal(first.ok, true, `${tc.name} initial compile failed: ${first.ok ? '' : first.errors.join('; ')}`);
    if (!first.ok) continue;

    const firstEval = evaluateDoc(first.doc, 1);
    assert.equal(firstEval.ok, true);
    if (!firstEval.ok) continue;
    const firstVol = firstEval.bodies.reduce((sum, b) => sum + (b.volume ?? 0), 0);

    const decompiled = decompileStudioDocToBarocad(first.doc);
    assert.ok(decompiled.length > 0, `${tc.name} decompiled text should be non-empty`);

    const second = compileBarocad(decompiled);
    assert.equal(
      second.ok,
      true,
      `${tc.name} recompile failed: ${second.ok ? '' : second.errors.join('; ')}\n--- decompiled ---\n${decompiled}`,
    );
    if (!second.ok) continue;

    const secondEval = evaluateDoc(second.doc, 1);
    assert.equal(secondEval.ok, true);
    if (!secondEval.ok) continue;
    const secondVol = secondEval.bodies.reduce((sum, b) => sum + (b.volume ?? 0), 0);
    const relErr = Math.abs(secondVol - firstVol) / Math.max(1, firstVol);
    assert.ok(
      relErr < 1e-3,
      `${tc.name} volume parity mismatch: first=${firstVol.toFixed(2)}, second=${secondVol.toFixed(2)} (relErr=${relErr.toExponential(2)})\n--- decompiled ---\n${decompiled}`,
    );
  }

  // Also verify decompiling a StudioDoc with explicit `doc.render` settings & appearances
  const base = compileBarocad('box b size=[20, 20, 20]');
  assert.equal(base.ok, true);
  if (base.ok) {
    const docWithRender = {
      ...base.doc,
      render: {
        version: 1 as const,
        appearances: {
          b0: { color: '#ef4444' as const, metallic: 0.7, roughness: 0.25, opacity: 1 },
        },
        defaultAppearance: { color: '#94a3b8' as const, metallic: 0.1, roughness: 0.35, opacity: 1 },
        lights: [],
        environment: {
          top: '#1e293b' as const,
          bottom: '#0f172a' as const,
          ambient: 0.4,
          exposure: 1.15,
          toneMapping: 'aces' as const,
          occlusion: true,
          ground: false,
          grid: false,
          edges: false,
        },
        camera: { target: [0, 0, 0] as [number, number, number], distance: 100, yaw: 45, pitch: 30, fovY: 42, ortho: false },
        materials: {},
        scene: 'studio',
        sceneScale: 1,
        animation: { duration: 1, tracks: {}, turntable: false },
      },
    };
    const text = decompileStudioDocToBarocad(docWithRender);
    const recompiled = compileBarocad(text);
    assert.equal(recompiled.ok, true, recompiled.ok ? '' : recompiled.errors.join('; '));
    if (recompiled.ok) {
      assert.equal(recompiled.render?.exposure, 1.15);
      assert.equal(recompiled.render?.background, '#1e293b');
      assert.equal(recompiled.render?.groundShadow, false);
      assert.equal(recompiled.render?.fov, 42);
      assert.equal(recompiled.materials.length, 1);
      assert.equal(recompiled.materials[0].base, '#ef4444');
    }
  }

  // Round-trip trailing transforms & terminal colors after shell+hole and union via `place`
  const placedHousing = compileBarocad(`
part housing color="#2563eb":
  box body size=[60, 40, 30]
  shell body t=2 open=top
  hole body d=10 through=true at=[0, 0, 0] axis=z
place housing at=[100, 0, 0]
`);
  assert.equal(placedHousing.ok, true, placedHousing.ok ? '' : placedHousing.errors.join('; '));
  if (placedHousing.ok) {
    const origEval = evaluateDoc(placedHousing.doc, 1);
    assert.equal(origEval.ok, true);
    const text = decompileStudioDocToBarocad(placedHousing.doc);
    const recomp = compileBarocad(text);
    assert.equal(recomp.ok, true, recomp.ok ? '' : `${recomp.errors.join('; ')}\n${text}`);
    if (origEval.ok && recomp.ok) {
      const recompEval = evaluateDoc(recomp.doc, 1);
      assert.equal(recompEval.ok, true);
      if (recompEval.ok) {
        assert.equal(recompEval.bodies.length, 1);
        assert.ok(Math.abs(recompEval.bodies[0].volume - origEval.bodies[0].volume) < 1e-1);
        assert.ok(Math.abs(recompEval.bodies[0].mesh.bounds.max[0] - 130) < 1e-3, `expected maxX=130, got ${recompEval.bodies[0].mesh.bounds.max[0]}`);
        assert.ok(Math.abs(recompEval.bodies[0].mesh.bounds.min[0] - 70) < 1e-3, `expected minX=70, got ${recompEval.bodies[0].mesh.bounds.min[0]}`);
        assert.equal(recomp.doc.bodies?.[recompEval.bodies[0].key]?.color, '#2563eb');
      }
    }
  }

  const placedPair = compileBarocad(`
part pair color="#10b981":
  box a size=[10, 10, 10] at=[0, 0, 0]
  box b size=[10, 10, 10] at=[5, 0, 0]
  union a b as joined
place pair at=[100, 0, 0]
`);
  assert.equal(placedPair.ok, true, placedPair.ok ? '' : placedPair.errors.join('; '));
  if (placedPair.ok) {
    const origEval = evaluateDoc(placedPair.doc, 1);
    assert.equal(origEval.ok, true);
    const text = decompileStudioDocToBarocad(placedPair.doc);
    const recomp = compileBarocad(text);
    assert.equal(recomp.ok, true, recomp.ok ? '' : `${recomp.errors.join('; ')}\n${text}`);
    if (origEval.ok && recomp.ok) {
      const recompEval = evaluateDoc(recomp.doc, 1);
      assert.equal(recompEval.ok, true);
      if (recompEval.ok) {
        assert.equal(recompEval.bodies.length, 1);
        assert.ok(Math.abs(recompEval.bodies[0].volume - origEval.bodies[0].volume) < 1e-1);
        assert.ok(Math.abs(recompEval.bodies[0].mesh.bounds.min[0] - 95) < 1e-3, `expected minX=95, got ${recompEval.bodies[0].mesh.bounds.min[0]}`);
        assert.ok(Math.abs(recompEval.bodies[0].mesh.bounds.max[0] - 110) < 1e-3, `expected maxX=110, got ${recompEval.bodies[0].mesh.bounds.max[0]}`);
        assert.equal(recomp.doc.bodies?.[recompEval.bodies[0].key]?.color, '#10b981');
      }
    }
  }
});
